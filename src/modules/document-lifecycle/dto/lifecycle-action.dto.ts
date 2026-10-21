import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class SigningDecisionDto {
  @ApiProperty({
    minLength: 5,
    maxLength: 1000,
    description: 'Reason shared with document participants',
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  reason!: string;
}
export class GuestDeclineDto extends SigningDecisionDto {
  @ApiProperty()
  @IsString()
  @MaxLength(4096)
  guestSigningToken!: string;
}
export class ArchiveFilterDto {
  @ApiPropertyOptional({ enum: ['working', 'archived', 'all'], default: 'working' })
  @IsOptional()
  @IsIn(['working', 'archived', 'all'])
  archive?: 'working' | 'archived' | 'all';
}
