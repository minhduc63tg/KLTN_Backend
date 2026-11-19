import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(configService: ConfigService) {
    const connectionString = configService.getOrThrow<string>('DATABASE_URL');
    const logger = new Logger(PrismaService.name);
    const adapter = new PrismaPg(
      {
        connectionString,
        max: configService.get<number>('DATABASE_POOL_MAX', 10),
        // Close idle connections before Neon's pooler/compute suspension drops them.
        idleTimeoutMillis: configService.get<number>('DATABASE_IDLE_TIMEOUT_MS', 10_000),
        // Fail fast instead of hanging when the database is waking up or unreachable.
        connectionTimeoutMillis: configService.get<number>(
          'DATABASE_CONNECTION_TIMEOUT_MS',
          15_000,
        ),
        // Recycle connections periodically so no request receives a server-closed socket.
        maxLifetimeSeconds: configService.get<number>(
          'DATABASE_CONNECTION_MAX_LIFETIME_SECONDS',
          300,
        ),
        // Detect half-open sockets (network drop, laptop sleep) instead of reusing them.
        keepAlive: true,
        keepAliveInitialDelayMillis: 10_000,
      },
      {
        // An idle client terminated by the server is removed from the pool; log, don't crash.
        onPoolError: (error) =>
          logger.warn(`Idle database connection closed by the server: ${error.message}`),
        onConnectionError: (error) => logger.warn(`Database connection error: ${error.message}`),
      },
    );
    super({
      adapter,
      transactionOptions: {
        maxWait: configService.get<number>('DATABASE_TRANSACTION_MAX_WAIT_MS', 10_000),
        timeout: configService.get<number>('DATABASE_TRANSACTION_TIMEOUT_MS', 15_000),
      },
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Connected to PostgreSQL');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
