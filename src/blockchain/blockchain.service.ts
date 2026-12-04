import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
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
  chainInstanceId: string | null;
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

export interface PreparedAnchorTransaction extends BlockchainDeploymentMetadata {
  txHash: string;
  walletNonce: bigint;
  signedTransaction: string;
}

export interface RecoveredAnchorTransaction extends BroadcastAnchorResult {
  blockNumber: bigint;
  blockHash: string;
  gasUsed: bigint;
  onChainBatchId: bigint;
}

export interface AnchorTransactionExpectation {
  chainId: bigint | null;
  chainInstanceId?: string | null;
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
  private readonly logger = new Logger(BlockchainService.name);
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
  /** Lower-cased executor addresses whose anchors verification accepts. */
  private readonly trustedExecutors: Set<string>;
  private chainInstanceId: string | null = null;
  private observedChainId: bigint | null = null;

  constructor(private readonly configService: ConfigService) {
    const rpcUrl = configService.get<string>('BLOCKCHAIN_RPC_URL')?.trim();
    const privateKey = configService.get<string>('BLOCKCHAIN_PRIVATE_KEY')?.trim();
    const contractAddress = configService.get<string>('CONTRACT_ADDRESS')?.trim();
    // Published service wallets (e.g. a rotated-out wallet that signed older anchors).
    this.trustedExecutors = new Set(
      (configService.get<string>('BLOCKCHAIN_TRUSTED_EXECUTORS') ?? '')
        .split(',')
        .map((address) => address.trim().toLowerCase())
        .filter((address) => address !== ''),
    );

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
    this.trustedExecutors.add(this.wallet.address.toLowerCase());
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
    this.contract = new ethers.Contract(this.contractAddress, REGISTRY_ABI, this.provider);
  }

  isConfigured(): boolean {
    return Boolean(this.provider && this.wallet && this.contract && this.contractAddress);
  }

  /**
   * Whether an on-chain executor is one of the published service wallets. The registry lets any
   * address call anchorBatch, so verification must not accept a root anchored by another wallet
   * even when a (possibly tampered) database record points to that transaction.
   */
  isTrustedExecutor(address: string): boolean {
    return this.trustedExecutors.has(address.toLowerCase());
  }

  getTrustedExecutorAddresses(): string[] {
    return [...this.trustedExecutors];
  }

  getConfiguredIdentity() {
    return {
      chainId: this.expectedChainId ?? this.observedChainId,
      chainInstanceId: this.chainInstanceId ?? null,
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
    chainInstanceId?: string | null;
  }): boolean {
    if (!this.isConfigured()) return false;
    if (identity.chainId == null || !identity.contractAddress) return false;
    const currentChain = this.expectedChainId ?? this.observedChainId;
    if (
      currentChain === 31337n &&
      (!this.chainInstanceId || identity.chainInstanceId !== this.chainInstanceId)
    )
      return false;
    if (currentChain !== null && identity.chainId !== currentChain) return false;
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

    let instanceId: string | null = null;
    if (network.chainId === 31337n) {
      try {
        const metadata: unknown = await this.provider!.send('hardhat_metadata', []);
        if (
          !metadata ||
          typeof metadata !== 'object' ||
          !('instanceId' in metadata) ||
          typeof metadata.instanceId !== 'string' ||
          !BYTES32_PATTERN.test(metadata.instanceId) ||
          !('chainId' in metadata) ||
          BigInt(String(metadata.chainId)) !== network.chainId
        )
          throw new Error('Invalid local node identity.');
        instanceId = metadata.instanceId.toLowerCase();
      } catch {
        throw new ServiceUnavailableException({
          code: 'BLOCKCHAIN_LOCAL_INSTANCE_UNAVAILABLE',
          message:
            'Unable to read the Hardhat node instance. Local nonce allocation and broadcast are paused.',
        });
      }
    }
    this.observedChainId = network.chainId;
    this.chainInstanceId = instanceId;
    return {
      networkKey: this.networkKey,
      chainId: network.chainId,
      chainInstanceId: instanceId,
      contractAddress: this.contractAddress!,
      deploymentId: this.deploymentId,
      executorAddress: this.wallet!.address,
      requiredConfirmations: this.requiredConfirmations,
    };
  }

  async refreshRuntimeIdentity(): Promise<void> {
    if (this.isConfigured()) await this.getDeploymentMetadata();
  }

  async getWalletTransactionCount(tag: 'pending' | 'latest', executor?: string): Promise<bigint> {
    await this.getDeploymentMetadata();
    // Bypass ethers' short-lived request cache while allocating nonces under the DB lock.
    return BigInt(
      await this.provider!.send('eth_getTransactionCount', [executor ?? this.wallet!.address, tag]),
    );
  }

