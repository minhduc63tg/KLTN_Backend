import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.type.js';
import { UsersService } from '../users/users.service.js';
import {
  JWT_ACCESS_AUDIENCE,
  JWT_ISSUER,
  type AccessTokenPayload,
} from './types/jwt-payload.type.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly usersService: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
      issuer: JWT_ISSUER,
      audience: JWT_ACCESS_AUDIENCE,
      algorithms: ['HS256'],
    });
  }

  async validate(payload: AccessTokenPayload): Promise<AuthenticatedUser> {
    if (payload.tokenType !== 'access' || !payload.sub || !payload.sid) {
      throw new UnauthorizedException({
        message: 'The access token payload is invalid.',
        code: 'ACCESS_TOKEN_INVALID',
      });
    }

    const user = await this.usersService.findActiveSessionUser(payload.sub, payload.sid);
    if (!user) {
      throw new UnauthorizedException({
        message: 'The session has expired or was revoked.',
        code: 'SESSION_INVALID',
      });
    }

    return user;
  }
}
