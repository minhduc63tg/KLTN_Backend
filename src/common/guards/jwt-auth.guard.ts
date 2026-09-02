import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser>(error: unknown, user: TUser | false | null): TUser {
    if (error || !user) {
      throw new UnauthorizedException({
        message: 'Authentication is required or the session has expired.',
        code: 'AUTHENTICATION_REQUIRED',
      });
    }

    return user;
  }
}
