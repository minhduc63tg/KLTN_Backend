import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { ContractStatus } from '../../generated/prisma/enums.js';
import { PartnersService } from '../partners/partners.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import type { CreateContractDto } from './dto/create-contract.dto.js';
import type { CreateContractVersionDto } from './dto/create-contract-version.dto.js';
import {
  ContractResponseDto,
  PaginatedContractsResponseDto,
  type ContractRecord,
} from './dto/contract-response.dto.js';
import { ContractVersionResponseDto } from './dto/contract-version-response.dto.js';
import type { ListContractsQueryDto } from './dto/list-contracts-query.dto.js';
import type { UpdateContractDto } from './dto/update-contract.dto.js';
import { canManageAppendicesForContract } from './contract-appendix-policy.js';
import { assertNotArchived } from '../document-lifecycle/lifecycle-policy.js';

const contractListSelect = {
  id: true,
  code: true,
  title: true,
  status: true,
  archivedAt: true,
  closedAt: true,
  closureReason: true,
  partnerId: true,
  createdBy: true,
  signingVersionId: true,
  effectiveDate: true,
  expiryDate: true,
  finalizationStatus: true,
  finalizationAttempts: true,
  finalizationError: true,
  createdAt: true,
  updatedAt: true,
  partner: { select: { id: true, name: true, email: true } },
  _count: { select: { versions: true, appendices: true } },
} as const;

const contractSelect = {
  ...contractListSelect,
  extractedData: true,
} as const;

const contractVersionSelect = {
  id: true,
  contractId: true,
  versionNumber: true,
  fileUrl: true,
  fileHash: true,
  filePublicId: true,
  extractedData: true,
  changeNote: true,
  createdBy: true,
  createdAt: true,
} as const;

