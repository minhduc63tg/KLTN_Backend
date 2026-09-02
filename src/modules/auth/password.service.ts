import { Injectable } from '@nestjs/common';
import { hash, verify, argon2id } from 'argon2';

export const PASSWORD_HASH_OPTIONS = {
  type: argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class PasswordService {
  private readonly dummyHashPromise = this.hash('dummy-password-used-only-for-timing-equalization');

  hash(password: string): Promise<string> {
    return hash(password, PASSWORD_HASH_OPTIONS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  async verifyWithFallback(passwordHash: string | null, password: string): Promise<boolean> {
    const hashToVerify = passwordHash ?? (await this.dummyHashPromise);
    const matches = await this.verify(hashToVerify, password);
    return passwordHash !== null && matches;
  }
}
