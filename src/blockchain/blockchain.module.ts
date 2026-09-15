import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { HashingModule } from '../modules/hashing/hashing.module.js';
import { BlockchainService } from './blockchain.service.js';
import { MerkleService } from './merkle.service.js';
import { AnchoringService } from './anchoring.service.js';
import { BlockchainController } from './blockchain.controller.js';
import { VerificationService } from './verification.service.js';
import { AnchoringReconciliationService } from './anchoring-reconciliation.service.js';

@Module({
  imports: [PassportModule.register({ defaultStrategy: 'jwt' }), HashingModule],
  controllers: [BlockchainController],
  providers: [
    BlockchainService,
    MerkleService,
    AnchoringService,
    AnchoringReconciliationService,
    VerificationService,
  ],
  exports: [BlockchainService, MerkleService, AnchoringService, VerificationService],
})
export class BlockchainModule {}
