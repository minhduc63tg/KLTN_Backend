import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ethers } from 'ethers';
import { BlockchainEvidenceError } from './blockchain-evidence.error.js';

const REGISTRY_ABI = [
  'function anchorBatch(bytes32 merkleRoot) external',
  'function getBatchCount() external view returns (uint256)',
  'function getBatch(uint256 batchId) external view returns (bytes32 merkleRoot, uint256 timestamp, address executor)',
  'event BatchAnchored(uint256 indexed batchId, bytes32 indexed merkleRoot, uint256 timestamp, address indexed executor)',
] as const;

const TRANSACTION_HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const BYTES32_PATTERN = /^0x[0-9a-fA-F]{64}$/;

export interface AnchoredBatchOnChain {
  batchId: bigint;
  merkleRoot: string;
  timestamp: bigint;
  executor: string;
}

export interface BlockchainDeploymentMetadata {
  networkKey: string;
  chainId: bigint;
  contractAddress: string;
  deploymentId: string;
  executorAddress: string;
  requiredConfirmations: number;
}

export interface BroadcastAnchorResult extends BlockchainDeploymentMetadata {
  txHash: string;
  walletNonce: bigint;
  broadcastAt: Date;
}

export interface RecoveredAnchorTransaction extends BroadcastAnchorResult {
  blockNumber: bigint;
  blockHash: string;
  gasUsed: bigint;
  onChainBatchId: bigint;
}

export interface AnchorTransactionExpectation {
  chainId: bigint | null;
  contractAddress: string | null;
  executorAddress: string | null;
  merkleRoot: string;
  requiredConfirmations: number;
}

export interface AnchorTransactionObservation {
  state: 'PENDING' | 'CONFIRMED' | 'FAILED';
  confirmations: number;
  blockNumber: bigint | null;
  blockHash: string | null;
  gasUsed: bigint | null;
  anchoredBatch: AnchoredBatchOnChain | null;
  failureCode: string | null;
  failureMessage: string | null;
}

@Injectable()
export class BlockchainService {
  private readonly provider: ethers.JsonRpcProvider | null;
  private readonly wallet: ethers.Wallet | null;
  private readonly contract: ethers.Contract | null;
  private readonly contractAddress: string | null;
  private readonly registryInterface = new ethers.Interface(REGISTRY_ABI);
  private readonly networkKey: string;
  private readonly deploymentId: string;
  private readonly deploymentBlock: number;
  private readonly expectedChainId: bigint | null;
  private readonly requiredConfirmations: number;
  private readonly logBlockRange: number;

  constructor(private readonly configService: ConfigService) {
    const rpcUrl = configService.get<string>('BLOCKCHAIN_RPC_URL')?.trim();
    const privateKey = configService.get<string>('BLOCKCHAIN_PRIVATE_KEY')?.trim();
    const contractAddress = configService.get<string>('CONTRACT_ADDRESS')?.trim();

    this.networkKey = configService.get<string>('BLOCKCHAIN_NETWORK_KEY') ?? 'local';
    this.deploymentId =
      configService.get<string>('BLOCKCHAIN_DEPLOYMENT_ID') ?? 'contract-registry-v1';
    this.deploymentBlock = configService.get<number>('BLOCKCHAIN_DEPLOYMENT_BLOCK') ?? 0;
    const configuredChainId = configService.get<string>('BLOCKCHAIN_CHAIN_ID')?.trim();
    this.expectedChainId = configuredChainId ? BigInt(configuredChainId) : null;
    this.requiredConfirmations =
      configService.get<number>('BLOCKCHAIN_REQUIRED_CONFIRMATIONS') ?? 1;
    this.logBlockRange = configService.get<number>('BLOCKCHAIN_LOG_BLOCK_RANGE') ?? 1_000;

    if (!rpcUrl || !privateKey || !contractAddress) {
      this.provider = null;
      this.wallet = null;
      this.contract = null;
      this.contractAddress = null;
      return;
    }

    const request = new ethers.FetchRequest(rpcUrl);
    request.timeout = 15_000;
    this.provider = new ethers.JsonRpcProvider(request);
    this.wallet = new ethers.Wallet(privateKey, this.provider);
    if (this.expectedChainId !== null && this.expectedChainId !== 31337n) {
      for (let index = 0; index < 20; index++) {
        const developmentWallet = ethers.HDNodeWallet.fromPhrase(
          'test test test test test test test test test test test junk',
          undefined,
          `m/44'/60'/0'/0/${index}`,
        );
        if (developmentWallet.address === this.wallet.address) {
          throw new Error('Use a dedicated testnet wallet, not a public Hardhat development key.');
        }
      }
    }
    this.contractAddress = ethers.getAddress(contractAddress);
    this.contract = new ethers.Contract(
      this.contractAddress,
      REGISTRY_ABI,
      new ethers.NonceManager(this.wallet),
    );
  }

