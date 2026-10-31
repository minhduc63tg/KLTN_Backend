import { ConflictException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { AnchorStatus } from '../generated/prisma/enums.js';
import { BlockchainService } from './blockchain.service.js';

@Injectable()
export class AnchorSubmissionService {
  private readonly logger = new Logger(AnchorSubmissionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly blockchain: BlockchainService,
  ) {}

  async submit(batchId: string, merkleRoot: string) {
    let prepared;
    try {
      const identity = await this.blockchain.getDeploymentMetadata();
      prepared = await this.prisma.$transaction(
        async (tx) => {
          // Transaction-scoped lock works with pooled PG connections and every API instance.
          // The key is wallet-wide, NOT registry-wide. No RPC broadcast occurs inside this transaction.
          const key = `${identity.chainId}:${identity.executorAddress.toLowerCase()}`;
          const locks = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS locked`;
          if (!locks[0]?.locked)
            throw new ConflictException({
              code: 'BLOCKCHAIN_WALLET_BUSY',
              message: 'Another backend is preparing a transaction. Retry shortly.',
            });
          await tx.$queryRaw`SELECT id FROM anchor_batches WHERE id = ${batchId}::uuid FOR UPDATE`;
          const batch = await tx.anchorBatch.findUniqueOrThrow({ where: { id: batchId } });
          if (batch.status !== AnchorStatus.PENDING || batch.txHash)
            throw new ConflictException({
              code: 'ANCHOR_SUBMISSION_STATE_CHANGED',
              message: 'The batch has already been submitted.',
            });
          if (
            identity.chainId === 31337n &&
            (!identity.chainInstanceId || batch.chainInstanceId !== identity.chainInstanceId)
          )
            throw new ConflictException({
              code: 'BLOCKCHAIN_LOCAL_INSTANCE_CHANGED',
              message:
                'The local node changed after this anchor was reserved. Create a new request on the current instance.',
            });
          const nonceScope =
            identity.chainId === 31337n ? { chainInstanceId: identity.chainInstanceId } : {};
          const [pendingNonce, latestNonce, last] = await Promise.all([
            this.blockchain.getWalletTransactionCount('pending'),
            this.blockchain.getWalletTransactionCount('latest'),
            tx.anchorBatch.findFirst({
              where: {
                chainId: identity.chainId,
                ...nonceScope,
                executorAddress: { equals: identity.executorAddress, mode: 'insensitive' },
                walletNonce: { not: null },
                status: { in: [AnchorStatus.SUBMITTED, AnchorStatus.CONFIRMED] },
              },
              orderBy: { walletNonce: 'desc' },
            }),
          ]);
          const missingConfirmedHistory = await tx.anchorBatch.findFirst({
            where: {
              chainId: identity.chainId,
              ...nonceScope,
              executorAddress: { equals: identity.executorAddress, mode: 'insensitive' },
              status: AnchorStatus.CONFIRMED,
              walletNonce: { gte: latestNonce },
            },
          });
          if (missingConfirmedHistory)
            throw new ConflictException({
              code: 'BLOCKCHAIN_WALLET_HISTORY_CHANGED',
              message:
                'Confirmed wallet history is missing on the RPC. Check the network or local chain reset before submitting.',
            });
          // Include durable, not-yet-broadcast transactions: eth_getTransactionCount cannot see them.
          const nonce =
            last?.walletNonce != null && last.walletNonce >= pendingNonce
              ? last.walletNonce + 1n
              : pendingNonce;
          const signed = await this.blockchain.prepareAnchorTransaction(merkleRoot, nonce);
          if (identity.chainId === 31337n && signed.chainInstanceId !== identity.chainInstanceId)
            throw new ConflictException({
              code: 'BLOCKCHAIN_LOCAL_INSTANCE_CHANGED',
              message:
                'The local node changed while preparing the transaction. Nothing was broadcast.',
            });
          const { signedTransaction, txHash, walletNonce, ...deployment } = signed;
          const now = new Date();
          return tx.anchorBatch.update({
            where: { id: batchId },
            data: {
              ...deployment,
              status: AnchorStatus.SUBMITTED,
              txHash,
              walletNonce,
              signedTransaction,
              submittedAt: now,
              nextCheckAt: now,
              transactionHistory: [
                { kind: 'PREPARED', txHash, nonce: walletNonce.toString(), at: now.toISOString() },
              ],
            },
          });
        },
        { maxWait: 10_000, timeout: 60_000 },
      );
    } catch (error) {
      const failure = this.describeFailure(error, 'ANCHOR_PREPARATION_FAILED');
      this.logger.warn(`Anchor batch ${batchId} preparation failed: ${failure.code}.`);
      // A DB commit can succeed even when the acknowledgement is lost. Never release a
      // journaled transaction: CAS only reservations which still have no tx hash.
      await this.prisma.anchorBatch.updateMany({
        where: { id: batchId, status: AnchorStatus.PENDING, txHash: null },
        data: {
          status: AnchorStatus.FAILED,
          failureCode: failure.code,
          errorMessage: `${failure.message} No new broadcast was requested.`,
          nextCheckAt: null,
        },
      });
      if (error instanceof ConflictException || error instanceof ServiceUnavailableException)
        throw error;
      throw new ServiceUnavailableException({
        code: failure.code,
        message: failure.message,
      });
    }

    // A worker may race this broadcast. Sending the identical signed payload is idempotent.
    try {
      await this.blockchain.broadcastSignedTransaction(
        prepared.signedTransaction!,
        prepared.txHash!,
        prepared.chainInstanceId,
      );
      const now = new Date();
      await this.prisma.anchorBatch.updateMany({
        where: { id: batchId, txHash: prepared.txHash },
        data: { broadcastAt: now, lastBroadcastAttemptAt: now },
      });
      return { ...prepared, broadcastAt: now, lastBroadcastAttemptAt: now };
    } catch (error) {
      const failure = this.describeFailure(error, 'ANCHOR_BROADCAST_UNCERTAIN');
      this.logger.warn(`Anchor batch ${batchId} broadcast was not acknowledged: ${failure.code}.`);
      // Timeout / already-known / lost RPC reply is NOT proof of failure. The durable
      // hash is returned with 202; reconciliation will observe or rebroadcast it.
      try {
        await this.prisma.anchorBatch.updateMany({
          where: { id: batchId, status: AnchorStatus.SUBMITTED, txHash: prepared.txHash },
          data: {
            failureCode: failure.code,
            errorMessage: `${failure.message} The saved transaction will be checked before any retry.`,
          },
        });
      } catch {
        /* The committed journal remains the source of truth during a DB outage. */
      }
      return {
        ...prepared,
        failureCode: failure.code,
        errorMessage: `${failure.message} Waiting for receipt checks.`,
      };
    }
  }

  private describeFailure(error: unknown, fallback: string): { code: string; message: string } {
    const response = error instanceof ServiceUnavailableException ? error.getResponse() : null;
    const code =
      response && typeof response === 'object' && 'code' in response
        ? response.code
        : error && typeof error === 'object' && 'code' in error
          ? error.code
          : null;
    // Only fixed messages/codes are safe: provider errors can include RPC credentials or raw payloads.
    const failures: Record<string, { code: string; message: string }> = {
      INSUFFICIENT_FUNDS: {
        code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
        message: 'The wallet has insufficient native token to pay the transaction fee.',
      },
      BLOCKCHAIN_INSUFFICIENT_FUNDS: {
        code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
        message: 'The wallet has insufficient native token to pay the transaction fee.',
      },
      BLOCKCHAIN_FEE_UNAVAILABLE: {
        code: 'BLOCKCHAIN_FEE_UNAVAILABLE',
        message: 'The RPC did not provide the gas limit or transaction fee.',
      },
      NONCE_EXPIRED: {
        code: 'BLOCKCHAIN_NONCE_EXPIRED',
        message:
          'The transaction nonce has already been consumed. Check wallet transaction history.',
      },
      REPLACEMENT_UNDERPRICED: {
        code: 'BLOCKCHAIN_REPLACEMENT_UNDERPRICED',
        message: 'The RPC rejected the replacement transaction fee.',
      },
      CALL_EXCEPTION: {
        code: 'BLOCKCHAIN_CALL_EXCEPTION',
        message: 'The contract call reverted during transaction processing or gas estimation.',
      },
      TIMEOUT: { code: 'BLOCKCHAIN_RPC_TIMEOUT', message: 'The blockchain RPC request timed out.' },
      NETWORK_ERROR: {
        code: 'BLOCKCHAIN_RPC_NETWORK_ERROR',
        message: 'The blockchain RPC connection failed.',
      },
    };
    return typeof code === 'string' && Object.hasOwn(failures, code)
      ? failures[code]
      : { code: fallback, message: 'The anchor transaction could not be processed reliably.' };
  }
}