  async prepareAnchorTransaction(
    merkleRoot: string,
    nonce: bigint,
  ): Promise<PreparedAnchorTransaction> {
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
    const balance = await this.provider!.getBalance(this.wallet!.address);
    if (balance === 0n) {
      throw new ServiceUnavailableException({
        message: 'The blockchain wallet has no native token to pay gas.',
        code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
      });
    }
    if (nonce > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error('Wallet nonce exceeds the safe range.');
    const fees = await this.getAnchorFees(deployment.chainId);
    const transaction = await this.wallet!.populateTransaction({
      to: this.contractAddress!,
      data: this.registryInterface.encodeFunctionData('anchorBatch', [merkleRoot]),
      nonce: Number(nonce),
      ...fees,
    });
    const feePerGas = transaction.maxFeePerGas ?? transaction.gasPrice;
    if (transaction.gasLimit == null || feePerGas == null) {
      throw new ServiceUnavailableException({
        code: 'BLOCKCHAIN_FEE_UNAVAILABLE',
        message: 'The RPC did not provide a gas limit and fee for the anchor transaction.',
      });
    }
    const maximumCost =
      ethers.toBigInt(transaction.gasLimit) * ethers.toBigInt(feePerGas) +
      ethers.toBigInt(transaction.value ?? 0);
    if (balance < maximumCost) {
      throw new ServiceUnavailableException({
        code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
        message: 'The blockchain wallet does not have enough native token for the maximum gas fee.',
      });
    }
    const signedTransaction = await this.wallet!.signTransaction(transaction);
    this.logger.log(
      JSON.stringify({
        event: 'ANCHOR_PREPARED',
        txHash: ethers.keccak256(signedTransaction),
        nonce: nonce.toString(),
        chainId: deployment.chainId.toString(),
        gasLimit: transaction.gasLimit?.toString(),
        gasPrice: transaction.gasPrice?.toString(),
        maxFeePerGas: transaction.maxFeePerGas?.toString(),
        maxPriorityFeePerGas: transaction.maxPriorityFeePerGas?.toString(),
        rpcAcknowledged: false,
      }),
    );
    return {
      ...deployment,
      txHash: ethers.keccak256(signedTransaction),
      walletNonce: nonce,
      signedTransaction,
    };
  }

  private async getAnchorFees(chainId: bigint): Promise<ethers.TransactionRequest> {
    const [block, rpcFees] = await Promise.all([
      this.provider!.getBlock('latest'),
      this.provider!.getFeeData(),
    ]);
    if (!block) throw new ServiceUnavailableException({ code: 'BLOCKCHAIN_FEE_UNAVAILABLE' });
    if (block.baseFeePerGas != null) {
      let priority = rpcFees.maxPriorityFeePerGas;
      let stationMax = 0n;
      let source = 'rpc';
      if (chainId === 80002n) {
        try {
          const response = await fetch('https://gasstation.polygon.technology/amoy', {
            signal: AbortSignal.timeout(5_000),
          });
          if (!response.ok) throw new Error('Gas station unavailable');
          const body = (await response.json()) as {
            standard?: { maxPriorityFee?: unknown; maxFee?: unknown };
          };
          const toWei = (value: unknown): bigint => {
            if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
              throw new Error('Invalid gas station fee');
            // Gas Station numbers are gwei and may have more than nine decimal places.
            return BigInt(Math.ceil(value * 1e9));
          };
          const stationPriority = toWei(body.standard?.maxPriorityFee);
          stationMax = toWei(body.standard?.maxFee);
          if (stationMax < stationPriority) throw new Error('Invalid fee relationship');
          priority = priority == null || stationPriority > priority ? stationPriority : priority;
          source = 'amoy-gas-station+rpc';
        } catch {
          this.logger.warn('ANCHOR_GAS_STATION_UNAVAILABLE: falling back to RPC fee data.');
          // eth_gasPrice is an additional dynamic signal when the priority-fee
          // method is unsupported (ethers otherwise silently falls back to 1 gwei).
          const gasPriceTip =
            rpcFees.gasPrice == null ? 0n : rpcFees.gasPrice - block.baseFeePerGas;
          if (priority == null || gasPriceTip > priority) priority = gasPriceTip;
        }
      }
      if (priority != null && priority > 0n) {
        const rpcMax = block.baseFeePerGas * 2n + priority;
        const maxFeePerGas = stationMax > rpcMax ? stationMax : rpcMax;
        this.logger.log(
          JSON.stringify({
            event: 'ANCHOR_FEE_SELECTED',
            source,
            baseFeePerGas: block.baseFeePerGas.toString(),
            maxPriorityFeePerGas: priority.toString(),
            maxFeePerGas: maxFeePerGas.toString(),
          }),
        );
        return { type: 2, maxFeePerGas, maxPriorityFeePerGas: priority };
      }
    } else if (rpcFees.gasPrice != null && rpcFees.gasPrice > 0n) {
      return { type: 0, gasPrice: rpcFees.gasPrice };
    }
    throw new ServiceUnavailableException({
      code: 'BLOCKCHAIN_FEE_UNAVAILABLE',
      message: 'No valid transaction fee is available.',
    });
  }

  async broadcastSignedTransaction(
    payload: string,
    expectedHash: string,
    chainInstanceId?: string | null,
  ): Promise<void> {
    const deployment = await this.getDeploymentMetadata();
    if (
      deployment.chainId === 31337n &&
      (!chainInstanceId || chainInstanceId !== deployment.chainInstanceId)
    )
      throw new ServiceUnavailableException({
        code: 'BLOCKCHAIN_LOCAL_INSTANCE_CHANGED',
        message:
          'This transaction belongs to an old or unidentified local node. It will not be replayed on the current instance.',
      });
    const transaction = ethers.Transaction.from(payload);
    if (
      transaction.hash !== expectedHash ||
      transaction.chainId !== deployment.chainId ||
      transaction.from?.toLowerCase() !== deployment.executorAddress.toLowerCase() ||
      transaction.to?.toLowerCase() !== deployment.contractAddress.toLowerCase()
    ) {
      throw new Error(
        'The durable transaction does not match the configured deployment or wallet.',
      );
    }
    this.logger.log(
      JSON.stringify({
        event: 'ANCHOR_BROADCAST_ATTEMPT',
        txHash: expectedHash,
        nonce: transaction.nonce,
      }),
    );
    const response = await this.provider!.broadcastTransaction(payload);
    if (response.hash !== expectedHash)
      throw new Error('RPC returned a different transaction hash.');
    this.logger.log(
      JSON.stringify({
        event: 'ANCHOR_BROADCAST_ACKNOWLEDGED',
        txHash: expectedHash,
        nonce: transaction.nonce,
      }),
    );
  }

  async findMinedTransactionByNonce(executor: string, nonce: bigint): Promise<string | null> {
    await this.getDeploymentMetadata();
    const latest = await this.provider!.getBlockNumber();
    const depth = this.configService.get<number>('BLOCKCHAIN_REPLACEMENT_SCAN_BLOCKS') ?? 128;
    const deadline = Date.now() + 20_000;
    for (let height = latest; height >= Math.max(0, latest - depth + 1); height--) {
      if (Date.now() >= deadline) return null;
      const block = await this.provider!.getBlock(height, true);
      if (!block) throw new Error('A block is unavailable during replacement lookup.');
      // Some RPCs ignore includeTransactions; getTransaction is the safe fallback.
      for (const hash of block.transactions) {
        if (Date.now() >= deadline) return null;
        let tx: ethers.TransactionResponse | null = null;
        try {
          tx = block.getPrefetchedTransaction(hash);
        } catch {
          /* RPC did not prefetch */
        }
        tx ??= await this.provider!.getTransaction(hash);
        if (tx && tx.from.toLowerCase() === executor.toLowerCase() && BigInt(tx.nonce) === nonce) {
          const receipt = await this.provider!.getTransactionReceipt(tx.hash);
          if (!receipt || !(await this.isCanonicalReceipt(receipt))) return null;
          return tx.hash;
        }
      }
    }
    return null;
  }

  private async isCanonicalReceipt(receipt: ethers.TransactionReceipt): Promise<boolean> {
    const canonical = await this.provider!.getBlock(receipt.blockNumber);
    if (!canonical) throw new Error('The canonical receipt block is unavailable.');
    return canonical.hash?.toLowerCase() === receipt.blockHash.toLowerCase();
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
    if ('chainInstanceId' in expectation) {
      const deployment = await this.getDeploymentMetadata();
      if (
        deployment.chainId === 31337n &&
        expectation.chainInstanceId !== deployment.chainInstanceId
      )
        throw new BlockchainEvidenceError(
          'DEPLOYMENT_MISMATCH',
          'The anchor belongs to another or unidentified local node instance.',
        );
    }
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
    this.logger.log(
      JSON.stringify({
        event: 'ANCHOR_RECEIPT_OBSERVED',
        txHash,
        present: receipt !== null,
        blockNumber: receipt?.blockNumber,
        status: receipt?.status,
        gasUsed: receipt?.gasUsed.toString(),
      }),
    );
    if (!receipt) return this.pendingObservation();
    if (!(await this.isCanonicalReceipt(receipt)))
      return {
        ...this.pendingObservation(),
        failureCode: 'ANCHOR_RECEIPT_NONCANONICAL',
      };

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
      // Failure to read storage is not proof that storage is incorrect. Let the
      // worker retry RPC errors; only explicit evidence mismatches are terminal.
      if (!(error instanceof BlockchainEvidenceError)) throw error;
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
      chainInstanceId?: string | null;
      contractAddress: string | null;
      requiredConfirmations?: number;
    },
  ): Promise<AnchoredBatchOnChain | null> {
    this.assertConfigured();
    if (!TRANSACTION_HASH_PATTERN.test(txHash)) return null;
    const deployment = await this.getDeploymentMetadata();
    if (
      deployment.chainId === 31337n &&
      identity &&
      'chainInstanceId' in identity &&
      identity.chainInstanceId !== deployment.chainInstanceId
    )
      throw new BlockchainEvidenceError(
        'DEPLOYMENT_MISMATCH',
        'The anchor belongs to another or unidentified local node instance.',
      );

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
    if (!(await this.isCanonicalReceipt(receipt)))
      throw new BlockchainEvidenceError(
        'PENDING_CONFIRMATIONS',
        'The receipt block is no longer canonical.',
      );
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
