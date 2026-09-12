import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { MerkleProofStep, MerkleTreeResult } from './types/merkle-proof.type.js';

interface MerkleNode {
  hash: string;
  leafIndexes: number[];
}

const SHA256_HASH_PATTERN = /^0x[0-9a-f]{64}$/;

@Injectable()
export class MerkleService {
  buildMerkleRoot(hashes: string[]): MerkleTreeResult {
    if (hashes.length === 0) {
      throw new BadRequestException({
        message: 'A Merkle tree requires at least one leaf hash.',
        code: 'MERKLE_BATCH_EMPTY',
      });
    }

    const leaves = hashes.map((hash) => this.normalizeHash(hash));
    const proofs: MerkleProofStep[][] = leaves.map(() => []);
    let level: MerkleNode[] = leaves.map((hash, index) => ({
      hash,
      leafIndexes: [index],
    }));

    while (level.length > 1) {
      const nextLevel: MerkleNode[] = [];

      for (let index = 0; index < level.length; index += 2) {
        const left = level[index];
        const hasRightNode = index + 1 < level.length;
        const right = hasRightNode ? level[index + 1] : left;

        for (const leafIndex of left.leafIndexes) {
          proofs[leafIndex].push({ hash: right.hash, position: 'right' });
        }

        if (hasRightNode) {
          for (const leafIndex of right.leafIndexes) {
            proofs[leafIndex].push({ hash: left.hash, position: 'left' });
          }
        }

        nextLevel.push({
          hash: this.hashPair(left.hash, right.hash),
          leafIndexes: hasRightNode
            ? [...left.leafIndexes, ...right.leafIndexes]
            : [...left.leafIndexes],
        });
      }

      level = nextLevel;
    }

    return {
      merkleRoot: level[0].hash,
      items: leaves.map((leafHash, position) => ({
        leafHash,
        position,
        merkleProof: proofs[position],
      })),
    };
  }

  verifyProof(leafHash: string, proof: readonly MerkleProofStep[], expectedRoot: string): boolean {
    try {
      let currentHash = this.normalizeHash(leafHash);
      const normalizedRoot = this.normalizeHash(expectedRoot);

      for (const step of proof) {
        if (step.position !== 'left' && step.position !== 'right') {
          return false;
        }
        const siblingHash = this.normalizeHash(step.hash);
        currentHash =
          step.position === 'left'
            ? this.hashPair(siblingHash, currentHash)
            : this.hashPair(currentHash, siblingHash);
      }

      return currentHash === normalizedRoot;
    } catch {
      return false;
    }
  }

  private hashPair(leftHash: string, rightHash: string): string {
    const left = this.stripPrefix(this.normalizeHash(leftHash));
    const right = this.stripPrefix(this.normalizeHash(rightHash));
    // Preserve the root algorithm already used by confirmed v1 anchors:
    // SHA-256 over the UTF-8 concatenation of two unprefixed hex hashes.
    const digest = createHash('sha256')
      .update(left + right, 'utf8')
      .digest('hex');
    return '0x' + digest;
  }

  private normalizeHash(hash: string): string {
    const normalized = typeof hash === 'string' ? hash.trim().toLowerCase() : '';
    if (!SHA256_HASH_PATTERN.test(normalized)) {
      throw new BadRequestException({
        message: 'Merkle hashes must be 0x-prefixed 32-byte SHA-256 values.',
        code: 'MERKLE_HASH_INVALID',
      });
    }
    return normalized;
  }

  private stripPrefix(hash: string): string {
    return hash.slice(2);
  }
}
