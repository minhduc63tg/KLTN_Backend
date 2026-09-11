import { Body, Controller, Post } from '@nestjs/common';
import { AnchoringService } from './anchoring.service.js';


@Controller('blockchain')
export class BlockchainController {
    constructor(
        private readonly anchoringService: AnchoringService,
    ) { }

    @Post('anchor')
    async anchor(
        @Body()
        body: {
            items: {
                leafHash: string;
                contractVersionId: string;
                appendixId?: string;
            }[];
        },
    ) {
        return this.anchoringService.createBatch(body.items);
    }
}