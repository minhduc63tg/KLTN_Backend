import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt } from 'node:crypto';
import { Resend } from 'resend';

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  private readonly resend: Resend | null;
  private readonly fromAddress: string | null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = configService.get<string>('RESEND_API_KEY');
    const domain = configService.get<string>('RESEND_DOMAIN');

    this.resend = apiKey && domain ? new Resend(apiKey) : null;
    this.fromAddress = domain ? `no-reply@${domain}` : null;
  }

  generateOtp(): string {
    return randomInt(0, 1_000_000).toString().padStart(6, '0');
  }

  hashOtp(email: string, otp: string): string {
    const secret = this.configService.getOrThrow<string>('JWT_ACCESS_SECRET');
    return createHmac('sha256', secret).update(`${email}:${otp}`).digest('hex');
  }

  async sendRegistrationOtp(
    email: string,
    fullName: string,
    otp: string,
    expiresAt: Date,
  ): Promise<void> {
    if (!this.resend || !this.fromAddress) {
      throw this.deliveryNotConfigured();
    }

    const { error } = await this.resend.emails.send({
      from: this.fromAddress,
      to: email,
      subject: 'Xác minh việc đăng ký tài khoản của bạn',
      html: `<p>Xin chào ${this.escapeHtml(fullName)},</p><p>Mã xác minh của bạn là:</p><p><strong>${otp}</strong></p><p>Mã có hiệu lực đến <strong>${this.formatVietnameseDate(expiresAt)}</strong>.</p><p>Không chia sẻ mã này với bất kỳ ai.</p>`,
    });

    if (error) {
      throw new Error(error.message);
    }

    this.logger.log(`Registration OTP email sent to ${email}`);
  }

  async sendGuestInvitation(
    email: string,
    fullName: string,
    invitationToken: string,
    expiresAt: Date,
    document: { type: 'CONTRACT' | 'APPENDIX'; code: string; title: string },
  ): Promise<void> {
    const guestSigningUrl = new URL(
      '/guest-signing',
      this.configService.get<string>('WEB_APP_URL', 'http://localhost:5173'),
    );
    guestSigningUrl.hash = new URLSearchParams({ invitation: invitationToken }).toString();
    await this.sendEmail(
      email,
      `Lời mời ký ${document.type === 'CONTRACT' ? 'hợp đồng' : 'phụ lục'} ${document.code}`,
      `<p>Xin chào ${this.escapeHtml(fullName)},</p><p>Bạn được mời ký ${document.type === 'CONTRACT' ? 'hợp đồng' : 'phụ lục'} <strong>${this.escapeHtml(document.code)} - ${this.escapeHtml(document.title)}</strong>.</p><p><a href="${this.escapeHtml(guestSigningUrl.toString())}">Nhấn vào đây để mở trang ký</a>.</p><p>Nếu nút không hoạt động, hãy dùng mã lời mời sau:</p><p><strong>${this.escapeHtml(invitationToken)}</strong></p><p>Lời mời hết hạn lúc <strong>${this.formatVietnameseDate(expiresAt)}</strong>.</p>`,
    );
  }

  async sendGuestOtp(email: string, fullName: string, otp: string, expiresAt: Date): Promise<void> {
    await this.sendEmail(
      email,
      'Mã OTP xác thực ký hợp đồng',
      `<p>Xin chào ${this.escapeHtml(fullName)},</p><p>Mã OTP để tiếp tục ký là:</p><p><strong>${otp}</strong></p><p>Mã có hiệu lực đến <strong>${this.formatVietnameseDate(expiresAt)}</strong>.</p><p>Không chia sẻ mã này với bất kỳ ai.</p>`,
    );
  }

  async sendGuestDocumentOtp(email: string, otp: string, expiresAt: Date): Promise<void> {
    await this.sendEmail(
      email,
      'Mã OTP nhận PDF ký cuối — ContractHub',
      `<p>Mã OTP để nhận bản PDF ký cuối của bạn:</p><p><strong>${otp}</strong></p><p>Hết hạn lúc ${this.formatVietnameseDate(expiresAt)}. Đây không phải yêu cầu ký thêm hay OTP đăng nhập. Không chia sẻ mã này.</p>`,
    );
  }

  async sendPasswordResetLink(email: string, token: string, expiresAt: Date): Promise<void> {
    if (!this.resend || !this.fromAddress) throw this.deliveryNotConfigured();
    const url = new URL(
      '/reset-password',
      this.configService.get<string>('WEB_APP_URL', 'http://localhost:5173'),
    );
    url.hash = new URLSearchParams({ token }).toString();
    await this.sendEmail(
      email,
      'Đặt lại mật khẩu ContractHub',
      `<p>Bạn vừa yêu cầu đặt lại mật khẩu.</p><p><a href="${this.escapeHtml(url.toString())}">Đặt lại mật khẩu</a></p><p>Liên kết chỉ dùng một lần và hết hạn lúc ${this.formatVietnameseDate(expiresAt)}.</p><p>Nếu bạn không yêu cầu, hãy bỏ qua email này. Không chia sẻ liên kết với người khác.</p>`,
    );
  }

  async sendNotification(
    email: string,
    title: string,
    body: string,
    actionPath: string | null,
    idempotencyKey: string,
  ): Promise<void> {
    if (!this.resend || !this.fromAddress) throw this.deliveryNotConfigured();
    const url = actionPath
      ? new URL(
          actionPath,
          this.configService.get<string>('WEB_APP_URL', 'http://localhost:5173'),
        ).toString()
      : null;
    await this.sendEmail(
      email,
      title,
      `<p>${this.escapeHtml(body).replace(/\n/g, '<br>')}</p>${url ? `<p><a href="${this.escapeHtml(url)}">${actionPath?.startsWith('/guest-documents#') ? 'Nhận PDF ký cuối' : 'Mở trên ContractHub'}</a></p>` : ''}`,
      idempotencyKey,
    );
  }

  private async sendEmail(
    email: string,
    subject: string,
    html: string,
    idempotencyKey?: string,
  ): Promise<void> {
    if (!this.resend || !this.fromAddress) {
      throw this.deliveryNotConfigured();
    }
    const { error } = await this.resend.emails.send(
      {
        from: this.fromAddress,
        to: email,
        subject,
        html,
      },
      idempotencyKey ? { idempotencyKey } : undefined,
    );
    if (error) throw new Error(error.message);
    this.logger.log(`Email sent to ${email}`);
  }

  private deliveryNotConfigured(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      message: 'Resend email delivery is not configured.',
      code: 'OTP_DELIVERY_NOT_CONFIGURED',
    });
  }

  private formatVietnameseDate(value: Date): string {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      weekday: 'long',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(value);
  }

  private escapeHtml(value: string): string {
    return value.replace(
      /[&<>'"]/g,
      (character) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character] ??
        character,
    );
  }
}
