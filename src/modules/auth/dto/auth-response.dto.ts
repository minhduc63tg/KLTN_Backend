import { ApiProperty } from '@nestjs/swagger';
import { UserResponseDto } from '../../users/dto/user-response.dto.js';

export class AuthResponseDto {
  @ApiProperty()
  accessToken!: string;

  @ApiProperty()
  refreshToken!: string;

  @ApiProperty({ example: 'Bearer' })
  tokenType!: 'Bearer';

  @ApiProperty({ format: 'date-time' })
  accessTokenExpiresAt!: Date;

  @ApiProperty({ format: 'date-time' })
  refreshTokenExpiresAt!: Date;

  @ApiProperty({ type: UserResponseDto })
  user!: UserResponseDto;
}
