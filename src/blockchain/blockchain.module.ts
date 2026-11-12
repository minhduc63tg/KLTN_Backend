import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { DigitalSignatureModule } from '../modules/digital-signature/digital-signature.module.js';
import { HashingModule } from '../modules/hashing/hashing.module.js';
import { BlockchainService } from './blockchain.service.js';
import { MerkleService } from './merkle.service.js';
import { AnchoringService } from './anchoring.service.js';
import { BlockchainController } from './blockchain.controller.js';
import { VerificationService } from './verification.service.js';
import { AnchoringReconciliationService } from './anchoring-reconciliation.service.js';
import { AnchorSubmissionService } from './anchor-submission.service.js';
import { AnchorOperationsService } from './anchor-operations.service.js';
import { AnchorOperationsController } from './anchor-operations.controller.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    HashingModule,
    DigitalSignatureModule,
  ],
  controllers: [BlockchainController, AnchorOperationsController],
  providers: [
    BlockchainService,
    AnchorSubmissionService,
    AnchorOperationsService,
    JwtAuthGuard,
    RolesGuard,
    MerkleService,
    AnchoringService,
    AnchoringReconciliationService,
    VerificationService,
  ],
  exports: [BlockchainService, MerkleService, AnchoringService, VerificationService],
})
export class BlockchainModule {}
