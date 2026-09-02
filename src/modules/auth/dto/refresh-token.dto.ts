import { ApiProperty } from '@nestjs/swagger';
import { IsJWT } from 'class-validator';

export class RefreshTokenDto {
  @ApiProperty({ description: 'The latest refresh token issued for the session' })
  @IsJWT()
  refreshToken!: string;
}
