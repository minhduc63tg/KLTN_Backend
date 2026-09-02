import { PasswordService } from './password.service.js';

describe('PasswordService', () => {
  const service = new PasswordService();

  it('hashes and verifies a password with Argon2id', async () => {
    const passwordHash = await service.hash('a-strong-password-123');

    expect(passwordHash).toContain('$argon2id$');
    await expect(service.verify(passwordHash, 'a-strong-password-123')).resolves.toBe(true);
    await expect(service.verify(passwordHash, 'wrong-password')).resolves.toBe(false);
  });

  it('performs fallback verification without authenticating an unknown account', async () => {
    await expect(service.verifyWithFallback(null, 'any-password')).resolves.toBe(false);
  });
});
