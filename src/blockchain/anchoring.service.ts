import { Injectable } from '@nestjs/common';

import { PrismaService } from '../database/prisma.service.js'
import { MerkleService } from './merkle.service.js';
import { BlockchainService } from './blockchain.service.js';

@Injectable()
export class AnchoringService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly merkleService: MerkleService,
        private readonly blockchainService: BlockchainService,
    ) { }

    async createBatch(
        items: {
            leafHash: string;
            contractVersionId: string;
            appendixId?: string;
        }[],
    ) {
        if (items.length === 0) {
            throw new Error('Anchor batch cannot be empty');
        }

        // 1. Lấy các hash của tài liệu
        const leafHashes = items.map(
            (item) => item.leafHash,
        );

        // 2. Tạo Merkle Root và Merkle Proof
        const merkleResult = this.merkleService.buildMerkleRoot(leafHashes);

        // 3. Tạo AnchorBatch trong Database
        const batch = await this.prisma.anchorBatch.create({
            data: {
                strategy: 'FIXED_BATCH',
                status: 'PENDING',
                itemCount: items.length,
                merkleRoot: merkleResult.merkleRoot,
            },
        });

        // 4. Lưu các item thuộc batch
        await this.prisma.anchorItem.createMany({
            data: merkleResult.items.map((item) => {
                const original = items[item.position];

                return {
                    batchId: batch.id,
                    contractVersionId: original.contractVersionId,
                    appendixId: original.appendixId,
                    leafHash: item.leafHash,
                    merkleProof: item.merkleProof,
                    position: item.position,
                };
            }),
        });

        // 5. Đánh dấu batch đang gửi lên Blockchain
        await this.prisma.anchorBatch.update({
            where: { id: batch.id },
            data: {
                status: 'SUBMITTED',
                submittedAt: new Date(),
            },
        });

        // 6. Gửi Merkle Root lên Blockchain
        try {
            const blockchainResult = await this.blockchainService.anchorBatch(merkleResult.merkleRoot);

            // 7. Blockchain xác nhận thành công
            const confirmedBatch = await this.prisma.anchorBatch.update({
                where: {
                    id: batch.id,
                },
                data: {
                    status: 'CONFIRMED',
                    txHash: blockchainResult.txHash,
                    blockNumber: blockchainResult.blockNumber,
                    gasUsed: blockchainResult.gasUsed,
                    confirmedAt: new Date(),
                },
            });

            return {
                ...confirmedBatch,
                gasUsed: confirmedBatch.gasUsed?.toString(),
                blockNumber: confirmedBatch.blockNumber?.toString(),
            };
        } catch (error) {
            // 8. Blockchain transaction thất bại
            await this.prisma.anchorBatch.update({
                where: {
                    id: batch.id,
                },
                data: {
                    status: 'FAILED',
                    errorMessage:
                        error instanceof Error
                            ? error.message
                            : 'Blockchain transaction failed',
                },
            });

            throw error;
        }
    }
}