import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AnchorStatus } from '../../generated/prisma/enums.js';
import { AnchorBatchResponseDto } from './anchor-batch-response.dto.js';

export enum AnchorOperationsView {
  ALL = 'ALL',
  ATTENTION = 'ATTENTION',
}
export enum AnchorDeploymentScope {
  CURRENT = 'CURRENT',
  ALL = 'ALL',
}

export class ListAnchorOperationsDto {
  @ApiPropertyOptional({ default: 1 }) @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional({ default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @ApiPropertyOptional({ enum: AnchorStatus })
  @IsOptional()
  @IsEnum(AnchorStatus)
  status?: AnchorStatus;
  @ApiPropertyOptional({ enum: AnchorOperationsView }) @IsEnum(AnchorOperationsView) view =
    AnchorOperationsView.ALL;
  @ApiPropertyOptional({ enum: AnchorDeploymentScope }) @IsEnum(AnchorDeploymentScope) deployment =
    AnchorDeploymentScope.CURRENT;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) search?: string;
}

export class AnchorOperationDto {
  @ApiProperty({ type: AnchorBatchResponseDto }) batch!: AnchorBatchResponseDto;
  @ApiProperty({ nullable: true }) documentLabel!: string | null;
  @ApiProperty() needsAttention!: boolean;
  @ApiProperty() canCheck!: boolean;
  @ApiProperty() canRebroadcast!: boolean;
}

export class AnchorOperationsResponseDto {
  @ApiProperty({ type: [AnchorOperationDto] }) data!: AnchorOperationDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() totalPages!: number;
  @ApiProperty({ format: 'date-time' }) serverTime!: Date;
  @ApiProperty() workerEnabled!: boolean;
  @ApiProperty() blockchainConfigured!: boolean;
  @ApiProperty() maxRebroadcastAttempts!: number;
  @ApiProperty() identityAvailable!: boolean;
  @ApiProperty({ nullable: true }) currentChainInstanceId!: string | null;
}
