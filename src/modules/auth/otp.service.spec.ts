import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { jest } from '@jest/globals';
import { OtpService } from './otp.service.js';

describe('OtpService delivery errors', () => {
  const config = {
    get: jest.fn(() => undefined),
    getOrThrow: jest.fn(() => 'access-secret'),
  } as unknown as ConfigService;
  const service = new OtpService(config);

  it.each([
    [
      'password reset',
      () => service.sendPasswordResetLink('user@example.com', 'test-token', new Date()),
    ],
    [
      'notification',
      () =>
        service.sendNotification('user@example.com', 'Title', 'Body', '/app/signing', 'test-key'),
    ],
    [
      'registration OTP',
      () => service.sendRegistrationOtp('user@example.com', 'User', '123456', new Date()),
    ],
    ['guest OTP', () => service.sendGuestOtp('guest@example.com', 'Guest', '123456', new Date())],
  ])('returns a stable code when %s delivery is not configured', async (_label, send) => {
    const error = await send().catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      message: 'Resend email delivery is not configured.',
      code: 'OTP_DELIVERY_NOT_CONFIGURED',
    });
  });
});
