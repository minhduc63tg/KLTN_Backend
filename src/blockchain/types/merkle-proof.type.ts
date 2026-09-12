export type MerkleProofPosition = 'left' | 'right';

export type MerkleProofStep = {
  hash: string;
  position: MerkleProofPosition;
};

export interface MerkleTreeItem {
  leafHash: string;
  position: number;
  merkleProof: MerkleProofStep[];
}

export interface MerkleTreeResult {
  merkleRoot: string;
  items: MerkleTreeItem[];
}