@Injectable()
export class ContractsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly partnersService: PartnersService,
    private readonly hashingService: HashingService,
    private readonly cloudinaryService: CloudinaryService,
  ) {}

  async create(createdBy: string, dto: CreateContractDto): Promise<ContractResponseDto> {
    if (dto.partnerId) {
      await this.partnersService.assertOwned(dto.partnerId, createdBy);
    }
    const effectiveDate = this.toDate(dto.effectiveDate);
    const expiryDate = this.toDate(dto.expiryDate);
    this.assertDateOrder(effectiveDate, expiryDate);

    try {
      const contract = await this.prisma.$transaction(async (transaction) => {
        const created = await transaction.contract.create({
          data: {
            code: dto.code.trim().toUpperCase(),
            title: dto.title.trim(),
            createdBy,
            ...(dto.partnerId ? { partnerId: dto.partnerId } : {}),
            ...(effectiveDate ? { effectiveDate } : {}),
            ...(expiryDate ? { expiryDate } : {}),
          },
          select: contractSelect,
        });
        await transaction.auditLog.create({
          data: {
            entityType: 'CONTRACT',
            entityId: created.id,
            action: 'CONTRACT_CREATED',
            actorId: createdBy,
            actorType: 'USER',
            metadata: {
              contractId: created.id,
              code: created.code,
              partnerId: created.partnerId,
            },
          },
        });
        return created;
      });
      return ContractResponseDto.fromRecord(contract as ContractRecord);
    } catch (error) {
      this.rethrowContractCodeConflict(error);
    }
  }

  async list(
    createdBy: string,
    query: ListContractsQueryDto,
  ): Promise<PaginatedContractsResponseDto> {
    const search = query.search?.trim();
    const where = {
      createdBy,
      ...(query.archive === 'all' || query.status === ContractStatus.ARCHIVED
        ? {}
        : query.archive === 'archived'
          ? { AND: [{ OR: [{ archivedAt: { not: null } }, { status: ContractStatus.ARCHIVED }] }] }
          : { archivedAt: null, status: { not: ContractStatus.ARCHIVED } }),
      ...(query.status ? { status: query.status } : {}),
      ...(query.partnerId ? { partnerId: query.partnerId } : {}),
      ...(search
        ? {
            OR: [
              { code: { contains: search, mode: 'insensitive' as const } },
              { title: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [contracts, total] = await Promise.all([
      this.prisma.contract.findMany({
        where,
        select: contractListSelect,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.contract.count({ where }),
    ]);

    return {
      data: contracts.map((contract) => ContractResponseDto.fromRecord(contract as ContractRecord)),
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    };
  }

  async getOwned(id: string, createdBy: string): Promise<ContractResponseDto> {
    const contract = await this.findOwnedRecord(id, createdBy);
    return ContractResponseDto.fromRecord(contract);
  }

  async update(
    id: string,
    createdBy: string,
    dto: UpdateContractDto,
  ): Promise<ContractResponseDto> {
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException({
        message: 'At least one contract field must be provided.',
        code: 'NO_CONTRACT_CHANGES',
      });
    }
    const existing = await this.findOwnedRecord(id, createdBy);
    this.assertDraft(existing.status, existing.archivedAt);
    if (dto.partnerId) {
      await this.partnersService.assertOwned(dto.partnerId, createdBy);
    }

    const effectiveDate =
      dto.effectiveDate !== undefined ? this.toDate(dto.effectiveDate) : existing.effectiveDate;
    const expiryDate =
      dto.expiryDate !== undefined ? this.toDate(dto.expiryDate) : existing.expiryDate;
    this.assertDateOrder(effectiveDate, expiryDate);

    const changedFields = Object.keys(dto);
    const contract = await this.prisma
      .$transaction(
        async (transaction) => {
          const changed = await transaction.contract.updateMany({
            where: { id, createdBy, status: ContractStatus.DRAFT, archivedAt: null },
            data: {
              ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
              ...(dto.partnerId !== undefined ? { partnerId: dto.partnerId } : {}),
              ...(dto.effectiveDate !== undefined ? { effectiveDate } : {}),
              ...(dto.expiryDate !== undefined ? { expiryDate } : {}),
            },
          });
          if (changed.count !== 1) this.assertDraft(ContractStatus.PENDING_SIGNATURE);
          const updated = await transaction.contract.findUniqueOrThrow({
            where: { id },
            select: contractSelect,
          });
          await transaction.auditLog.create({
            data: {
              entityType: 'CONTRACT',
              entityId: id,
              action: 'CONTRACT_UPDATED',
              actorId: createdBy,
              actorType: 'USER',
              metadata: { contractId: id, changedFields },
            },
          });
          return updated;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      )
      .catch((error: unknown) => this.rethrowContractStateConflict(error));
    return ContractResponseDto.fromRecord(contract as ContractRecord);
  }

  async remove(id: string, createdBy: string): Promise<void> {
    const existing = await this.findOwnedRecord(id, createdBy);
    this.assertDraft(existing.status, existing.archivedAt);
    await this.prisma
      .$transaction(
        async (transaction) => {
          const deleted = await transaction.contract.deleteMany({
            where: { id, createdBy, status: ContractStatus.DRAFT, archivedAt: null },
          });
          if (deleted.count !== 1) this.assertDraft(ContractStatus.PENDING_SIGNATURE);
          await transaction.auditLog.create({
            data: {
              entityType: 'CONTRACT',
              entityId: id,
              action: 'CONTRACT_DELETED',
              actorId: createdBy,
              actorType: 'USER',
              metadata: { contractId: id, code: existing.code },
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      )
      .catch((error: unknown) => this.rethrowContractStateConflict(error));
  }

  async createVersion(
    contractId: string,
    createdBy: string,
    file: Express.Multer.File,
    dto: CreateContractVersionDto,
  ): Promise<ContractVersionResponseDto> {
    const contract = await this.findOwnedRecord(contractId, createdBy);
    this.assertDraft(contract.status, contract.archivedAt);
    this.hashingService.assertSupportedDocument(file.buffer);
    const fileHash = this.hashingService.hashBuffer(file.buffer);
    const uploaded = await this.cloudinaryService.uploadContractVersion(file);

    try {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const version = await this.prisma.$transaction(
            async (transaction) => {
              const locked = await transaction.contract.updateMany({
                where: {
                  id: contractId,
                  createdBy,
                  status: ContractStatus.DRAFT,
                  archivedAt: null,
                },
                data: { updatedAt: new Date() },
              });
              if (locked.count !== 1) this.assertDraft(ContractStatus.PENDING_SIGNATURE);
              const aggregate = await transaction.contractVersion.aggregate({
                where: { contractId },
                _max: { versionNumber: true },
              });
              const created = await transaction.contractVersion.create({
                data: {
                  contractId,
                  createdBy,
                  versionNumber: (aggregate._max.versionNumber ?? 0) + 1,
                  fileUrl: uploaded.secure_url,
                  fileHash,
                  filePublicId: uploaded.public_id,
                  ...(dto.changeNote ? { changeNote: dto.changeNote.trim() } : {}),
                },
                select: contractVersionSelect,
              });
              await transaction.auditLog.create({
                data: {
                  entityType: 'CONTRACT_VERSION',
                  entityId: created.id,
                  action: 'CONTRACT_VERSION_CREATED',
                  actorId: createdBy,
                  actorType: 'USER',
                  metadata: {
                    contractId,
                    versionNumber: created.versionNumber,
                    fileHash: created.fileHash,
                    changeNote: created.changeNote,
                  },
                },
              });
              return created;
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          );
          return ContractVersionResponseDto.fromRecord(version);
        } catch (error) {
          const retryable =
            error instanceof Prisma.PrismaClientKnownRequestError &&
            (error.code === 'P2034' || error.code === 'P2002');
          if (!retryable || attempt === 3) {
            if (retryable) {
              throw new ConflictException({
                message: 'A contract version was created concurrently. Please retry.',
                code: 'CONTRACT_VERSION_ALREADY_EXISTS',
              });
            }
            throw error;
          }
        }
      }
    } catch (error) {
      try {
        await this.cloudinaryService.deleteDocument(uploaded.public_id);
      } catch {
        // Keep the database error as the primary failure.
      }
      throw error;
    }

    throw new ConflictException({
      message: 'Unable to allocate a contract version number.',
      code: 'CONTRACT_VERSION_ALREADY_EXISTS',
    });
  }

  async listVersions(contractId: string, createdBy: string): Promise<ContractVersionResponseDto[]> {
    await this.findOwnedRecord(contractId, createdBy);
    const versions = await this.prisma.contractVersion.findMany({
      where: { contractId },
      select: contractVersionSelect,
      orderBy: { versionNumber: 'desc' },
    });
    return versions.map(ContractVersionResponseDto.fromRecord);
  }

  async getVersion(
    contractId: string,
    versionId: string,
    createdBy: string,
  ): Promise<ContractVersionResponseDto> {
    await this.findOwnedRecord(contractId, createdBy);
    const version = await this.prisma.contractVersion.findFirst({
      where: { id: versionId, contractId },
      select: contractVersionSelect,
    });
    if (!version) {
      throw new NotFoundException({
        message: 'Contract version was not found.',
        code: 'CONTRACT_VERSION_NOT_FOUND',
      });
    }
    return ContractVersionResponseDto.fromRecord(version);
  }

  async assertOwned(id: string, createdBy: string): Promise<void> {
    await this.findOwnedRecord(id, createdBy);
  }

  async assertOwnedDraft(id: string, createdBy: string): Promise<void> {
    const contract = await this.findOwnedRecord(id, createdBy);
    this.assertDraft(contract.status, contract.archivedAt);
  }

  async assertOwnedAppendicesEditable(id: string, createdBy: string): Promise<void> {
    const contract = await this.findOwnedRecord(id, createdBy);
    assertNotArchived(contract.archivedAt);
    if (!canManageAppendicesForContract(contract.status)) {
      throw new ConflictException({
        message:
          'Appendices cannot be created or changed while the contract is being signed, cancelled, or archived.',
        code: 'CONTRACT_APPENDICES_NOT_EDITABLE',
      });
    }
  }

  private async findOwnedRecord(id: string, createdBy: string): Promise<ContractRecord> {
    const contract = await this.prisma.contract.findFirst({
      where: { id, createdBy },
      select: contractSelect,
    });
    if (!contract) {
      throw new NotFoundException({
        message: 'Contract was not found.',
        code: 'CONTRACT_NOT_FOUND',
      });
    }
    return contract as ContractRecord;
  }

  private assertDraft(status: ContractStatus, archivedAt?: Date | null): void {
    assertNotArchived(archivedAt);
    if (status !== ContractStatus.DRAFT) {
      throw new ConflictException({
        message: 'Only draft contracts can be changed or deleted.',
        code: 'CONTRACT_NOT_EDITABLE',
      });
    }
  }

  private toDate(value: string | null | undefined): Date | null {
    return value ? new Date(`${value}T00:00:00.000Z`) : null;
  }

  private assertDateOrder(effectiveDate: Date | null, expiryDate: Date | null): void {
    if (effectiveDate && expiryDate && expiryDate < effectiveDate) {
      throw new BadRequestException({
        message: 'expiryDate must be on or after effectiveDate.',
        code: 'CONTRACT_DATE_RANGE_INVALID',
      });
    }
  }

  private rethrowContractCodeConflict(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        message: 'A contract with this code already exists.',
        code: 'CONTRACT_CODE_ALREADY_EXISTS',
      });
    }
    throw error;
  }

  private rethrowContractStateConflict(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
      throw new ConflictException({
        message: 'The contract changed while this operation was running. Please retry.',
        code: 'CONTRACT_STATE_CHANGED',
      });
    }
    throw error;
  }
}
