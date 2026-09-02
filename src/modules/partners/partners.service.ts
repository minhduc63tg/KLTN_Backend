import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { CreatePartnerDto } from './dto/create-partner.dto.js';
import type { ListPartnersQueryDto } from './dto/list-partners-query.dto.js';
import { PaginatedPartnersResponseDto, PartnerResponseDto } from './dto/partner-response.dto.js';
import type { UpdatePartnerDto } from './dto/update-partner.dto.js';

const partnerSelect = {
  id: true,
  ownerId: true,
  name: true,
  email: true,
  phone: true,
  address: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class PartnersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(ownerId: string, dto: CreatePartnerDto): Promise<PartnerResponseDto> {
    try {
      const partner = await this.prisma.partner.create({
        data: {
          ownerId,
          name: dto.name.trim(),
          ...(dto.email ? { email: dto.email.trim().toLowerCase() } : {}),
          ...(dto.phone ? { phone: dto.phone.trim() } : {}),
          ...(dto.address ? { address: dto.address.trim() } : {}),
        },
        select: partnerSelect,
      });
      return PartnerResponseDto.fromRecord(partner);
    } catch (error) {
      this.rethrowUniqueEmail(error);
    }
  }

  async list(ownerId: string, query: ListPartnersQueryDto): Promise<PaginatedPartnersResponseDto> {
    const search = query.search?.trim();
    const where = {
      ownerId,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' as const } },
              { email: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [partners, total] = await this.prisma.$transaction([
      this.prisma.partner.findMany({
        where,
        select: partnerSelect,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.partner.count({ where }),
    ]);

    return {
      data: partners.map(PartnerResponseDto.fromRecord),
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    };
  }

  async getOwned(id: string, ownerId: string): Promise<PartnerResponseDto> {
    const partner = await this.prisma.partner.findFirst({
      where: { id, ownerId },
      select: partnerSelect,
    });
    if (!partner) {
      throw new NotFoundException({
        message: 'Partner was not found.',
        code: 'PARTNER_NOT_FOUND',
      });
    }
    return PartnerResponseDto.fromRecord(partner);
  }

  async update(id: string, ownerId: string, dto: UpdatePartnerDto): Promise<PartnerResponseDto> {
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException({
        message: 'At least one partner field must be provided.',
        code: 'NO_PARTNER_CHANGES',
      });
    }
    await this.getOwned(id, ownerId);

    try {
      const partner = await this.prisma.partner.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.email !== undefined
            ? { email: dto.email ? dto.email.trim().toLowerCase() : null }
            : {}),
          ...(dto.phone !== undefined ? { phone: dto.phone ? dto.phone.trim() : null } : {}),
          ...(dto.address !== undefined
            ? { address: dto.address ? dto.address.trim() : null }
            : {}),
        },
        select: partnerSelect,
      });
      return PartnerResponseDto.fromRecord(partner);
    } catch (error) {
      this.rethrowUniqueEmail(error);
    }
  }

  async remove(id: string, ownerId: string): Promise<void> {
    await this.getOwned(id, ownerId);
    await this.prisma.partner.delete({ where: { id } });
  }

  async assertOwned(id: string, ownerId: string): Promise<void> {
    const partner = await this.prisma.partner.findFirst({
      where: { id, ownerId },
      select: { id: true },
    });
    if (!partner) {
      throw new NotFoundException({
        message: 'Partner was not found.',
        code: 'PARTNER_NOT_FOUND',
      });
    }
  }

  private rethrowUniqueEmail(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        message: 'This partner email is already used by your account.',
        code: 'PARTNER_EMAIL_ALREADY_EXISTS',
      });
    }
    throw error;
  }
}
