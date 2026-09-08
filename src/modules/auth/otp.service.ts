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

    async sendRegistrationOtp(email: string, fullName: string, otp: string): Promise<void> {
        if (!this.resend || !this.fromAddress) {
            throw new ServiceUnavailableException('Resend email delivery is not configured.');
        }

        const { error } = await this.resend.emails.send({
            from: this.fromAddress,
            to: email,
            subject: 'Xác minh việc đăng ký tài khoản của bạn',
            html: `<p>Xin chào ${this.escapeHtml(fullName)},</p><p>Mã xác minh của bạn là:</p><p><strong>${otp}</strong></p><p>Mã này sẽ hết hạn sớm. Không chia sẻ mã này với bất kỳ ai.</p>`,
        });

        if (error) {
            throw new Error(error.message);
        }

        this.logger.log(`Registration OTP email sent to ${email}`);
    }

    private escapeHtml(value: string): string {
        return value.replace(
            /[&<>'"]/g,
            (character) =>
                ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[
                character
                ] ?? character,
        );
    }
}