import { Module } from '@nestjs/common';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { DocumentLifecycleModule } from './modules/document-lifecycle/document-lifecycle.module.js';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from './config/env.validation.js';
import { PrismaModule } from './database/prisma.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { AppendicesModule } from './modules/appendices/appendices.module.js';
import { ContractsModule } from './modules/contracts/contracts.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { HashingModule } from './modules/hashing/hashing.module.js';
import { PartnersModule } from './modules/partners/partners.module.js';
import { QrModule } from './modules/qr/qr.module.js';
import { SignersModule } from './modules/signers/signers.module.js';
import { BlockchainModule } from './blockchain/blockchain.module.js';
import { AiModule } from './modules/ai/ai.module.js';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module.js';
import { DigitalSignatureModule } from './modules/digital-signature/digital-signature.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    PrismaModule,
    AuthModule,
    PartnersModule,
    ContractsModule,
    AppendicesModule,
    HashingModule,
    SignersModule,
    HealthModule,
    BlockchainModule,
    QrModule,
    AiModule,
    AuditLogsModule,
    DocumentLifecycleModule,
    NotificationsModule,
    DigitalSignatureModule,
  ],
})
export class AppModule {}
