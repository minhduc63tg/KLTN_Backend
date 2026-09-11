import { Module } from '@nestjs/common';
import { BlockchainService } from './blockchain.service.js';
import { MerkleService } from './merkle.service.js';
import { AnchoringService } from './anchoring.service.js';
import { BlockchainController } from './blockchain.controller.js';

@Module({
  controllers: [BlockchainController],
  providers: [BlockchainService, MerkleService, AnchoringService],
  exports: [BlockchainService, MerkleService, AnchoringService],
})
export class BlockchainModule { }
