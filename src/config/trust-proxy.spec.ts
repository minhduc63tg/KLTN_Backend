import express from 'express';
import type { AddressInfo } from 'node:net';
import { parseTrustProxy, type TrustProxySetting } from './trust-proxy.js';

describe('parseTrustProxy', () => {
  it('keeps proxies untrusted by default', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
  });

  it('accepts a hop count and proxy address lists', () => {
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy(' 3 ')).toBe(3);
    expect(parseTrustProxy('loopback')).toEqual(['loopback']);
    expect(parseTrustProxy('Loopback, 10.0.0.0/8, ::1, fd00::/8')).toEqual([
      'loopback',
      '10.0.0.0/8',
      '::1',
      'fd00::/8',
    ]);
  });

  it('refuses settings that would trust client-supplied headers or are malformed', () => {
    expect(() => parseTrustProxy('true')).toThrow('client-supplied');
    expect(() => parseTrustProxy('11')).toThrow('between 0 and 10');
    expect(() => parseTrustProxy('10.0.0.0/33')).toThrow('TRUST_PROXY');
    expect(() => parseTrustProxy('proxy.example.com')).toThrow('TRUST_PROXY');
    expect(() => parseTrustProxy('10.0.0.1/8/1')).toThrow('TRUST_PROXY');
    expect(() => parseTrustProxy(',')).toThrow('TRUST_PROXY');
  });
});

describe('trust proxy setting in Express', () => {
  async function seenIp(setting: TrustProxySetting, forwardedFor?: string): Promise<string> {
    const app = express();
    if (setting !== false) app.set('trust proxy', setting);
    app.get('/', (req, res) => {
      res.json({ ip: req.ip });
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
      });
      return ((await response.json()) as { ip: string }).ip;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('takes the client address appended by one trusted proxy, not a spoofed one', async () => {
    // A proxy on the same host appends the real client address to whatever the client sent.
    expect(await seenIp(1, '198.51.100.9, 203.0.113.7')).toBe('203.0.113.7');
    expect(await seenIp(['loopback'], '198.51.100.9, 203.0.113.7')).toBe('203.0.113.7');
  });

  it('ignores X-Forwarded-For when no proxy is trusted', async () => {
    expect(await seenIp(false, '203.0.113.7')).toMatch(/127\.0\.0\.1$/);
  });
});
