import { jest } from '@jest/globals';
import { DocumentLifecycleService } from './document-lifecycle.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';

describe('DocumentLifecycleService', () => {
  const contractFind = jest.fn();
  const appendixFind = jest.fn();
  const contractUpdate = jest.fn();
  const appendixUpdate = jest.fn();
  const contractChange = jest.fn();
  const appendixChange = jest.fn();
  const signerChange = jest.fn();
  const audit = jest.fn();
  const childCount = jest.fn();
  const tx = {
    contract: {
      findFirst: contractFind,
      findUnique: contractFind,
      update: contractUpdate,
      updateMany: contractChange,
    },
    appendix: {
      findFirst: appendixFind,
      findUnique: appendixFind,
      update: appendixUpdate,
      updateMany: appendixChange,
      count: childCount,
    },
    contractSigner: { updateMany: signerChange },
    auditLog: { create: audit },
  };
  const transaction = jest.fn(async (work: (value: unknown) => Promise<void>) => work(tx));
  const contractScan = jest.fn();
  const appendixScan = jest.fn();
  const service = new DocumentLifecycleService({
    $transaction: transaction,
    contract: { findMany: contractScan },
    appendix: { findMany: appendixScan },
  } as unknown as PrismaService);
  beforeEach(() => {
    jest.clearAllMocks();
    contractFind.mockResolvedValue({ id: 'c', status: 'ACTIVE', archivedAt: null });
    appendixFind.mockResolvedValue({ contractId: 'c', status: 'SIGNED', archivedAt: null });
    contractChange.mockResolvedValue({ count: 1 });
    appendixChange.mockResolvedValue({ count: 1 });
    childCount.mockResolvedValue(0);
    contractScan.mockResolvedValue([]);
    appendixScan.mockResolvedValue([]);
  });
  it('scopes cancel authorization to the owner inside the transaction', async () => {
    contractFind.mockResolvedValue(null);
    await expect(service.cancel('contract', 'c', 'other', 'Changed plans')).rejects.toMatchObject({
      response: { code: 'DOCUMENT_NOT_FOUND' },
    });
    expect(contractChange).not.toHaveBeenCalled();
    expect(contractFind).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c', createdBy: 'other' } }),
    );
  });
  it('cancels only incomplete signing and never overwrites signed participants', async () => {
    await service.cancel('contract', 'c', 'owner', 'Changed plans');
    expect(contractChange).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ['PENDING_SIGNATURE', 'PARTIALLY_SIGNED'] },
        }),
        data: expect.objectContaining({ status: 'CANCELLED', closureReason: 'Changed plans' }),
      }),
    );
    expect(signerChange).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          contractId: 'c',
          appendixId: null,
          status: { in: ['PENDING', 'OTP_VERIFIED', 'EXPIRED'] },
        },
        data: expect.objectContaining({
          status: 'CANCELLED',
          invitationTokenHash: null,
          otpHash: null,
        }),
      }),
    );
    expect(audit).toHaveBeenCalled();
  });
  it('rejects cancellation if the final signer won the race', async () => {
    contractChange.mockResolvedValue({ count: 0 });
    await expect(service.cancel('contract', 'c', 'owner', 'Changed plans')).rejects.toMatchObject({
      response: { code: 'SIGNING_STATE_CHANGED' },
    });
    expect(signerChange).not.toHaveBeenCalled();
  });
  it('cancels only the requested appendix, not its parent or siblings', async () => {
    await service.cancel('appendix', 'a', 'owner', 'Changed plans');
    expect(contractChange).not.toHaveBeenCalled();
    expect(signerChange).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ contractId: 'c', appendixId: 'a' }),
      }),
    );
  });
  it('archives without replacing ACTIVE or deleting evidence', async () => {
    await service.archive('contract', 'c', 'owner');
    expect(contractUpdate).toHaveBeenCalledWith({
      where: { id: 'c' },
      data: { archivedAt: expect.any(Date) },
    });
    expect(signerChange).not.toHaveBeenCalled();
  });
  it('blocks archiving while the contract is awaiting signatures', async () => {
    contractFind.mockResolvedValue({ status: 'PARTIALLY_SIGNED', archivedAt: null });
    await expect(service.archive('contract', 'c', 'owner')).rejects.toMatchObject({
      response: { code: 'DOCUMENT_SIGNING_IN_PROGRESS' },
    });
  });
  it('blocks archiving while an appendix is awaiting signatures', async () => {
    childCount.mockResolvedValue(1);
    await expect(service.archive('contract', 'c', 'owner')).rejects.toMatchObject({
      response: { code: 'APPENDIX_SIGNING_IN_PROGRESS' },
    });
    expect(contractUpdate).not.toHaveBeenCalled();
  });
  it('restores only the archive flag, never reopening a rejected request', async () => {
    contractFind.mockResolvedValue({ status: 'REJECTED', archivedAt: new Date() });
    await service.archive('contract', 'c', 'owner', true);
    expect(contractUpdate).toHaveBeenCalledWith({ where: { id: 'c' }, data: { archivedAt: null } });
    expect(signerChange).not.toHaveBeenCalled();
  });
  it('is idempotent when already archived', async () => {
    contractFind.mockResolvedValue({ status: 'ACTIVE', archivedAt: new Date() });
    await service.archive('contract', 'c', 'owner');
    expect(contractUpdate).not.toHaveBeenCalled();
  });
  it('maps serializable conflicts to a recoverable business error', async () => {
    transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Conflict', { code: 'P2034', clientVersion: '7' }),
    );
    await expect(service.archive('contract', 'c', 'owner')).rejects.toMatchObject({
      response: { code: 'SIGNING_STATE_CHANGED' },
    });
  });
  it('catches up effective dates after restarts and audits changes', async () => {
    contractScan.mockResolvedValue([{ id: 'c' }]);
    contractFind.mockResolvedValue({ status: 'SIGNED', effectiveDate: null, expiryDate: null });
    await service.refreshDue();
    expect(contractChange).toHaveBeenCalledWith({
      where: { id: 'c', status: 'SIGNED' },
      data: { status: 'ACTIVE' },
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'DOCUMENT_ACTIVATED', actorType: 'SYSTEM' }),
      }),
    );
  });
  it('expires an unfinished request and closes its outstanding invitations', async () => {
    contractScan.mockResolvedValue([{ id: 'c' }]);
    contractFind.mockResolvedValue({
      status: 'PENDING_SIGNATURE',
      effectiveDate: null,
      expiryDate: new Date('2020-01-01'),
    });
    await service.refreshDue();
    expect(signerChange).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'EXPIRED', invitationTokenHash: null }),
      }),
    );
  });
  it('does not let one conflicting record block other lifecycle transitions', async () => {
    contractScan.mockResolvedValue([{ id: 'conflicting' }, { id: 'ready' }]);
    transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Conflict', { code: 'P2034', clientVersion: '7' }),
    );
    contractFind.mockResolvedValue({ status: 'SIGNED', effectiveDate: null, expiryDate: null });
    await service.refreshDue();
    expect(contractChange).toHaveBeenCalledWith({
      where: { id: 'ready', status: 'SIGNED' },
      data: { status: 'ACTIVE' },
    });
  });
  it('does not activate an appendix before its parent is active', async () => {
    appendixScan.mockResolvedValue([{ id: 'a' }]);
    appendixFind.mockResolvedValue({
      contractId: 'c',
      status: 'SIGNED',
      effectiveDate: null,
      contract: { status: 'SIGNED', effectiveDate: new Date('2099-01-01'), expiryDate: null },
    });
    await service.refreshDue();
    expect(appendixChange).not.toHaveBeenCalled();
  });
  it('expires a completed appendix with its parent without changing signatures', async () => {
    appendixScan.mockResolvedValue([{ id: 'a' }]);
    appendixFind.mockResolvedValue({
      contractId: 'c',
      status: 'ACTIVE',
      effectiveDate: null,
      contract: { status: 'EXPIRED', effectiveDate: null, expiryDate: new Date('2020-01-01') },
    });
    await service.refreshDue();
    expect(appendixChange).toHaveBeenCalledWith({
      where: { id: 'a', status: 'ACTIVE' },
      data: { status: 'EXPIRED' },
    });
    expect(signerChange).not.toHaveBeenCalled();
  });
});
