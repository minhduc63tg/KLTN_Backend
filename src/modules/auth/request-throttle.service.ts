import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class RequestThrottleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async cooldown(scope: string, identity: string, seconds: number): Promise<boolean> {
    const digest = createHmac('sha256', this.config.getOrThrow<string>('JWT_ACCESS_SECRET'))
      .update(identity)
      .digest('hex');
    const key = `cooldown:${scope}:${digest}`;
    const now = new Date();
    await this.prisma.requestThrottle.createMany({
      data: [{ key, count: 0, expiresAt: new Date(0) }],
      skipDuplicates: true,
    });
    const claimed = await this.prisma.requestThrottle.updateMany({
      where: { key, expiresAt: { lte: now } },
      data: { count: 1, expiresAt: new Date(now.getTime() + seconds * 1000) },
    });
    return claimed.count === 1;
  }

  async allow(
    scope: string,
    identity: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    const window = Math.floor(Date.now() / (windowSeconds * 1000));
    const digest = createHmac('sha256', this.config.getOrThrow<string>('JWT_ACCESS_SECRET'))
      .update(identity)
      .digest('hex');
    const bucket = await this.prisma.requestThrottle.upsert({
      where: { key: `${scope}:${digest}:${window}` },
      create: {
        key: `${scope}:${digest}:${window}`,
        count: 1,
        expiresAt: new Date((window + 1) * windowSeconds * 1000),
      },
      update: { count: { increment: 1 } },
      select: { count: true },
    });
    return bucket.count <= limit;
  }

  async require(
    scope: string,
    identity: string,
    limit: number,
    windowSeconds: number,
  ): Promise<void> {
    if (await this.allow(scope, identity, limit, windowSeconds)) return;
    throw new HttpException(
      {
        message: 'Too many recovery requests. Please try again later.',
        code: 'PASSWORD_RESET_RATE_LIMITED',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
