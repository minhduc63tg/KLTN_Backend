import { NotFoundException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { PartnersService } from './partners.service.js';

describe('PartnersService', () => {
  const partnerCreate = jest.fn();
  const partnerCount = jest.fn();
  const partnerFindFirst = jest.fn();
  const partnerFindMany = jest.fn();
  const prisma = {
    partner: {
      count: partnerCount,
      create: partnerCreate,
      findFirst: partnerFindFirst,
      findMany: partnerFindMany,
    },
  } as unknown as PrismaService;
  const service = new PartnersService(prisma);

  beforeEach(() => jest.clearAllMocks());

  it('normalizes partner fields and assigns the authenticated owner', async () => {
    const record = {
      id: '9a10a05f-0547-4cbb-b0bc-fda7d6ef3703',
      ownerId: '4cfd0dda-8f8a-4e6d-a1d1-a21b10a6501e',
      name: 'Acme Company',
      email: 'contact@acme.test',
      phone: null,
      address: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    partnerCreate.mockResolvedValue(record);

    await service.create(record.ownerId, {
      name: '  Acme Company  ',
      email: 'CONTACT@ACME.TEST',
    });

    expect(partnerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ownerId: record.ownerId,
          name: 'Acme Company',
          email: 'contact@acme.test',
        }),
      }),
    );
  });

  it('does not reveal a partner owned by another account', async () => {
    partnerFindFirst.mockResolvedValue(null);

    await expect(
      service.getOwned(
        '9a10a05f-0547-4cbb-b0bc-fda7d6ef3703',
        '4cfd0dda-8f8a-4e6d-a1d1-a21b10a6501e',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(partnerFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: '9a10a05f-0547-4cbb-b0bc-fda7d6ef3703',
          ownerId: '4cfd0dda-8f8a-4e6d-a1d1-a21b10a6501e',
        },
      }),
    );
  });

  it('loads the page and count without opening a database transaction', async () => {
    const ownerId = '4cfd0dda-8f8a-4e6d-a1d1-a21b10a6501e';
    const record = {
      id: '9a10a05f-0547-4cbb-b0bc-fda7d6ef3703',
      ownerId,
      name: 'Acme Company',
      email: 'contact@acme.test',
      phone: null,
      address: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    partnerFindMany.mockResolvedValue([record]);
    partnerCount.mockResolvedValue(1);

    const result = await service.list(ownerId, { page: 1, limit: 20 });

    expect(partnerFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId }, skip: 0, take: 20 }),
    );
    expect(partnerCount).toHaveBeenCalledWith({ where: { ownerId } });
    expect(result).toMatchObject({ data: [record], total: 1, totalPages: 1 });
  });
});
