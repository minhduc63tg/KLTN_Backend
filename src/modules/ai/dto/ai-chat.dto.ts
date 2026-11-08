import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export const AI_CHAT_DOCUMENT_TYPES = ['CONTRACT_VERSION', 'APPENDIX'] as const;
export type AiChatDocumentTypeValue = (typeof AI_CHAT_DOCUMENT_TYPES)[number];

export const AI_CHAT_QUESTION_MAX_LENGTH = 2_000;

export const AI_CHAT_DISCLAIMER =
  'Câu trả lời do AI tạo ra chỉ nhằm giúp bạn đọc hiểu tài liệu, có thể sai hoặc thiếu và không phải tư vấn pháp lý. Hãy đối chiếu với nội dung gốc và tham khảo luật sư khi cần.';

export class AiChatThreadQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  contractId!: string;

  @ApiProperty({ enum: AI_CHAT_DOCUMENT_TYPES })
  @IsIn(AI_CHAT_DOCUMENT_TYPES)
  documentType!: AiChatDocumentTypeValue;

  @ApiProperty({ format: 'uuid', description: 'Contract version ID or appendix ID.' })
  @IsUUID()
  documentId!: string;
}

export class AskAiChatDto extends AiChatThreadQueryDto {
  @ApiProperty({ minLength: 1, maxLength: AI_CHAT_QUESTION_MAX_LENGTH })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(AI_CHAT_QUESTION_MAX_LENGTH)
  content!: string;
}

export interface AiChatCitationDto {
  page: number | null;
  excerpt: string;
}

export interface AiChatMessageDto {
  id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  found: boolean | null;
  citations: AiChatCitationDto[];
  createdAt: string;
}

export interface AiChatThreadResponseDto {
  conversationId: string | null;
  canAsk: boolean;
  readOnlyReason: 'ARCHIVED' | null;
  messages: AiChatMessageDto[];
  disclaimer: string;
}

export interface AiChatAnswerResponseDto {
  conversationId: string;
  userMessage: AiChatMessageDto;
  assistantMessage: AiChatMessageDto;
  disclaimer: string;
}
