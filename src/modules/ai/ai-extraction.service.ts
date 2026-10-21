import {
  BadGatewayException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PrismaService } from '../../database/prisma.service.js';
import { assertNotArchived } from '../document-lifecycle/lifecycle-policy.js';
import { Prisma } from '../../generated/prisma/client.js';
import { ContractStatus } from '../../generated/prisma/enums.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import {
  CONTRACT_EXTRACTION_SCHEMA_VERSION,
  ContractExtractionDataDto,
  ContractExtractionResponseDto,
  type StoredContractExtraction,
} from './dto/contract-extraction-response.dto.js';
import { GeminiProvider } from './gemini.provider.js';

const contractVersionForExtractionSelect = {
  id: true,
  contractId: true,
  fileHash: true,
  filePublicId: true,
  extractedData: true,
  extractionRevision: true,
  contract: {
    select: {
      id: true,
      status: true,
      archivedAt: true,
    },
  },
} as const;

@Injectable()
export class AiExtractionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly hashingService: HashingService,
    private readonly geminiProvider: GeminiProvider,
  ) {}

  async extractContractVersion(
    contractId: string,
    versionId: string,
    ownerId: string,
    refresh = false,
  ): Promise<ContractExtractionResponseDto> {
    const version = await this.prisma.contractVersion.findFirst({
      where: {
        id: versionId,
        contractId,
        contract: { createdBy: ownerId },
      },
      select: contractVersionForExtractionSelect,
    });
    if (!version) {
      throw new NotFoundException({
        message: 'Contract version was not found.',
        code: 'CONTRACT_VERSION_NOT_FOUND',
      });
    }
    if (version.contract.status !== ContractStatus.DRAFT) {
      throw new ConflictException({
        message: 'AI extraction can only update a draft contract.',
        code: 'CONTRACT_NOT_EDITABLE',
      });
    }
    assertNotArchived(version.contract.archivedAt);

    if (!refresh) {
      const cached = this.readMatchingStoredExtraction(
        version.extractedData,
        version.id,
        version.fileHash,
      );
      if (cached) return ContractExtractionResponseDto.fromStored(contractId, cached, true);
    }

    if (!version.filePublicId) {
      throw new ConflictException({
        message: 'This legacy contract version has no managed source file for AI extraction.',
        code: 'AI_SOURCE_FILE_UNMANAGED',
      });
    }

    const fileBuffer = await this.cloudinaryService.downloadDocument(version.filePublicId);
    const documentType = this.hashingService.detectDocumentType(fileBuffer);
    if (!documentType) {
      throw new ConflictException({
        message: 'The stored contract document type is not supported.',
        code: 'AI_SOURCE_FILE_UNSUPPORTED',
      });
    }
    const downloadedHash = this.hashingService.hashBuffer(fileBuffer);
    if (downloadedHash.toLowerCase() !== version.fileHash.toLowerCase()) {
      throw new ConflictException({
        message: 'The stored contract document no longer matches its persisted hash.',
        code: 'AI_SOURCE_FILE_HASH_MISMATCH',
      });
    }

    const providerResult = await this.geminiProvider.extractDocument(
      fileBuffer,
      this.toMimeType(documentType),
      `contract-version-${version.id}`,
    );
    const data = this.validateExtractionData(providerResult.output);
    const stored: StoredContractExtraction = {
      schemaVersion: CONTRACT_EXTRACTION_SCHEMA_VERSION,
      sourceVersionId: version.id,
      sourceFileHash: version.fileHash,
      provider: 'gemini',
      model: providerResult.model,
      extractedAt: new Date().toISOString(),
      data,
    };

    await this.prisma.$transaction(async (transaction) => {
      const update = await transaction.contractVersion.updateMany({
        where: {
          id: version.id,
          contractId,
          fileHash: version.fileHash,
          extractionRevision: version.extractionRevision,
          contract: {
            createdBy: ownerId,
            status: ContractStatus.DRAFT,
            archivedAt: null,
          },
        },
        data: {
          extractedData: stored as unknown as Prisma.InputJsonObject,
          extractionRevision: { increment: 1 },
        },
      });
      if (update.count !== 1) {
        throw new ConflictException({
          message: 'The contract changed while AI extraction was running. Please review and retry.',
          code: 'AI_EXTRACTION_STATE_CHANGED',
        });
      }
      await transaction.auditLog.create({
        data: {
          entityType: 'CONTRACT_VERSION',
          entityId: version.id,
          action: 'CONTRACT_AI_EXTRACTION_SAVED',
          actorId: ownerId,
          actorType: 'USER',
          metadata: {
            schemaVersion: stored.schemaVersion,
            sourceVersionId: stored.sourceVersionId,
            sourceFileHash: stored.sourceFileHash,
            provider: stored.provider,
            model: stored.model,
            refreshed: refresh,
          },
        },
      });
    });

    return ContractExtractionResponseDto.fromStored(contractId, stored, false);
  }

  private validateExtractionData(candidate: unknown): ContractExtractionDataDto {
    const normalized = this.normalizeStrings(candidate);
    if (!this.isRecord(normalized)) throw this.invalidExtractionResponse();
    const data = plainToInstance(ContractExtractionDataDto, normalized);
    const errors = validateSync(data, {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      validationError: { target: false, value: false },
    });
    if (errors.length > 0) throw this.invalidExtractionResponse();

    for (const date of [data.effectiveDate, data.expiryDate, data.signedDate]) {
      if (date && !this.isCalendarDate(date)) {
        throw new BadGatewayException({
          message: 'The AI provider returned an invalid calendar date.',
          code: 'AI_EXTRACTION_RESPONSE_INVALID',
        });
      }
    }
    for (const obligation of data.obligations) {
      if (obligation.dueDate && !this.isCalendarDate(obligation.dueDate)) {
        throw new BadGatewayException({
          message: 'The AI provider returned an invalid obligation date.',
          code: 'AI_EXTRACTION_RESPONSE_INVALID',
        });
      }
    }
    return data;
  }

  private readMatchingStoredExtraction(
    candidate: Prisma.JsonValue | null,
    sourceVersionId: string,
    sourceFileHash: string,
  ): StoredContractExtraction | null {
    if (!this.isRecord(candidate)) return null;
    if (
      candidate.schemaVersion !== CONTRACT_EXTRACTION_SCHEMA_VERSION ||
      candidate.sourceVersionId !== sourceVersionId ||
      candidate.sourceFileHash !== sourceFileHash ||
      candidate.provider !== 'gemini' ||
      typeof candidate.model !== 'string' ||
      typeof candidate.extractedAt !== 'string'
    ) {
      return null;
    }

    try {
      const data = this.validateExtractionData(candidate.data);
      return {
        schemaVersion: CONTRACT_EXTRACTION_SCHEMA_VERSION,
        sourceVersionId,
        sourceFileHash,
        provider: 'gemini',
        model: candidate.model,
        extractedAt: candidate.extractedAt,
        data,
      };
    } catch {
      return null;
    }
  }

  private normalizeStrings(value: unknown): unknown {
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value)) return value.map((item) => this.normalizeStrings(item));
    if (this.isRecord(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, this.normalizeStrings(item)]),
      );
    }
    return value;
  }

  private isCalendarDate(value: string): boolean {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private invalidExtractionResponse(): BadGatewayException {
    return new BadGatewayException({
      message: 'The AI provider response did not match the required extraction schema.',
      code: 'AI_EXTRACTION_RESPONSE_INVALID',
    });
  }

  private toMimeType(
    documentType: 'PDF' | 'PNG' | 'JPEG',
  ): 'application/pdf' | 'image/png' | 'image/jpeg' {
    if (documentType === 'PDF') return 'application/pdf';
    if (documentType === 'PNG') return 'image/png';
    return 'image/jpeg';
  }
}
