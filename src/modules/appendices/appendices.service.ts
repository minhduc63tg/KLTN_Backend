import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AppendixStatus } from '../../generated/prisma/enums.js';
import { ContractsService } from '../contracts/contracts.service.js';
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
  fileUrl: true,
  fileHash: true,
  effectiveDate: true,
  createdBy: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class AppendicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contractsService: ContractsService,
  ) {}

  async create(
    contractId: string,
    createdBy: string,
    dto: CreateAppendixDto,
  ): Promise<AppendixResponseDto> {
    await this.contractsService.assertOwnedDraft(contractId, createdBy);
    try {
      const appendix = await this.prisma.appendix.create({
        data: {
          contractId,
          createdBy,
          code: dto.code.trim().toUpperCase(),
          title: dto.title.trim(),
          fileUrl: dto.fileUrl.trim(),
          fileHash: dto.fileHash.trim().toLowerCase(),
          ...(dto.effectiveDate
            ? { effectiveDate: new Date(`${dto.effectiveDate}T00:00:00.000Z`) }
            : {}),
        },
        select: appendixSelect,
      });
      return AppendixResponseDto.fromRecord(appendix);
    } catch (error) {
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
    const [appendices, total] = await this.prisma.$transaction([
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
  ): Promise<AppendixResponseDto> {
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException({
        message: 'At least one appendix field must be provided.',
        code: 'NO_APPENDIX_CHANGES',
      });
    }
    const existing = await this.findOwnedRecord(id, createdBy);
    if (existing.status !== AppendixStatus.DRAFT) {
      throw new ConflictException({
        message: 'Only draft appendices can be changed.',
        code: 'APPENDIX_NOT_EDITABLE',
      });
    }
    await this.contractsService.assertOwnedDraft(existing.contractId, createdBy);

    try {
      const appendix = await this.prisma.appendix.update({
        where: { id },
        data: {
          ...(dto.code !== undefined ? { code: dto.code.trim().toUpperCase() } : {}),
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          ...(dto.fileUrl !== undefined ? { fileUrl: dto.fileUrl.trim() } : {}),
          ...(dto.fileHash !== undefined ? { fileHash: dto.fileHash.trim().toLowerCase() } : {}),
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
      return AppendixResponseDto.fromRecord(appendix);
    } catch (error) {
      this.rethrowAppendixCodeConflict(error);
    }
  }

  async remove(id: string, createdBy: string): Promise<void> {
    const existing = await this.findOwnedRecord(id, createdBy);
    if (existing.status !== AppendixStatus.DRAFT) {
      throw new ConflictException({
        message: 'Only draft appendices can be deleted.',
        code: 'APPENDIX_NOT_EDITABLE',
      });
    }
    await this.contractsService.assertOwnedDraft(existing.contractId, createdBy);
    await this.prisma.appendix.delete({ where: { id } });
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

  private rethrowAppendixCodeConflict(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        message: 'An appendix with this code already exists in the contract.',
        code: 'APPENDIX_CODE_ALREADY_EXISTS',
      });
    }
    throw error;
  }
}
