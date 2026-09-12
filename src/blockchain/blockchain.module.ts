import { Module } from '@nestjs/common';
import { BlockchainService } from './blockchain.service.js';
import { MerkleService } from './merkle.service.js';
import { AnchoringService } from './anchoring.service.js';
import { BlockchainController } from './blockchain.controller.js';
import { VerificationService } from './verification.service.js';

@Module({
  controllers: [BlockchainController],
  providers: [BlockchainService, MerkleService, AnchoringService, VerificationService],
  exports: [BlockchainService, MerkleService, AnchoringService, VerificationService],
})
export class BlockchainModule {}
