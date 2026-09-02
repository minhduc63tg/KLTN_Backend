import { NotFoundException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { PrismaService } from '../../database/prisma.service.js';
import { PartnersService } from './partners.service.js';

describe('PartnersService', () => {
  const partnerCreate = jest.fn();
  const partnerFindFirst = jest.fn();
  const prisma = {
    partner: {
      create: partnerCreate,
      findFirst: partnerFindFirst,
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
});
