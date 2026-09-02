import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../types/authenticated-user.type.js';
import { RolesGuard } from './roles.guard.js';

function createContext(user?: AuthenticatedUser): ExecutionContext {
  return {
    getHandler: () => function handler() {},
    getClass: () => class TestController {},
    switchToHttp: () => ({
      getRequest: () => ({ user }),
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  const reflector = new Reflector();
  const guard = new RolesGuard(reflector);
  const user: AuthenticatedUser = {
    id: '6bc8a697-5f36-4e73-a852-30c4829327d4',
    email: 'user@example.com',
    fullName: 'Test User',
    role: UserRole.USER,
    sessionId: '764339e6-cecc-45bf-9595-c17212963b07',
  };

  afterEach(() => jest.restoreAllMocks());

  it('allows routes without role metadata', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    expect(guard.canActivate(createContext(user))).toBe(true);
  });

  it('allows a matching role', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([UserRole.USER]);
    expect(guard.canActivate(createContext(user))).toBe(true);
  });

  it('rejects an account without the required role', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([UserRole.ADMIN]);
    expect(() => guard.canActivate(createContext(user))).toThrow(ForbiddenException);
  });
});