  isConfigured(): boolean {
    return Boolean(this.provider && this.wallet && this.contract && this.contractAddress);
  }

  getConfiguredIdentity() {
    return {
      chainId: this.expectedChainId,
      contractAddress: this.contractAddress,
      networkKey: this.networkKey,
      deploymentId: this.deploymentId,
    };
  }

  isCurrentDeployment(identity: {
    chainId?: bigint | null;
    contractAddress?: string | null;
    deploymentId?: string | null;
    networkKey?: string | null;
  }): boolean {
    if (!this.isConfigured()) return false;
    if (
      identity.chainId != null &&
      this.expectedChainId !== null &&
      identity.chainId !== this.expectedChainId
    )
      return false;
    if (
      identity.contractAddress &&
      identity.contractAddress.toLowerCase() !== this.contractAddress!.toLowerCase()
    )
      return false;
    // Deployment labels are descriptive; chain ID and contract address identify on-chain evidence.
    if (
      this.expectedChainId === null &&
      identity.networkKey &&
      identity.networkKey !== this.networkKey
    )
      return false;
    return true;
  }

  async getDeploymentMetadata(): Promise<BlockchainDeploymentMetadata> {
    this.assertConfigured();
    const network = await this.provider!.getNetwork();
    if (this.expectedChainId !== null && network.chainId !== this.expectedChainId) {
      throw new ServiceUnavailableException({
        message: 'The RPC is connected to a different chain than configured.',
        code: 'BLOCKCHAIN_CHAIN_ID_MISMATCH',
      });
    }

    return {
      networkKey: this.networkKey,
      chainId: network.chainId,
      contractAddress: this.contractAddress!,
      deploymentId: this.deploymentId,
      executorAddress: this.wallet!.address,
      requiredConfirmations: this.requiredConfirmations,
    };
  }

  async broadcastAnchorBatch(merkleRoot: string): Promise<BroadcastAnchorResult> {
    if (!BYTES32_PATTERN.test(merkleRoot)) {
      throw new Error('The Merkle root must be a bytes32 value.');
    }
    const deployment = await this.getDeploymentMetadata();
    if ((await this.provider!.getCode(this.contractAddress!)) === '0x') {
      throw new ServiceUnavailableException({
        message: 'No registry contract exists at the configured address on this network.',
        code: 'BLOCKCHAIN_REGISTRY_NOT_DEPLOYED',
      });
    }
    await this.contract!.getBatchCount();
    if ((await this.provider!.getBalance(this.wallet!.address)) === 0n) {
      throw new ServiceUnavailableException({
        message: 'The blockchain wallet has no native token to pay gas.',
        code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
      });
    }
    const transaction = (await this.contract!.anchorBatch(
      merkleRoot,
    )) as ethers.ContractTransactionResponse;
    if (!TRANSACTION_HASH_PATTERN.test(transaction.hash)) {
      throw new Error('The blockchain RPC returned an invalid transaction hash.');
    }

    return {
      ...deployment,
      txHash: transaction.hash,
      walletNonce: BigInt(transaction.nonce),
      broadcastAt: new Date(),
    };
  }

