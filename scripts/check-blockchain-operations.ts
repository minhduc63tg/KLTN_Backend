import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { ConfigService } from '@nestjs/config';
import { validateEnvironment } from '../src/config/env.validation.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { BlockchainService } from '../src/blockchain/blockchain.service.js';
import { AnchorOperationsService } from '../src/blockchain/anchor-operations.service.js';
import {
  ListAnchorOperationsDto,
  AnchorDeploymentScope,
  AnchorOperationsView,
} from '../src/blockchain/dto/anchor-operations.dto.js';

// Read-only schema checks and transaction-scoped advisory locks. No rows,
// chain transactions, environment values or private keys are printed/written.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 2,
  connectionTimeoutMillis: 15_000,
});
const required = [
  'chain_instance_id',
  'signed_transaction',
  'transaction_history',
  'missing_checks',
  'rebroadcast_attempts',
  'last_broadcast_attempt_at',
  'monitor_until',
  'last_reorg_at',
  'reorg_count',
];
try {
  const result = await pool.query<{ column_name: string }>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'anchor_batches'",
  );
  const missing = required.filter((name) => !result.rows.some((row) => row.column_name === name));
  if (missing.length)
    throw new Error(`Missing blockchain migration columns: ${missing.join(', ')}`);
  const config = new ConfigService(validateEnvironment(process.env));
  const prisma = new PrismaService(config);
  try {
    const blockchain = new BlockchainService(config);
    const operations = new AnchorOperationsService(prisma, blockchain, {} as never, config);
    const current = await operations.list(new ListAnchorOperationsDto());
    const allQuery = new ListAnchorOperationsDto();
    allQuery.view = AnchorOperationsView.ALL;
    allQuery.deployment = AnchorDeploymentScope.ALL;
    const all = await operations.list(allQuery);
    if (JSON.stringify(all).includes('signedTransaction'))
      throw new Error('Signed payload exposed by response mapping.');
    console.log(
      `PASS: real Prisma operations queries and response mapping (current-run batches: ${current.total}; all history: ${all.total}).`,
    );
    if (blockchain.isConfigured() && current.identityAvailable) {
      const identity = await blockchain.getDeploymentMetadata();
      const pendingNonce = await blockchain.getWalletTransactionCount('pending');
      const last = await prisma.anchorBatch.findFirst({
        where: {
          chainId: identity.chainId,
          ...(identity.chainId === 31337n ? { chainInstanceId: identity.chainInstanceId } : {}),
          executorAddress: { equals: identity.executorAddress, mode: 'insensitive' },
          status: { in: ['SUBMITTED', 'CONFIRMED'] },
          walletNonce: { not: null },
        },
        orderBy: { walletNonce: 'desc' },
        select: { walletNonce: true },
      });
      const next =
        last?.walletNonce != null && last.walletNonce >= pendingNonce
          ? last.walletNonce + 1n
          : pendingNonce;
      console.log(
        `PASS: read-only scoped nonce calculation (RPC pending: ${pendingNonce}; next durable nonce: ${next}; local-run isolation: ${identity.chainId === 31337n}). No transaction prepared or broadcast.`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    await a.query('BEGIN');
    await b.query('BEGIN');
    const key = `blockchain-diagnostic:${randomUUID()}`;
    const sql = 'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked';
    if (!(await a.query(sql, [key])).rows[0].locked)
      throw new Error('First wallet lock was not acquired.');
    if ((await b.query(sql, [key])).rows[0].locked)
      throw new Error('Second connection unexpectedly acquired the same lock.');
    await a.query('ROLLBACK');
    if (!(await b.query(sql, [key])).rows[0].locked)
      throw new Error('Transaction rollback did not release the wallet lock.');
    console.log(
      'PASS: blockchain columns exist; shared nonce lock excludes another connection and releases on rollback.',
    );
  } finally {
    await a.query('ROLLBACK');
    await b.query('ROLLBACK');
    a.release();
    b.release();
  }
} finally {
  await pool.end();
}
