import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { MerkleProofStep } from './types/merkle-proof.type.js';
import { MerkleService } from './merkle.service.js';

describe('MerkleService', () => {
  const service = new MerkleService();
  const leaf = (value: string): string => '0x' + createHash('sha256').update(value).digest('hex');

  it('rejects an empty tree and malformed leaf hashes', () => {
    expect(() => service.buildMerkleRoot([])).toThrow(BadRequestException);
    expect(() => service.buildMerkleRoot(['0x1234'])).toThrow(BadRequestException);
  });

  it('uses the only leaf as the root without adding proof steps', () => {
    const onlyLeaf = leaf('only');
    const result = service.buildMerkleRoot([onlyLeaf]);

    expect(result.merkleRoot).toBe(onlyLeaf);
    expect(result.items).toEqual([{ leafHash: onlyLeaf, position: 0, merkleProof: [] }]);
    expect(service.verifyProof(onlyLeaf, [], result.merkleRoot)).toBe(true);
  });

  it('builds the stable v1 root and verifies every leaf in an even tree', () => {
    const leaves = ['a', 'b', 'c', 'd'].map(leaf);
    const result = service.buildMerkleRoot(leaves);

    expect(result.merkleRoot).toBe(
      '0x58c89d709329eb37285837b042ab6ff72c7c8f74de0446b091b6a0131c102cfd',
    );
    expect(result.items.map((item) => item.merkleProof.map((step) => step.position))).toEqual([
      ['right', 'right'],
      ['left', 'right'],
      ['right', 'left'],
      ['left', 'left'],
    ]);
    for (const item of result.items) {
      expect(service.verifyProof(item.leafHash, item.merkleProof, result.merkleRoot)).toBe(true);
    }
  });

  it.each([3, 5])('duplicates odd nodes and verifies all leaves in a %i-leaf tree', (size) => {
    const leaves = Array.from({ length: size }, (_, index) => leaf('leaf-' + index));
    const result = service.buildMerkleRoot(leaves);

    for (const item of result.items) {
      expect(service.verifyProof(item.leafHash, item.merkleProof, result.merkleRoot)).toBe(true);
    }
    expect(result.items[size - 1].merkleProof[0]).toEqual({
      hash: leaves[size - 1],
      position: 'right',
    });
  });

  it('rejects tampered leaves, proof hashes, directions, and roots', () => {
    const result = service.buildMerkleRoot([leaf('a'), leaf('b'), leaf('c'), leaf('d')]);
    const item = result.items[1];
    const tamperedProof = item.merkleProof.map((step) => ({ ...step }));
    tamperedProof[0].hash = leaf('tampered');
    const invalidDirection = [
      { ...item.merkleProof[0], position: 'up' },
      ...item.merkleProof.slice(1),
    ] as unknown as MerkleProofStep[];

    expect(service.verifyProof(leaf('tampered'), item.merkleProof, result.merkleRoot)).toBe(false);
    expect(service.verifyProof(item.leafHash, tamperedProof, result.merkleRoot)).toBe(false);
    expect(service.verifyProof(item.leafHash, invalidDirection, result.merkleRoot)).toBe(false);
    expect(service.verifyProof(item.leafHash, item.merkleProof, leaf('wrong-root'))).toBe(false);
  });
});
