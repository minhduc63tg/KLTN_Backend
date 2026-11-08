import {
  BadGatewayException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { RequestThrottleService } from '../auth/request-throttle.service.js';
import { HashingService } from '../hashing/hashing.service.js';
import { CloudinaryService } from '../users/cloudinary.service.js';
import {
  AI_CHAT_DISCLAIMER,
  type AiChatAnswerResponseDto,
  type AiChatCitationDto,
  type AiChatDocumentTypeValue,
  type AiChatMessageDto,
  type AiChatThreadResponseDto,
} from './dto/ai-chat.dto.js';
import { GeminiProvider } from './gemini.provider.js';

const HISTORY_MESSAGE_LIMIT = 10;
const HISTORY_CONTENT_MAX_CHARS = 1_500;
const MAX_MESSAGES_PER_CONVERSATION = 200;
const THREAD_MESSAGE_LIMIT = 200;
const ANSWER_MAX_CHARS = 6_000;
const CITATION_EXCERPT_MAX_CHARS = 400;
const MAX_CITATIONS = 5;

export interface AiChatDocumentRef {
  contractId: string;
  documentType: AiChatDocumentTypeValue;
  documentId: string;
}

interface ResolvedDocument {
  role: 'OWNER' | 'SIGNER';
  archived: boolean;
  fileHash: string;
  filePublicId: string | null;
  displayName: string;
  context: Record<string, unknown>;
}

interface StoredMessage {
  id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  found: boolean | null;
  citations: Prisma.JsonValue | null;
  createdAt: Date;
}

const messageSelect = {
  id: true,
  role: true,
  content: true,
  found: true,
  citations: true,
  createdAt: true,
} as const;

const dateOnly = (value: Date | null): string | null =>
  value ? value.toISOString().slice(0, 10) : null;

@Injectable()
export class AiChatService {
  private readonly logger = new Logger(AiChatService.name);
  private readonly rateLimitCount: number;
  private readonly rateLimitWindowSeconds: number;
  private readonly dailyLimit: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly hashingService: HashingService,
    private readonly geminiProvider: GeminiProvider,
    private readonly throttle: RequestThrottleService,
  ) {
    this.rateLimitCount = this.config.get<number>('AI_CHAT_RATE_LIMIT_COUNT') ?? 20;
    this.rateLimitWindowSeconds =
      this.config.get<number>('AI_CHAT_RATE_LIMIT_WINDOW_SECONDS') ?? 600;
    this.dailyLimit = this.config.get<number>('AI_CHAT_DAILY_LIMIT') ?? 200;
  }

  async getThread(userId: string, ref: AiChatDocumentRef): Promise<AiChatThreadResponseDto> {
    const document = await this.resolveDocument(userId, ref);
    const conversation = await this.prisma.aiConversation.findUnique({
      where: {
        userId_documentType_documentId: {
          userId,
          documentType: ref.documentType,
          documentId: ref.documentId,
        },
      },
      select: { id: true, documentHash: true },
    });
    // A conversation bound to a different file hash describes a different document body.
    const current = conversation && conversation.documentHash === document.fileHash;
    const messages = current
      ? await this.prisma.aiMessage.findMany({
          where: { conversationId: conversation.id },
          select: messageSelect,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: THREAD_MESSAGE_LIMIT,
        })
      : [];
    return {
      conversationId: current ? conversation.id : null,
      canAsk: !document.archived,
      readOnlyReason: document.archived ? 'ARCHIVED' : null,
      messages: messages.reverse().map((message) => this.toMessageDto(message)),
      disclaimer: AI_CHAT_DISCLAIMER,
    };
  }

  async ask(
    userId: string,
    ref: AiChatDocumentRef,
    question: string,
  ): Promise<AiChatAnswerResponseDto> {
    const document = await this.resolveDocument(userId, ref);
    if (document.archived) {
      throw new ConflictException({
        message: 'Restore this document before asking the AI about it.',
        code: 'DOCUMENT_ARCHIVED',
      });
    }
    if (!this.geminiProvider.isConfigured()) {
      throw new ServiceUnavailableException({
        message: 'AI chat is not configured.',
        code: 'AI_NOT_CONFIGURED',
      });
    }
    await this.enforceRateLimit(userId);

    const existing = await this.prisma.aiConversation.findUnique({
      where: {
        userId_documentType_documentId: {
          userId,
          documentType: ref.documentType,
          documentId: ref.documentId,
        },
      },
      select: { id: true, documentHash: true },
    });
    const reset = Boolean(existing && existing.documentHash !== document.fileHash);
    let history: Array<{ role: 'USER' | 'ASSISTANT'; content: string }> = [];
    if (existing && !reset) {
      const total = await this.prisma.aiMessage.count({ where: { conversationId: existing.id } });
      if (total >= MAX_MESSAGES_PER_CONVERSATION) {
        throw new ConflictException({
          message: 'This conversation reached its message limit. Clear it to continue.',
          code: 'AI_CHAT_CONVERSATION_FULL',
        });
      }
      const recent = await this.prisma.aiMessage.findMany({
        where: { conversationId: existing.id },
        select: { role: true, content: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: HISTORY_MESSAGE_LIMIT,
      });
      history = recent.reverse().map((message) => ({
        role: message.role,
        content: message.content.slice(0, HISTORY_CONTENT_MAX_CHARS),
      }));
    }

    const { buffer, mimeType } = await this.loadDocument(document);
    const askedAt = new Date();
    const providerResult = await this.geminiProvider.generateAnswer({
      buffer,
      mimeType,
      displayName: document.displayName,
      question,
      history,
      context: document.context,
    });
    const answer = this.validateAnswer(providerResult.output);
    const answeredAt = new Date(Math.max(Date.now(), askedAt.getTime() + 1));

    const saved = await this.prisma.$transaction(async (transaction) => {
      const conversation = await transaction.aiConversation.upsert({
        where: {
          userId_documentType_documentId: {
            userId,
            documentType: ref.documentType,
            documentId: ref.documentId,
          },
        },
        create: {
          userId,
          contractId: ref.contractId,
          documentType: ref.documentType,
          documentId: ref.documentId,
          documentHash: document.fileHash,
        },
        update: { documentHash: document.fileHash },
        select: { id: true },
      });
      if (reset) {
        await transaction.aiMessage.deleteMany({ where: { conversationId: conversation.id } });
      }
      const userMessage = await transaction.aiMessage.create({
        data: {
          conversationId: conversation.id,
          role: 'USER',
          content: question,
          createdAt: askedAt,
        },
        select: messageSelect,
      });
      const assistantMessage = await transaction.aiMessage.create({
        data: {
          conversationId: conversation.id,
          role: 'ASSISTANT',
          content: answer.answer,
          found: answer.found,
          citations: answer.citations as unknown as Prisma.InputJsonArray,
          model: providerResult.model.slice(0, 100),
          createdAt: answeredAt,
        },
        select: messageSelect,
      });
      // Content is intentionally not copied into the audit trail; it can contain private terms.
      await transaction.auditLog.create({
        data: {
          entityType: 'AI_CONVERSATION',
          entityId: conversation.id,
          action: 'AI_CHAT_MESSAGE_ASKED',
          actorId: userId,
          actorType: 'USER',
          metadata: {
            documentType: ref.documentType,
            documentId: ref.documentId,
            accessRole: document.role,
            questionLength: question.length,
            answerFound: answer.found,
            model: providerResult.model,
          },
        },
      });
      return { conversationId: conversation.id, userMessage, assistantMessage };
    });

    return {
      conversationId: saved.conversationId,
      userMessage: this.toMessageDto(saved.userMessage),
      assistantMessage: this.toMessageDto(saved.assistantMessage),
      disclaimer: AI_CHAT_DISCLAIMER,
    };
  }

  async clearThread(userId: string, ref: AiChatDocumentRef): Promise<void> {
    await this.resolveDocument(userId, ref);
    const conversation = await this.prisma.aiConversation.findUnique({
      where: {
        userId_documentType_documentId: {
          userId,
          documentType: ref.documentType,
          documentId: ref.documentId,
        },
      },
      select: { id: true },
    });
    if (!conversation) return;
    await this.prisma.$transaction(async (transaction) => {
      await transaction.aiConversation.delete({ where: { id: conversation.id } });
      await transaction.auditLog.create({
        data: {
          entityType: 'AI_CONVERSATION',
          entityId: conversation.id,
          action: 'AI_CHAT_THREAD_CLEARED',
          actorId: userId,
          actorType: 'USER',
          metadata: { documentType: ref.documentType, documentId: ref.documentId },
        },
      });
    });
  }

  /**
   * Owners may ask about any version/appendix of their contract. Signers with an account may only
   * ask about the exact frozen document they were asked to sign. Everything else is a 404 so the
   * existence of other people's documents is never revealed.
   */
  private async resolveDocument(userId: string, ref: AiChatDocumentRef): Promise<ResolvedDocument> {
    const contract = await this.prisma.contract.findUnique({
      where: { id: ref.contractId },
      select: {
        id: true,
        code: true,
        title: true,
        status: true,
        effectiveDate: true,
        expiryDate: true,
        archivedAt: true,
        createdBy: true,
        signingVersionId: true,
        partner: { select: { name: true } },
        signers: {
          select: {
            userId: true,
            appendixId: true,
            fullName: true,
            signerRole: true,
            status: true,
          },
        },
      },
    });
    if (!contract) throw this.notFound();
    const isOwner = contract.createdBy === userId;
    const mySignerRows = contract.signers.filter((signer) => signer.userId === userId);
    if (!isOwner && mySignerRows.length === 0) throw this.notFound();

    const signerSummary = (appendixId: string | null) =>
      contract.signers
        .filter((signer) => signer.appendixId === appendixId)
        .map((signer) => ({
          fullName: signer.fullName,
          role: signer.signerRole,
          status: signer.status,
        }));
    const contractContext = {
      code: contract.code,
      title: contract.title,
      status: contract.status,
      effectiveDate: dateOnly(contract.effectiveDate),
      expiryDate: dateOnly(contract.expiryDate),
      partnerName: contract.partner?.name ?? null,
    };

    if (ref.documentType === 'CONTRACT_VERSION') {
      const version = await this.prisma.contractVersion.findFirst({
        where: { id: ref.documentId, contractId: ref.contractId },
        select: {
          id: true,
          versionNumber: true,
          fileHash: true,
          filePublicId: true,
          extractedData: true,
        },
      });
      if (!version) throw this.notFound();
      const signerMayAsk =
        mySignerRows.some((signer) => signer.appendixId === null) &&
        contract.signingVersionId === version.id;
      if (!isOwner && !signerMayAsk) throw this.notFound();
      return {
        role: isOwner ? 'OWNER' : 'SIGNER',
        archived: contract.archivedAt !== null,
        fileHash: version.fileHash,
        filePublicId: version.filePublicId,
        displayName: `contract-${contract.code}-v${version.versionNumber}`,
        context: {
          documentType: 'CONTRACT_VERSION',
          contract: contractContext,
          version: { versionNumber: version.versionNumber },
          signers: signerSummary(null),
          ...(version.extractedData ? { extractedReviewData: version.extractedData } : {}),
        },
      };
    }

    const appendix = await this.prisma.appendix.findFirst({
      where: { id: ref.documentId, contractId: ref.contractId },
      select: {
        id: true,
        code: true,
        title: true,
        status: true,
        effectiveDate: true,
        archivedAt: true,
        fileHash: true,
        filePublicId: true,
      },
    });
    if (!appendix) throw this.notFound();
    const signerMayAsk =
      mySignerRows.some((signer) => signer.appendixId === appendix.id) &&
      appendix.status !== 'DRAFT';
    if (!isOwner && !signerMayAsk) throw this.notFound();
    return {
      role: isOwner ? 'OWNER' : 'SIGNER',
      archived: contract.archivedAt !== null || appendix.archivedAt !== null,
      fileHash: appendix.fileHash,
      filePublicId: appendix.filePublicId,
      displayName: `appendix-${appendix.code}`,
      context: {
        documentType: 'APPENDIX',
        contract: contractContext,
        appendix: {
          code: appendix.code,
          title: appendix.title,
          status: appendix.status,
          effectiveDate: dateOnly(appendix.effectiveDate),
        },
        signers: signerSummary(appendix.id),
      },
    };
  }

  private async loadDocument(
    document: ResolvedDocument,
  ): Promise<{ buffer: Buffer; mimeType: 'application/pdf' | 'image/png' | 'image/jpeg' }> {
    if (!document.filePublicId) {
      throw new ConflictException({
        message: 'This document has no managed source file for AI chat.',
        code: 'AI_SOURCE_FILE_UNMANAGED',
      });
    }
    const buffer = await this.cloudinaryService.downloadDocument(document.filePublicId);
    const type = this.hashingService.detectDocumentType(buffer);
    if (!type) {
      throw new ConflictException({
        message: 'The stored document type is not supported.',
        code: 'AI_SOURCE_FILE_UNSUPPORTED',
      });
    }
    if (this.hashingService.hashBuffer(buffer).toLowerCase() !== document.fileHash.toLowerCase()) {
      throw new ConflictException({
        message: 'The stored document no longer matches its persisted hash.',
        code: 'AI_SOURCE_FILE_HASH_MISMATCH',
      });
    }
    const mimeType =
      type === 'PDF' ? 'application/pdf' : type === 'PNG' ? 'image/png' : 'image/jpeg';
    return { buffer, mimeType };
  }

  private async enforceRateLimit(userId: string): Promise<void> {
    const withinWindow = await this.throttle.allow(
      'ai-chat',
      userId,
      this.rateLimitCount,
      this.rateLimitWindowSeconds,
    );
    const withinDay = await this.throttle.allow('ai-chat-daily', userId, this.dailyLimit, 86_400);
    if (withinWindow && withinDay) return;
    throw new HttpException(
      {
        message: 'Too many AI questions. Please try again later.',
        code: 'AI_CHAT_RATE_LIMITED',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private validateAnswer(candidate: unknown): {
    answer: string;
    found: boolean;
    citations: AiChatCitationDto[];
  } {
    if (typeof candidate !== 'object' || candidate === null) throw this.invalidAnswer();
    const record = candidate as Record<string, unknown>;
    if (typeof record.answer !== 'string' || typeof record.found !== 'boolean') {
      throw this.invalidAnswer();
    }
    const answer = record.answer.trim().slice(0, ANSWER_MAX_CHARS);
    if (!answer) throw this.invalidAnswer();
    const citations: AiChatCitationDto[] = [];
    if (Array.isArray(record.citations)) {
      for (const item of record.citations) {
        if (citations.length >= MAX_CITATIONS) break;
        if (typeof item !== 'object' || item === null) continue;
        const { page, excerpt } = item as { page?: unknown; excerpt?: unknown };
        if (typeof excerpt !== 'string') continue;
        const text = excerpt.trim().slice(0, CITATION_EXCERPT_MAX_CHARS);
        if (!text) continue;
        citations.push({
          page:
            typeof page === 'number' && Number.isInteger(page) && page >= 1 && page <= 10_000
              ? page
              : null,
          excerpt: text,
        });
      }
    }
    return { answer, found: record.found, citations };
  }

  private invalidAnswer(): BadGatewayException {
    this.logger.warn('Gemini chat output failed validation.');
    return new BadGatewayException({
      message: 'The AI provider returned an invalid response.',
      code: 'AI_PROVIDER_RESPONSE_INVALID',
    });
  }

  private toMessageDto(message: StoredMessage): AiChatMessageDto {
    return {
      id: message.id,
      role: message.role,
      content: message.content,
      found: message.found,
      citations: this.readCitations(message.citations),
      createdAt: message.createdAt.toISOString(),
    };
  }

  private readCitations(value: Prisma.JsonValue | null): AiChatCitationDto[] {
    if (!Array.isArray(value)) return [];
    const citations: AiChatCitationDto[] = [];
    for (const item of value) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const { page, excerpt } = item as { page?: unknown; excerpt?: unknown };
      if (typeof excerpt !== 'string') continue;
      citations.push({ page: typeof page === 'number' ? page : null, excerpt });
    }
    return citations;
  }

  private notFound(): NotFoundException {
    return new NotFoundException({
      message: 'The document was not found or you do not have access to it.',
      code: 'AI_CHAT_DOCUMENT_NOT_FOUND',
    });
  }
}
