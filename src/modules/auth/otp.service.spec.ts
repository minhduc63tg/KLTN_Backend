import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { jest } from '@jest/globals';
import { OtpService } from './otp.service.js';

describe('OtpService delivery errors', () => {
  it('renders the final-PDF pickup URL and keeps its notification idempotency key', async () => {
    const send = jest.fn<(...args: any[]) => Promise<void>>().mockResolvedValue(undefined);
    const receiptMail = new OtpService({
      get: (key: string, fallback?: unknown) =>
        key === 'WEB_APP_URL' ? 'https://contracts.example' : fallback,
    } as ConfigService);
    Object.assign(receiptMail, {
      resend: {},
      fromAddress: 'no-reply@example.invalid',
      sendEmail: send,
    });
    const path = '/guest-documents#delivery=c5ba98bd-0ab4-4658-af11-83dad186251b';
    await receiptMail.sendNotification(
      'guest@example.com',
      'Final PDF ready',
      'Read after OTP',
      path,
      'notification/test-ready',
    );
    expect(send).toHaveBeenCalledWith(
      'guest@example.com',
      'Final PDF ready',
      expect.stringContaining(`href="https://contracts.example${path}"`),
      'notification/test-ready',
    );
    expect(send.mock.calls[0][2]).toContain('Nhận PDF ký cuối');
    await receiptMail.sendGuestDocumentOtp('guest@example.com', '123456', new Date());
    expect(send).toHaveBeenLastCalledWith(
      'guest@example.com',
      expect.stringContaining('nhận PDF ký cuối'),
      expect.stringContaining('không phải yêu cầu ký thêm'),
    );
  });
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