  async findAnchorTransactionByMerkleRoot(
    merkleRoot: string,
  ): Promise<RecoveredAnchorTransaction | null> {
    this.assertConfigured();
    if (!BYTES32_PATTERN.test(merkleRoot)) {
      throw new Error('The Merkle root must be a bytes32 value.');
    }

    const event = this.registryInterface.getEvent('BatchAnchored');
    if (!event) throw new Error('The BatchAnchored event is missing from the registry ABI.');

    const deployment = await this.getDeploymentMetadata();
    const latestBlock = await this.provider!.getBlockNumber();
    let log: ethers.Log | undefined;
    // Public RPCs limit eth_getLogs ranges. Search newest chunks first.
    for (
      let toBlock = latestBlock;
      toBlock >= this.deploymentBlock;
      toBlock -= this.logBlockRange
    ) {
      const logs = await this.provider!.getLogs({
        address: this.contractAddress!,
        fromBlock: Math.max(this.deploymentBlock, toBlock - this.logBlockRange + 1),
        toBlock,
        topics: [event.topicHash, null, merkleRoot, ethers.zeroPadValue(this.wallet!.address, 32)],
      });
      log = logs.at(-1);
      if (log) break;
    }
    if (!log) return null;

    const [receipt, transaction, block] = await Promise.all([
      this.provider!.getTransactionReceipt(log.transactionHash),
      this.provider!.getTransaction(log.transactionHash),
      this.provider!.getBlock(log.blockNumber),
    ]);
    if (!receipt || receipt.status !== 1 || !transaction || !block) {
      throw new Error('The recovered anchor event has incomplete transaction metadata.');
    }

    const anchoredBatch = await this.readAnchoredBatch(receipt, this.contractAddress!);
    if (!anchoredBatch || anchoredBatch.merkleRoot.toLowerCase() !== merkleRoot.toLowerCase()) {
      throw new Error('The recovered transaction does not contain the expected Merkle root.');
    }
    if (anchoredBatch.executor.toLowerCase() !== deployment.executorAddress.toLowerCase()) {
      throw new Error('The recovered transaction was sent by a different executor.');
    }

    return {
      ...deployment,
      txHash: log.transactionHash,
      walletNonce: BigInt(transaction.nonce),
      broadcastAt: new Date(block.timestamp * 1_000),
      blockNumber: BigInt(receipt.blockNumber),
      blockHash: receipt.blockHash,
      gasUsed: receipt.gasUsed,
      onChainBatchId: anchoredBatch.batchId,
    };
  }

  async observeAnchorTransaction(
    txHash: string,
    expectation: AnchorTransactionExpectation,
  ): Promise<AnchorTransactionObservation> {
    this.assertConfigured();
    if (!TRANSACTION_HASH_PATTERN.test(txHash)) {
      return this.failedObservation('ANCHOR_TX_HASH_INVALID', 'The transaction hash is invalid.');
    }

    const network = await this.provider!.getNetwork();
    if (expectation.chainId !== null && network.chainId !== expectation.chainId) {
      throw new Error(
        `The configured RPC is on chain ${network.chainId}, but this batch belongs to chain ${expectation.chainId}.`,
      );
    }

    const receipt = await this.provider!.getTransactionReceipt(txHash);
    if (!receipt) return this.pendingObservation();

    const latestBlock = await this.provider!.getBlockNumber();
    const confirmations = Math.max(0, latestBlock - receipt.blockNumber + 1);
    const receiptFields = {
      confirmations,
      blockNumber: BigInt(receipt.blockNumber),
      blockHash: receipt.blockHash,
      gasUsed: receipt.gasUsed,
    };
    if (receipt.status !== 1) {
      return {
        state: 'FAILED',
        ...receiptFields,
        anchoredBatch: null,
        failureCode: 'ANCHOR_TRANSACTION_REVERTED',
        failureMessage: 'The blockchain transaction reverted.',
      };
    }

    const contractAddress = ethers.getAddress(expectation.contractAddress ?? this.contractAddress!);
    let anchoredBatch: AnchoredBatchOnChain | null;
    try {
      anchoredBatch = await this.readAnchoredBatch(receipt, contractAddress);
    } catch (error) {
      return {
        state: 'FAILED',
        ...receiptFields,
        anchoredBatch: null,
        failureCode: 'ANCHOR_ON_CHAIN_DATA_MISMATCH',
        failureMessage: this.errorMessage(error),
      };
    }
    if (!anchoredBatch) {
      return {
        state: 'FAILED',
        ...receiptFields,
        anchoredBatch: null,
        failureCode: 'ANCHOR_EVENT_NOT_FOUND',
        failureMessage: 'The confirmed transaction has no matching BatchAnchored event.',
      };
    }
    if (anchoredBatch.merkleRoot.toLowerCase() !== expectation.merkleRoot.toLowerCase()) {
      return {
        state: 'FAILED',
        ...receiptFields,
        anchoredBatch,
        failureCode: 'ANCHOR_MERKLE_ROOT_MISMATCH',
        failureMessage: 'The on-chain Merkle root differs from the reserved batch root.',
      };
    }
    if (
      expectation.executorAddress &&
      anchoredBatch.executor.toLowerCase() !== expectation.executorAddress.toLowerCase()
    ) {
      return {
        state: 'FAILED',
        ...receiptFields,
        anchoredBatch,
        failureCode: 'ANCHOR_EXECUTOR_MISMATCH',
        failureMessage: 'The on-chain executor differs from the reserved wallet.',
      };
    }

    return {
      state: confirmations >= expectation.requiredConfirmations ? 'CONFIRMED' : 'PENDING',
      ...receiptFields,
      anchoredBatch,
      failureCode: null,
      failureMessage: null,
    };
  }

