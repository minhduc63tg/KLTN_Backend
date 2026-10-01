import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsDefined,
  IsIn,
  IsInt,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export const CONTRACT_EXTRACTION_SCHEMA_VERSION = 'CONTRACT_EXTRACTION_V2' as const;
export const CONTRACT_EXTRACTION_DISCLAIMER =
  'Thông tin do AI trích xuất chỉ dùng để hỗ trợ rà soát, không phải diễn giải pháp lý có giá trị quyết định. Hãy đối chiếu với tài liệu gốc.';

const nullableStringSchema = (description: string, maxLength: number) => ({
  type: ['string', 'null'],
  description: `${description} Maximum ${maxLength} characters.`,
});

export const CONTRACT_EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    documentTitle: nullableStringSchema('Title written in the document.', 500),
    contractNumber: nullableStringSchema('Contract number or document code.', 100),
    contractType: nullableStringSchema('Short contract category.', 200),
    summary: nullableStringSchema('Neutral factual summary without legal advice.', 2_000),
    parties: {
      type: 'array',
      description: 'Contract parties; no more than 20 entries.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', description: 'Party name; 1 to 500 characters.' },
          role: nullableStringSchema('Role stated for this party.', 200),
          taxCode: nullableStringSchema('Tax or business registration identifier.', 100),
          address: nullableStringSchema('Address stated in the document.', 1_000),
          representative: nullableStringSchema('Named representative and title.', 500),
        },
        required: ['name', 'role', 'taxCode', 'address', 'representative'],
      },
    },
    effectiveDate: nullableStringSchema('Effective date in YYYY-MM-DD format.', 10),
    expiryDate: nullableStringSchema('Expiry date in YYYY-MM-DD format.', 10),
    signedDate: nullableStringSchema('Signing date in YYYY-MM-DD format.', 10),
    currency: nullableStringSchema('Currency code or label exactly supported by the document.', 20),
    totalValue: {
      type: ['string', 'null'],
      description:
        'Total contract value as written, without the currency name or symbol; maximum 100 characters.',
    },
    paymentTerms: {
      type: 'array',
      description: 'Payment terms; no more than 50 entries.',
      items: { type: 'string', description: 'Payment term; 1 to 1000 characters.' },
    },
    keyTerms: {
      type: 'array',
      description: 'Key terms; no more than 50 entries.',
      items: { type: 'string', description: 'Key term; 1 to 1000 characters.' },
    },
    obligations: {
      type: 'array',
      description: 'Obligations; no more than 100 entries.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          party: nullableStringSchema('Party responsible for the obligation.', 500),
          description: { type: 'string', description: 'Obligation; 1 to 1500 characters.' },
          dueDate: nullableStringSchema('Due date in YYYY-MM-DD format.', 10),
        },
        required: ['party', 'description', 'dueDate'],
      },
    },
    terminationTerms: {
      type: 'array',
      description: 'Termination terms; no more than 30 entries.',
      items: { type: 'string', description: 'Termination term; 1 to 1000 characters.' },
    },
    governingLaw: nullableStringSchema('Governing law or jurisdiction explicitly stated.', 500),
    warnings: {
      type: 'array',
      description:
        'Ambiguities, unreadable sections, or information requiring human review; no more than 30 entries.',
      items: { type: 'string', description: 'Warning; 1 to 500 characters.' },
    },
    sourceReferences: {
      type: 'array',
      description:
        'Short source references that let a reviewer verify extracted fields; no more than 50 entries.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          field: {
            type: 'string',
            description:
              'Name of the extracted field supported by this reference; 1 to 100 characters.',
          },
          page: {
            type: ['integer', 'null'],
            description: 'One-based PDF page number when it can be determined exactly.',
          },
          excerpt: {
            type: 'string',
            description: 'Short verbatim excerpt from the source; 1 to 300 characters.',
          },
          confidence: {
            type: 'string',
            enum: ['LOW', 'MEDIUM', 'HIGH'],
            description: 'Confidence that the excerpt supports the named field.',
          },
        },
        required: ['field', 'page', 'excerpt', 'confidence'],
      },
    },
  },
  required: [
    'documentTitle',
    'contractNumber',
    'contractType',
    'summary',
    'parties',
    'effectiveDate',
    'expiryDate',
    'signedDate',
    'currency',
    'totalValue',
    'paymentTerms',
    'keyTerms',
    'obligations',
    'terminationTerms',
    'governingLaw',
    'warnings',
    'sourceReferences',
  ],
} as const;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class ExtractedContractPartyDto {
  @ApiProperty()
  @IsDefined()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  name!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(200)
  role!: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(100)
  taxCode!: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(1_000)
  address!: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(500)
  representative!: string | null;
}

