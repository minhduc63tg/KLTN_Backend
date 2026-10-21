import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { assertNotArchived } from '../document-lifecycle/lifecycle-policy.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AppendixStatus } from '../../generated/prisma/enums.js';
import { APPENDIX_MANAGEABLE_CONTRACT_STATUSES } from '../contracts/contract-appendix-policy.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import {
  AppendixResponseDto,
  PaginatedAppendicesResponseDto,
} from './dto/appendix-response.dto.js';
import type { CreateAppendixDto } from './dto/create-appendix.dto.js';
import type { ListAppendicesQueryDto } from './dto/list-appendices-query.dto.js';
import type { UpdateAppendixDto } from './dto/update-appendix.dto.js';

const appendixSelect = {
  id: true,
  contractId: true,
  code: true,
  title: true,
  status: true,
  archivedAt: true,
  closedAt: true,
  closureReason: true,
  contract: { select: { expiryDate: true, archivedAt: true } },
  fileUrl: true,
  fileHash: true,
  filePublicId: true,
  effectiveDate: true,
  finalizationStatus: true,
  finalizationAttempts: true,
  finalizationError: true,
  createdBy: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class AppendicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contractsService: ContractsService,
    private readonly hashingService: HashingService,
    private readonly cloudinaryService: CloudinaryService,
  ) {}

  async create(
    contractId: string,
    createdBy: string,
    file: Express.Multer.File,
    dto: CreateAppendixDto,
  ): Promise<AppendixResponseDto> {
    await this.contractsService.assertOwnedAppendicesEditable(contractId, createdBy);
    this.hashingService.assertSupportedDocument(file.buffer);
    const fileHash = this.hashingService.hashBuffer(file.buffer);
    const uploaded = await this.cloudinaryService.uploadAppendix(file);

    try {
      const appendix = await this.prisma.$transaction(
        async (transaction) => {
          const parent = await transaction.contract.updateMany({
            where: {
              id: contractId,
              createdBy,
              archivedAt: null,
              status: { in: [...APPENDIX_MANAGEABLE_CONTRACT_STATUSES] },
            },
            data: { updatedAt: new Date() },
          });
          if (parent.count !== 1)
            throw new ConflictException({
              message: 'The parent contract changed or was archived.',
              code: 'CONTRACT_APPENDICES_NOT_EDITABLE',
            });
          const created = await transaction.appendix.create({
            data: {
              contractId,
              createdBy,
              code: dto.code.trim().toUpperCase(),
              title: dto.title.trim(),
              fileUrl: uploaded.secure_url,
              fileHash,
              filePublicId: uploaded.public_id,
              ...(dto.effectiveDate
                ? { effectiveDate: new Date(`${dto.effectiveDate}T00:00:00.000Z`) }
                : {}),
            },
            select: appendixSelect,
          });
          await transaction.auditLog.create({
            data: {
              entityType: 'APPENDIX',
              entityId: created.id,
              action: 'APPENDIX_CREATED',
              actorId: createdBy,
              actorType: 'USER',
              metadata: {
                contractId,
                code: created.code,
                fileHash: created.fileHash,
              },
            },
          });
          return created;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      return AppendixResponseDto.fromRecord(appendix);
    } catch (error) {
      await this.deleteUploadedDocument(uploaded.public_id);
      this.rethrowAppendixCodeConflict(error);
    }
  }

  async list(
    contractId: string,
    createdBy: string,
    query: ListAppendicesQueryDto,
  ): Promise<PaginatedAppendicesResponseDto> {
    await this.contractsService.assertOwned(contractId, createdBy);
    const search = query.search?.trim();
    const where = {
      contractId,
      ...(query.archive === 'all' || query.status === AppendixStatus.ARCHIVED
        ? {}
        : query.archive === 'archived'
          ? { AND: [{ OR: [{ archivedAt: { not: null } }, { status: AppendixStatus.ARCHIVED }] }] }
          : { archivedAt: null, status: { not: AppendixStatus.ARCHIVED } }),
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { code: { contains: search, mode: 'insensitive' as const } },
              { title: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [appendices, total] = await Promise.all([
      this.prisma.appendix.findMany({
        where,
        select: appendixSelect,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.appendix.count({ where }),
    ]);
    return {
      data: appendices.map(AppendixResponseDto.fromRecord),
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    };
  }

  async getOwned(id: string, createdBy: string): Promise<AppendixResponseDto> {
    const appendix = await this.findOwnedRecord(id, createdBy);
    return AppendixResponseDto.fromRecord(appendix);
  }

  async update(
    id: string,
    createdBy: string,
    dto: UpdateAppendixDto,
    file?: Express.Multer.File,
  ): Promise<AppendixResponseDto> {
    if (Object.keys(dto).length === 0 && !file) {
      throw new BadRequestException({
        message: 'At least one appendix field must be provided.',
        code: 'NO_APPENDIX_CHANGES',
      });
    }
    const existing = await this.findOwnedRecord(id, createdBy);
    assertNotArchived(existing.archivedAt);
    if (existing.status !== AppendixStatus.DRAFT) {
      throw new ConflictException({
        message: 'Only draft appendices can be changed.',
        code: 'APPENDIX_NOT_EDITABLE',
      });
    }
    await this.contractsService.assertOwnedAppendicesEditable(existing.contractId, createdBy);

    let uploaded: Awaited<ReturnType<CloudinaryService['uploadAppendix']>> | null = null;
    if (file) {
      this.hashingService.assertSupportedDocument(file.buffer);
      uploaded = await this.cloudinaryService.uploadAppendix(file);
    }

    try {
      const changedFields = [...Object.keys(dto), ...(file ? ['file'] : [])];
      const appendix = await this.prisma.$transaction(
        async (transaction) => {
          await this.lockDraftAppendixForMutation(transaction, id, existing.contractId, createdBy);
          const updated = await transaction.appendix.update({
            where: { id },
            data: {
              ...(dto.code !== undefined ? { code: dto.code.trim().toUpperCase() } : {}),
              ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
              ...(uploaded && file
                ? {
                    fileUrl: uploaded.secure_url,
                    fileHash: this.hashingService.hashBuffer(file.buffer),
                    filePublicId: uploaded.public_id,
                  }
                : {}),
              ...(dto.effectiveDate !== undefined
                ? {
                    effectiveDate: dto.effectiveDate
                      ? new Date(`${dto.effectiveDate}T00:00:00.000Z`)
                      : null,
                  }
                : {}),
            },
            select: appendixSelect,
          });
          await transaction.auditLog.create({
            data: {
              entityType: 'APPENDIX',
              entityId: id,
              action: 'APPENDIX_UPDATED',
              actorId: createdBy,
              actorType: 'USER',
              metadata: { contractId: existing.contractId, changedFields },
            },
          });
          return updated;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      if (uploaded && existing.filePublicId) {
        await this.deleteUploadedDocument(existing.filePublicId);
      }
      return AppendixResponseDto.fromRecord(appendix);
    } catch (error) {
      if (uploaded) await this.deleteUploadedDocument(uploaded.public_id);
      this.rethrowAppendixCodeConflict(error);
    }
  }

  async remove(id: string, createdBy: string): Promise<void> {
    const existing = await this.findOwnedRecord(id, createdBy);
    assertNotArchived(existing.archivedAt);
    if (existing.status !== AppendixStatus.DRAFT) {
      throw new ConflictException({
        message: 'Only draft appendices can be deleted.',
        code: 'APPENDIX_NOT_EDITABLE',
      });
    }
    await this.contractsService.assertOwnedAppendicesEditable(existing.contractId, createdBy);
    try {
      await this.prisma.$transaction(
        async (transaction) => {
          await this.lockDraftAppendixForMutation(transaction, id, existing.contractId, createdBy);
          await transaction.appendix.delete({ where: { id } });
          await transaction.auditLog.create({
            data: {
              entityType: 'APPENDIX',
              entityId: id,
              action: 'APPENDIX_DELETED',
              actorId: createdBy,
              actorType: 'USER',
              metadata: {
                contractId: existing.contractId,
                code: existing.code,
              },
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      this.rethrowAppendixCodeConflict(error);
    }
    if (existing.filePublicId) await this.deleteUploadedDocument(existing.filePublicId);
  }

  private async findOwnedRecord(id: string, createdBy: string) {
    const appendix = await this.prisma.appendix.findFirst({
      where: { id, contract: { createdBy } },
      select: appendixSelect,
    });
    if (!appendix) {
      throw new NotFoundException({
        message: 'Appendix was not found.',
        code: 'APPENDIX_NOT_FOUND',
      });
    }
    return appendix;
  }

  private async lockDraftAppendixForMutation(
    transaction: Prisma.TransactionClient,
    id: string,
    contractId: string,
    createdBy: string,
  ): Promise<void> {
    const parentLocked = await transaction.contract.updateMany({
      where: {
        id: contractId,
        createdBy,
        status: { in: [...APPENDIX_MANAGEABLE_CONTRACT_STATUSES] },
        archivedAt: null,
      },
      data: { updatedAt: new Date() },
    });
    if (parentLocked.count !== 1) {
      throw new ConflictException({
        message:
          'Appendices cannot be created or changed while the contract is being signed, cancelled, or archived.',
        code: 'CONTRACT_APPENDICES_NOT_EDITABLE',
      });
    }

    const appendixLocked = await transaction.appendix.updateMany({
      where: {
        id,
        contractId,
        status: AppendixStatus.DRAFT,
        archivedAt: null,
      },
      data: { updatedAt: new Date() },
    });
    if (appendixLocked.count !== 1) {
      throw new ConflictException({
        message: 'Only draft appendices can be changed.',
        code: 'APPENDIX_NOT_EDITABLE',
      });
    }
  }

  private rethrowAppendixCodeConflict(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
      throw new ConflictException({
        message: 'The appendix changed while the request was being processed.',
        code: 'APPENDIX_NOT_EDITABLE',
      });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        message: 'An appendix with this code already exists in the contract.',
        code: 'APPENDIX_CODE_ALREADY_EXISTS',
      });
    }
    throw error;
  }

  private async deleteUploadedDocument(publicId: string): Promise<void> {
    try {
      await this.cloudinaryService.deleteDocument(publicId);
    } catch {
      // Storage cleanup is best-effort and must not hide the primary database result.
    }
  }
}
