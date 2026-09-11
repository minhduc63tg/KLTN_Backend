import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';

@Injectable()
export class MerkleService {
    private hash(data: string): string {
        return createHash('sha256')
            .update(data)
            .digest('hex');
    }

    buildMerkleRoot(hashes: string[]) {
        if (hashes.length === 0) {
            throw new Error('Hashes cannot be empty');
        }

        let level = hashes.map((hash) =>
            hash.startsWith('0x') ? hash.slice(2) : hash,
        );

        // Lưu proof cho từng leaf
        const proofs: string[][] = level.map(() => []);

        // Vị trí ban đầu của từng leaf
        const positions = level.map((_, index) => index);

        while (level.length > 1) {
            const nextLevel: string[] = [];
            const nextPositions: number[] = [];

            for (let i = 0; i < level.length; i += 2) {
                const left = level[i];
                const right = level[i + 1] ?? left;

                const leftIndex = i;
                const rightIndex = i + 1;

                // Thêm proof cho node bên trái
                if (rightIndex < level.length) {
                    proofs[positions[leftIndex]].push(right);
                    proofs[positions[rightIndex]].push(left);
                } else {
                    // Nếu số lượng node lẻ thì node cuối tự ghép với chính nó
                    proofs[positions[leftIndex]].push(left);
                }

                const combined = this.hash(left + right);

                nextLevel.push(combined);
                nextPositions.push(positions[leftIndex]);
            }

            level = nextLevel;
            positions.splice(0, positions.length, ...nextPositions);
        }

        const merkleRoot = `0x${level[0]}`;

        const items = hashes.map((hash, index) => ({
            leafHash: hash,
            position: index,
            merkleProof: proofs[index],
        }));

        return {
            merkleRoot,
            items,
        };
    }
}