export class ExtractedContractObligationDto {
  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(500)
  party!: string | null;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @MinLength(1)
  @MaxLength(1_500)
  description!: string;

  @ApiPropertyOptional({ nullable: true, format: 'date' })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @Matches(DATE_PATTERN)
  dueDate!: string | null;
}

export class ExtractedContractSourceReferenceDto {
  @ApiProperty()
  @IsDefined()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  field!: string;

  @ApiPropertyOptional({ nullable: true, minimum: 1 })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsInt()
  @Min(1)
  page!: number | null;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  excerpt!: string;

  @ApiProperty({ enum: ['LOW', 'MEDIUM', 'HIGH'] })
  @IsDefined()
  @IsIn(['LOW', 'MEDIUM', 'HIGH'])
  confidence!: 'LOW' | 'MEDIUM' | 'HIGH';
}

export class ContractExtractionDataDto {
  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(500)
  documentTitle!: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(100)
  contractNumber!: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(200)
  contractType!: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(2_000)
  summary!: string | null;

  @ApiProperty({ type: [ExtractedContractPartyDto] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ExtractedContractPartyDto)
  parties!: ExtractedContractPartyDto[];

  @ApiPropertyOptional({ nullable: true, format: 'date' })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @Matches(DATE_PATTERN)
  effectiveDate!: string | null;

  @ApiPropertyOptional({ nullable: true, format: 'date' })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @Matches(DATE_PATTERN)
  expiryDate!: string | null;

  @ApiPropertyOptional({ nullable: true, format: 'date' })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @Matches(DATE_PATTERN)
  signedDate!: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(20)
  currency!: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(100)
  totalValue!: string | null;

  @ApiProperty({ type: [String] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(1_000, { each: true })
  paymentTerms!: string[];

  @ApiProperty({ type: [String] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(1_000, { each: true })
  keyTerms!: string[];

  @ApiProperty({ type: [ExtractedContractObligationDto] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ExtractedContractObligationDto)
  obligations!: ExtractedContractObligationDto[];

  @ApiProperty({ type: [String] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(1_000, { each: true })
  terminationTerms!: string[];

  @ApiPropertyOptional({ nullable: true })
  @IsDefined()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(500)
  governingLaw!: string | null;

  @ApiProperty({ type: [String] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(500, { each: true })
  warnings!: string[];

  @ApiProperty({ type: [ExtractedContractSourceReferenceDto] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ExtractedContractSourceReferenceDto)
  sourceReferences!: ExtractedContractSourceReferenceDto[];
}

export interface StoredContractExtraction {
  schemaVersion: typeof CONTRACT_EXTRACTION_SCHEMA_VERSION;
  sourceVersionId: string;
  sourceFileHash: string;
  provider: 'gemini';
  model: string;
  extractedAt: string;
  data: ContractExtractionDataDto;
}

export class ContractExtractionResponseDto implements StoredContractExtraction {
  @ApiProperty({ format: 'uuid' })
  contractId!: string;

  @ApiProperty({ enum: [CONTRACT_EXTRACTION_SCHEMA_VERSION] })
  schemaVersion!: typeof CONTRACT_EXTRACTION_SCHEMA_VERSION;

  @ApiProperty({ format: 'uuid' })
  sourceVersionId!: string;

  @ApiProperty({ example: `0x${'a'.repeat(64)}` })
  sourceFileHash!: string;

  @ApiProperty({ enum: ['gemini'] })
  provider!: 'gemini';

  @ApiProperty({ example: 'gemini-2.5-flash' })
  model!: string;

  @ApiProperty({ format: 'date-time' })
  extractedAt!: string;

  @ApiProperty({ description: 'True when no new provider request was made.' })
  cached!: boolean;

  @ApiProperty({ type: ContractExtractionDataDto })
  data!: ContractExtractionDataDto;

  @ApiProperty({ example: CONTRACT_EXTRACTION_DISCLAIMER })
  disclaimer!: string;

  static fromStored(
    contractId: string,
    stored: StoredContractExtraction,
    cached: boolean,
  ): ContractExtractionResponseDto {
    return Object.assign(new ContractExtractionResponseDto(), {
      contractId,
      ...stored,
      cached,
      disclaimer: CONTRACT_EXTRACTION_DISCLAIMER,
    });
  }
}
