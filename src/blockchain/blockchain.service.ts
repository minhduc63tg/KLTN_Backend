import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ethers } from 'ethers';

@Injectable()
export class BlockchainService {
    private readonly provider: ethers.JsonRpcProvider;
    private readonly wallet: ethers.Wallet;
    private readonly contract: ethers.Contract;

    constructor(private readonly configService: ConfigService) {
        const rpcUrl = configService.get<string>('BLOCKCHAIN_RPC_URL');
        const privateKey = configService.get<string>('BLOCKCHAIN_PRIVATE_KEY');
        const contractAddress = configService.get<string>('CONTRACT_ADDRESS');

        this.provider = new ethers.JsonRpcProvider(rpcUrl);

        this.wallet = new ethers.Wallet(
            privateKey!,
            this.provider,
        );

        const abi = [
            'function anchorBatch(bytes32 merkleRoot) external',
        ];

        this.contract = new ethers.Contract(
            contractAddress!,
            abi,
            this.wallet,
        );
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
}