import { jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import { HashingService } from '../hashing/hashing.service.js';
import { AiChatService } from './ai-chat.service.js';

describe('AiChatService', () => {
  const ownerId = '5ad6f617-afb7-407f-b2d2-bb83a20bf98d';
  const signerUserId = '0f4f1d4a-3f41-4a0b-b1b8-0d0f4b1d2c11';
  const strangerId = '9c1a2e5b-7a6f-4d1c-8b0e-3c1d2e4f5a6b';
  const contractId = 'd28a0c2d-9c32-4f42-a9e9-f783dd1bfe95';
  const versionId = '8d7c18fc-d60e-4488-bccb-eb5399e3fe1b';
  const otherVersionId = '2b6a3c1d-5e4f-4a7b-9c8d-1e2f3a4b5c6d';
  const appendixId = '7e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b';
  const fileBuffer = Buffer.from('%PDF-1.7 contract');
  const hashing = new HashingService();
  const fileHash = hashing.hashBuffer(fileBuffer);

  const baseContract = {
    id: contractId,
    code: 'CTR-1',
    title: 'Hợp đồng dịch vụ',
    status: 'PENDING_SIGNATURE',
    effectiveDate: null,
    expiryDate: null,
    archivedAt: null as Date | null,
    createdBy: ownerId,
    signingVersionId: versionId,
    partner: { name: 'Công ty A' },
    signers: [
      {
        userId: signerUserId,
        appendixId: null as string | null,
        fullName: 'Người ký',
        signerRole: 'Bên B',
        status: 'PENDING',
      },
    ],
  };
  const version = {
    id: versionId,
    versionNumber: 1,
    fileHash,
    filePublicId: 'KLTN/contracts/source',
    extractedData: null,
  };

  const contractFindUnique = jest.fn<(...args: any[]) => Promise<any>>();
  const versionFindFirst = jest.fn<(...args: any[]) => Promise<any>>();
  const appendixFindFirst = jest.fn<(...args: any[]) => Promise<any>>();
  const conversationFindUnique = jest.fn<(...args: any[]) => Promise<any>>();
  const conversationUpsert = jest.fn<(...args: any[]) => Promise<any>>();
  const conversationDelete = jest.fn<(...args: any[]) => Promise<any>>();
  const messageFindMany = jest.fn<(...args: any[]) => Promise<any>>();
  const messageCount = jest.fn<(...args: any[]) => Promise<any>>();
  const messageCreate = jest.fn<(...args: any[]) => Promise<any>>();
  const messageDeleteMany = jest.fn<(...args: any[]) => Promise<any>>();
  const auditCreate = jest.fn<(...args: any[]) => Promise<any>>();
  const downloadDocument = jest.fn<(...args: any[]) => Promise<Buffer>>();
  const generateAnswer = jest.fn<(...args: any[]) => Promise<any>>();
  const isConfigured = jest.fn<() => boolean>();
  const allow = jest.fn<(...args: any[]) => Promise<boolean>>();

  const prisma = {
    contract: { findUnique: contractFindUnique },
    contractVersion: { findFirst: versionFindFirst },
    appendix: { findFirst: appendixFindFirst },
    aiConversation: {
      findUnique: conversationFindUnique,
      upsert: conversationUpsert,
      delete: conversationDelete,
    },
    aiMessage: {
      findMany: messageFindMany,
      count: messageCount,
      create: messageCreate,
      deleteMany: messageDeleteMany,
    },
    auditLog: { create: auditCreate },
    $transaction: jest.fn(async (callback: (transaction: unknown) => Promise<unknown>) =>
      callback(prisma),
    ),
  };
  const config = {
    get: jest.fn((key: string) => ({ AI_CHAT_RATE_LIMIT_COUNT: 2 })[key]),
  } as unknown as ConfigService;
  const service = new AiChatService(
    prisma as never,
    config,
    { downloadDocument } as never,
    hashing,
    { generateAnswer, isConfigured } as never,
    { allow } as never,
  );
  const ref = { contractId, documentType: 'CONTRACT_VERSION' as const, documentId: versionId };

  const answer = {
    answer: 'Thời hạn là 12 tháng.',
    found: true,
    citations: [{ page: 2, excerpt: 'Thời hạn 12 tháng.' }],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    contractFindUnique.mockResolvedValue({ ...baseContract });
    versionFindFirst.mockResolvedValue({ ...version });
    conversationFindUnique.mockResolvedValue(null);
    conversationUpsert.mockResolvedValue({ id: 'conversation-1' });
    messageFindMany.mockResolvedValue([]);
    messageCount.mockResolvedValue(0);
    messageCreate.mockImplementation(async ({ data }: any) => ({
      id: `message-${data.role}`,
      found: null,
      citations: null,
      ...data,
    }));
    downloadDocument.mockResolvedValue(fileBuffer);
    isConfigured.mockReturnValue(true);
    allow.mockResolvedValue(true);
    generateAnswer.mockResolvedValue({ output: answer, model: 'gemini-test' });
  });

  it('lets the owner ask, stores both messages and audits without copying content', async () => {
    const result = await service.ask(ownerId, ref, 'Thời hạn hợp đồng là bao lâu?');

    expect(generateAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        question: 'Thời hạn hợp đồng là bao lâu?',
        history: [],
        context: expect.objectContaining({
          documentType: 'CONTRACT_VERSION',
          signers: [{ fullName: 'Người ký', role: 'Bên B', status: 'PENDING' }],
        }),
      }),
    );
    expect(result.assistantMessage).toMatchObject({
      role: 'ASSISTANT',
      content: answer.answer,
      found: true,
      citations: answer.citations,
    });
    expect(result.userMessage.role).toBe('USER');
    expect(Date.parse(result.assistantMessage.createdAt)).toBeGreaterThan(
      Date.parse(result.userMessage.createdAt),
    );
    const metadata = auditCreate.mock.calls[0]?.[0].data.metadata;
    expect(auditCreate.mock.calls[0]?.[0].data).toMatchObject({
      entityType: 'AI_CONVERSATION',
      action: 'AI_CHAT_MESSAGE_ASKED',
    });
    expect(JSON.stringify(metadata)).not.toContain('Thời hạn');
    expect(metadata).not.toHaveProperty('contractId');
  });

  it('lets a registered signer ask only about the frozen signing version', async () => {
    await expect(service.ask(signerUserId, ref, 'Tóm tắt giúp tôi')).resolves.toBeDefined();

    versionFindFirst.mockResolvedValue({ ...version, id: otherVersionId });
    await expect(
      service.ask(signerUserId, { ...ref, documentId: otherVersionId }, 'Tóm tắt'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AI_CHAT_DOCUMENT_NOT_FOUND' }),
    });
  });

  it('hides documents from strangers, unknown contracts and draft appendices for signers', async () => {
    await expect(service.getThread(strangerId, ref)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AI_CHAT_DOCUMENT_NOT_FOUND' }),
    });

    contractFindUnique.mockResolvedValue(null);
    await expect(service.getThread(ownerId, ref)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AI_CHAT_DOCUMENT_NOT_FOUND' }),
    });

    contractFindUnique.mockResolvedValue({
      ...baseContract,
      signers: [{ ...baseContract.signers[0], appendixId }],
    });
    appendixFindFirst.mockResolvedValue({
      id: appendixId,
      code: 'PL-1',
      title: 'Phụ lục',
      status: 'DRAFT',
      effectiveDate: null,
      archivedAt: null,
      fileHash,
      filePublicId: 'KLTN/appendix',
    });
    await expect(
      service.getThread(signerUserId, {
        contractId,
        documentType: 'APPENDIX',
        documentId: appendixId,
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AI_CHAT_DOCUMENT_NOT_FOUND' }),
    });
  });

  it('is read-only for archived contracts', async () => {
    contractFindUnique.mockResolvedValue({ ...baseContract, archivedAt: new Date() });

    await expect(service.getThread(ownerId, ref)).resolves.toMatchObject({
      canAsk: false,
      readOnlyReason: 'ARCHIVED',
    });
    await expect(service.ask(ownerId, ref, 'Hỏi')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_ARCHIVED' }),
    });
    expect(generateAnswer).not.toHaveBeenCalled();
  });

  it('rate limits before downloading the file or calling Gemini', async () => {
    allow.mockResolvedValueOnce(false);

    await expect(service.ask(ownerId, ref, 'Hỏi')).rejects.toMatchObject({
      status: 429,
      response: expect.objectContaining({ code: 'AI_CHAT_RATE_LIMITED' }),
    });
    expect(downloadDocument).not.toHaveBeenCalled();
    expect(generateAnswer).not.toHaveBeenCalled();
  });

  it('refuses a stored file that no longer matches its persisted hash', async () => {
    downloadDocument.mockResolvedValue(Buffer.from('%PDF-corrupted'));

    await expect(service.ask(ownerId, ref, 'Hỏi')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AI_SOURCE_FILE_HASH_MISMATCH' }),
    });
    expect(generateAnswer).not.toHaveBeenCalled();
  });

  it('rejects malformed provider output without persisting anything', async () => {
    generateAnswer.mockResolvedValue({ output: { answer: '', found: true }, model: 'm' });

    await expect(service.ask(ownerId, ref, 'Hỏi')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AI_PROVIDER_RESPONSE_INVALID' }),
    });
    expect(messageCreate).not.toHaveBeenCalled();
  });

  it('sanitizes citations and sends recent history in chronological order', async () => {
    conversationFindUnique.mockResolvedValue({ id: 'conversation-1', documentHash: fileHash });
    messageFindMany.mockResolvedValue([
      { role: 'ASSISTANT', content: 'Câu trả lời trước' },
      { role: 'USER', content: 'Câu hỏi trước' },
    ]);
    generateAnswer.mockResolvedValue({
      output: {
        answer: ' Có. ',
        found: true,
        citations: [
          { page: 0, excerpt: 'Trang không hợp lệ' },
          { page: 3.5, excerpt: 'Trang lẻ' },
          { page: 4, excerpt: '   ' },
          { page: 5, excerpt: 'x'.repeat(900) },
          ...Array.from({ length: 10 }, (_, i) => ({ page: 1, excerpt: `Đoạn ${i}` })),
        ],
      },
      model: 'm',
    });

    const result = await service.ask(ownerId, ref, 'Câu hỏi tiếp theo');

    expect(generateAnswer.mock.calls[0]?.[0].history).toEqual([
      { role: 'USER', content: 'Câu hỏi trước' },
      { role: 'ASSISTANT', content: 'Câu trả lời trước' },
    ]);
    expect(result.assistantMessage.content).toBe('Có.');
    const citations = result.assistantMessage.citations;
    expect(citations).toHaveLength(5);
    expect(citations[0]).toEqual({ page: null, excerpt: 'Trang không hợp lệ' });
    expect(citations[1]).toEqual({ page: null, excerpt: 'Trang lẻ' });
    expect(citations[2]?.excerpt).toHaveLength(400);
  });

  it('starts a fresh thread when the stored document hash changed', async () => {
    conversationFindUnique.mockResolvedValue({ id: 'conversation-1', documentHash: '0xold' });

    await expect(service.getThread(ownerId, ref)).resolves.toMatchObject({
      conversationId: null,
      messages: [],
    });

    await service.ask(ownerId, ref, 'Hỏi lại');
    expect(messageDeleteMany).toHaveBeenCalledWith({ where: { conversationId: 'conversation-1' } });
    expect(generateAnswer.mock.calls[0]?.[0].history).toEqual([]);
  });

  it('stops conversations that reached the message limit', async () => {
    conversationFindUnique.mockResolvedValue({ id: 'conversation-1', documentHash: fileHash });
    messageCount.mockResolvedValue(200);

    await expect(service.ask(ownerId, ref, 'Hỏi')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AI_CHAT_CONVERSATION_FULL' }),
    });
    expect(generateAnswer).not.toHaveBeenCalled();
  });

  it('clears only the caller thread and audits the deletion', async () => {
    conversationFindUnique.mockResolvedValue({ id: 'conversation-1' });

    await service.clearThread(ownerId, ref);

    expect(conversationDelete).toHaveBeenCalledWith({ where: { id: 'conversation-1' } });
    expect(auditCreate.mock.calls[0]?.[0].data.action).toBe('AI_CHAT_THREAD_CLEARED');
  });
});
