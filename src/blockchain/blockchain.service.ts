import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ethers } from 'ethers';

export interface AnchoredBatchOnChain {
  batchId: bigint;
  merkleRoot: string;
  timestamp: bigint;
  executor: string;
}

const TRANSACTION_HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const BYTES32_PATTERN = /^0x[0-9a-fA-F]{64}$/;

@Injectable()
export class BlockchainService {
  private readonly provider: ethers.JsonRpcProvider;
  private readonly wallet: ethers.Wallet;
  private readonly contract: ethers.Contract;
  private readonly contractAddress: string;

  constructor(private readonly configService: ConfigService) {
    const rpcUrl = configService.get<string>('BLOCKCHAIN_RPC_URL');
    const privateKey = configService.get<string>('BLOCKCHAIN_PRIVATE_KEY');
    const contractAddress = configService.get<string>('CONTRACT_ADDRESS');

    this.provider = new ethers.JsonRpcProvider(rpcUrl);

    this.wallet = new ethers.Wallet(privateKey!, this.provider);
    this.contractAddress = ethers.getAddress(contractAddress!);

    const abi = [
      'function anchorBatch(bytes32 merkleRoot) external',
      'function getBatch(uint256 batchId) external view returns (bytes32 merkleRoot, uint256 timestamp, address executor)',
      'event BatchAnchored(uint256 indexed batchId, bytes32 indexed merkleRoot, uint256 timestamp, address indexed executor)',
    ];

    this.contract = new ethers.Contract(this.contractAddress, abi, this.wallet);
  }

  async anchorBatch(merkleRoot: string) {
    const tx = await this.contract.anchorBatch(merkleRoot);

    const receipt = await tx.wait();

    return {
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      gasUsed: receipt.gasUsed.toString(),
    };
  }

  async getAnchoredBatch(txHash: string): Promise<AnchoredBatchOnChain | null> {
    if (!TRANSACTION_HASH_PATTERN.test(txHash)) {
      return null;
    }

    const receipt = await this.provider.getTransactionReceipt(txHash);
    if (!receipt || receipt.status !== 1) {
      return null;
    }

    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== this.contractAddress.toLowerCase()) {
        continue;
      }

      let parsedLog: ethers.LogDescription | null;
      try {
        parsedLog = this.contract.interface.parseLog({ data: log.data, topics: [...log.topics] });
      } catch {
        continue;
      }
      if (!parsedLog || parsedLog.name !== 'BatchAnchored') {
        continue;
      }

      const batchId = this.toBigInt(parsedLog.args[0], 'batch ID');
      const eventRoot = this.toBytes32(parsedLog.args[1], 'event Merkle root');
      const eventTimestamp = this.toBigInt(parsedLog.args[2], 'event timestamp');
      const eventExecutor = ethers.getAddress(String(parsedLog.args[3]));
      const storedBatch = (await this.contract.getBatch(batchId)) as readonly unknown[];
      const merkleRoot = this.toBytes32(storedBatch[0], 'stored Merkle root');
      const timestamp = this.toBigInt(storedBatch[1], 'stored timestamp');
      const executor = ethers.getAddress(String(storedBatch[2]));

      if (merkleRoot !== eventRoot || timestamp !== eventTimestamp || executor !== eventExecutor) {
        throw new Error('Blockchain batch storage does not match its anchor event.');
      }

      return { batchId, merkleRoot, timestamp, executor };
    }

    return null;
  }

  private toBytes32(value: unknown, label: string): string {
    const normalized = String(value).toLowerCase();
    if (!BYTES32_PATTERN.test(normalized)) {
      throw new Error(`Invalid ${label} returned by the blockchain.`);
    }
    return normalized;
  }

  private toBigInt(value: unknown, label: string): bigint {
    try {
      const parsed = BigInt(String(value));
      if (parsed < 0n) throw new Error();
      return parsed;
    } catch {
      throw new Error(`Invalid ${label} returned by the blockchain.`);
    }
  }
}