  async getAnchoredBatch(
    txHash: string,
    identity?: {
      chainId: bigint | null;
      contractAddress: string | null;
      requiredConfirmations?: number;
    },
  ): Promise<AnchoredBatchOnChain | null> {
    this.assertConfigured();
    if (!TRANSACTION_HASH_PATTERN.test(txHash)) return null;
    await this.getDeploymentMetadata();

    if (identity?.chainId !== null && identity?.chainId !== undefined) {
      const network = await this.provider!.getNetwork();
      if (network.chainId !== identity.chainId) {
        throw new BlockchainEvidenceError(
          'NETWORK_MISMATCH',
          `The configured RPC is on chain ${network.chainId}, but this batch belongs to chain ${identity.chainId}.`,
        );
      }
    }

    const receipt = await this.provider!.getTransactionReceipt(txHash);
    if (!receipt) return null;
    if (receipt.status !== 1)
      throw new BlockchainEvidenceError('TRANSACTION_REVERTED', 'The anchor transaction reverted.');
    if (identity?.requiredConfirmations) {
      const latestBlock = await this.provider!.getBlockNumber();
      if (latestBlock - receipt.blockNumber + 1 < identity.requiredConfirmations) {
        throw new BlockchainEvidenceError(
          'PENDING_CONFIRMATIONS',
          'The transaction has not reached the required confirmation depth.',
        );
      }
    }
    const anchoredBatch = await this.readAnchoredBatch(
      receipt,
      ethers.getAddress(identity?.contractAddress ?? this.contractAddress!),
    );
    if (!anchoredBatch)
      throw new BlockchainEvidenceError(
        'EVIDENCE_MISMATCH',
        'No matching registry anchor event exists in this transaction.',
      );
    return anchoredBatch;
  }

  async isTransactionMissing(txHash: string): Promise<boolean> {
    this.assertConfigured();
    await this.getDeploymentMetadata();
    return (await this.provider!.getTransaction(txHash)) === null;
  }

  private async readAnchoredBatch(
    receipt: ethers.TransactionReceipt,
    contractAddress: string,
  ): Promise<AnchoredBatchOnChain | null> {
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== contractAddress.toLowerCase()) continue;

      let parsedLog: ethers.LogDescription | null;
      try {
        parsedLog = this.registryInterface.parseLog({
          data: log.data,
          topics: [...log.topics],
        });
      } catch {
        continue;
      }
      if (!parsedLog || parsedLog.name !== 'BatchAnchored') continue;

      const batchId = this.toBigInt(parsedLog.args[0], 'batch ID');
      const eventRoot = this.toBytes32(parsedLog.args[1], 'event Merkle root');
      const eventTimestamp = this.toBigInt(parsedLog.args[2], 'event timestamp');
      const eventExecutor = ethers.getAddress(String(parsedLog.args[3]));
      const readContract =
        this.contract &&
        this.contractAddress &&
        contractAddress.toLowerCase() === this.contractAddress.toLowerCase()
          ? this.contract
          : new ethers.Contract(contractAddress, REGISTRY_ABI, this.provider!);
      const storedBatch = (await readContract.getBatch(batchId)) as readonly unknown[];
      const merkleRoot = this.toBytes32(storedBatch[0], 'stored Merkle root');
      const timestamp = this.toBigInt(storedBatch[1], 'stored timestamp');
      const executor = ethers.getAddress(String(storedBatch[2]));

      if (merkleRoot !== eventRoot || timestamp !== eventTimestamp || executor !== eventExecutor) {
        throw new BlockchainEvidenceError(
          'EVIDENCE_MISMATCH',
          'Blockchain batch storage does not match its anchor event.',
        );
      }
      return { batchId, merkleRoot, timestamp, executor };
    }
    return null;
  }

  private pendingObservation(): AnchorTransactionObservation {
    return {
      state: 'PENDING',
      confirmations: 0,
      blockNumber: null,
      blockHash: null,
      gasUsed: null,
      anchoredBatch: null,
      failureCode: null,
      failureMessage: null,
    };
  }

  private failedObservation(code: string, message: string): AnchorTransactionObservation {
    return {
      state: 'FAILED',
      confirmations: 0,
      blockNumber: null,
      blockHash: null,
      gasUsed: null,
      anchoredBatch: null,
      failureCode: code,
      failureMessage: message,
    };
  }

  private assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException({
        message: 'Blockchain integration is not configured.',
        code: 'BLOCKCHAIN_NOT_CONFIGURED',
      });
    }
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

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Unknown blockchain integrity error.';
  }
}
