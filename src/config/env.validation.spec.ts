import { validateEnvironment } from './env.validation.js';

describe('validateEnvironment', () => {
  it('rejects invalid notification flags and unsafe web email-link origins', () => {
    const config = {
      DATABASE_URL: 'postgresql://user:password@localhost/contracts',
      JWT_ACCESS_SECRET: 'test-access-secret-at-least-32-chars',
      JWT_REFRESH_SECRET: 'test-refresh-secret-at-least-32-chars',
    };
    expect(() => validateEnvironment({ ...config, NOTIFICATIONS_ENABLED: 'maybe' })).toThrow(
      'NOTIFICATIONS_ENABLED',
    );
    expect(() => validateEnvironment({ ...config, WEB_APP_URL: 'javascript:alert(1)' })).toThrow(
      'WEB_APP_URL',
    );
    expect(() =>
      validateEnvironment({ ...config, WEB_APP_URL: 'https://example.com/reset?token=secret' }),
    ).toThrow('WEB_APP_URL');
    expect(() =>
      validateEnvironment({ ...config, NODE_ENV: 'production', WEB_APP_URL: 'http://example.com' }),
    ).toThrow('HTTPS');
    expect(() =>
      validateEnvironment({
        ...config,
        NODE_ENV: 'production',
        RESEND_API_KEY: 'test',
        RESEND_DOMAIN: 'example.com',
      }),
    ).toThrow('WEB_APP_URL');
  });
  const validAuthenticationConfig = {
    JWT_ACCESS_SECRET: 'access-secret-with-at-least-32-characters',
    JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
  };

  it('defaults automatic recovery cooldown to fifteen minutes and rejects rapid retry configuration', () => {
    const base = {
      DATABASE_URL: 'postgresql://user:password@localhost/contracts',
      ...validAuthenticationConfig,
    };
    expect(validateEnvironment(base).BLOCKCHAIN_REBROADCAST_COOLDOWN_MS).toBe(900_000);
    expect(() =>
      validateEnvironment({ ...base, BLOCKCHAIN_REBROADCAST_COOLDOWN_MS: '1000' }),
    ).toThrow('BLOCKCHAIN_REBROADCAST_COOLDOWN_MS');
  });

  it.each([
    'http://localhost:5173, http://localhost:8081',
    'http://localhost:5173,http://localhost:8081',
  ])('explains that a WEB_APP_URL origin list belongs in CORS_ORIGINS: %s', (WEB_APP_URL) => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost/contracts',
        ...validAuthenticationConfig,
        WEB_APP_URL,
      }),
    ).toThrow('Use CORS_ORIGINS for multiple allowed origins');
  });

  it('accepts a single email-link origin without changing the independent CORS origin list', () => {
    const CORS_ORIGINS = 'http://localhost:5173, http://localhost:8081';
    const result = validateEnvironment({
      DATABASE_URL: 'postgresql://user:password@localhost/contracts',
      ...validAuthenticationConfig,
      WEB_APP_URL: 'http://localhost:5173',
      CORS_ORIGINS,
    });
    expect(result.WEB_APP_URL).toBe('http://localhost:5173');
    expect(result.CORS_ORIGINS).toBe(CORS_ORIGINS);
  });

  it('requires the correct chain ID for Polygon Amoy', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        ...validAuthenticationConfig,
        BLOCKCHAIN_RPC_URL: 'https://rpc-amoy.polygon.technology/',
        BLOCKCHAIN_PRIVATE_KEY: `0x${'a'.repeat(64)}`,
        CONTRACT_ADDRESS: `0x${'b'.repeat(40)}`,
        BLOCKCHAIN_NETWORK_KEY: 'polygon-amoy',
        BLOCKCHAIN_CHAIN_ID: '31337',
      }),
    ).toThrow('Polygon Amoy requires BLOCKCHAIN_CHAIN_ID=80002');
  });

  it('applies safe defaults and parses the port', () => {
    const result = validateEnvironment({
      DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
      PORT: '3100',
      ...validAuthenticationConfig,
    });

    expect(result.PORT).toBe(3100);
    expect(result.API_PREFIX).toBe('api/v1');
    expect(result.NODE_ENV).toBe('development');
    expect(result.OTP_TTL_SECONDS).toBe(300);
    expect(result.DATABASE_TRANSACTION_MAX_WAIT_MS).toBe(10_000);
    expect(result.DATABASE_TRANSACTION_TIMEOUT_MS).toBe(15_000);
    expect(result.OTP_MAX_ATTEMPTS).toBe(5);
    expect(result.OTP_EXPOSE_IN_RESPONSE).toBe(false);
    expect(result.BLOCKCHAIN_REQUIRED_CONFIRMATIONS).toBe(1);
    expect(result.BLOCKCHAIN_RECONCILIATION_INTERVAL_MS).toBe(15_000);
    expect(result.BLOCKCHAIN_PENDING_TIMEOUT_MS).toBe(300_000);
    expect(result.BLOCKCHAIN_DEPLOYMENT_BLOCK).toBe(0);
    expect(result.BLOCKCHAIN_RECONCILIATION_ENABLED).toBe(true);
    expect(result.GEMINI_MODEL).toBe('gemini-2.5-flash');
    expect(result.GEMINI_TIMEOUT_MS).toBe(120_000);
    expect(result.TRUST_PROXY).toBe(false);
  });

  it('parses the reverse proxy setting and refuses to trust client-supplied headers', () => {
    const config = {
      DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
      ...validAuthenticationConfig,
    };
    expect(validateEnvironment({ ...config, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(validateEnvironment({ ...config, TRUST_PROXY: 'loopback' }).TRUST_PROXY).toEqual([
      'loopback',
    ]);
    expect(() => validateEnvironment({ ...config, TRUST_PROXY: 'true' })).toThrow('TRUST_PROXY');
  });

  it('rejects a missing database URL', () => {
    expect(() => validateEnvironment({})).toThrow('DATABASE_URL is required');
  });

  it('rejects a non-PostgreSQL database URL', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'mysql://user:password@localhost/contracts',
        ...validAuthenticationConfig,
      }),
    ).toThrow('must be a PostgreSQL connection URL');
  });

  it('rejects an invalid port', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        PORT: '70000',
        ...validAuthenticationConfig,
      }),
    ).toThrow('PORT must be an integer between 1 and 65535');
  });

  it('rejects unsafe database transaction timeout settings', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        DATABASE_TRANSACTION_TIMEOUT_MS: '1000',
        ...validAuthenticationConfig,
      }),
    ).toThrow('DATABASE_TRANSACTION_TIMEOUT_MS must be an integer from 5000 to 120000');
  });

  it('rejects weak JWT secrets', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        JWT_ACCESS_SECRET: 'short',
        JWT_REFRESH_SECRET: validAuthenticationConfig.JWT_REFRESH_SECRET,
      }),
    ).toThrow('JWT_ACCESS_SECRET must contain at least 32 characters');
  });

  it('rejects reuse of the same secret for access and refresh tokens', () => {
    const sharedSecret = 'shared-secret-with-at-least-32-characters';
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        JWT_ACCESS_SECRET: sharedSecret,
        JWT_REFRESH_SECRET: sharedSecret,
      }),
    ).toThrow('must be different');
  });

  it('requires both Resend variables when email delivery is enabled', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        RESEND_API_KEY: 're_test_key',
        ...validAuthenticationConfig,
      }),
    ).toThrow('RESEND_API_KEY and RESEND_DOMAIN must be configured together');
  });

  it('requires all Cloudinary variables when image storage is enabled', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        CLOUD_NAME: 'cloud-name',
        CLOUD_API_KEY: 'cloud-key',
        ...validAuthenticationConfig,
      }),
    ).toThrow('CLOUD_NAME, CLOUD_API_KEY, and CLOUD_API_SECRET must be configured together');
  });

  it('never exposes a development OTP in production', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        NODE_ENV: 'production',
        OTP_EXPOSE_IN_RESPONSE: 'true',
        ...validAuthenticationConfig,
      }),
    ).toThrow('OTP_EXPOSE_IN_RESPONSE must be false in production');
  });

  it('rejects an unsafe OTP attempt limit', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        OTP_MAX_ATTEMPTS: '99',
        ...validAuthenticationConfig,
      }),
    ).toThrow('Environment variable OTP_MAX_ATTEMPTS must be an integer from 3 to 10');
  });

  it('requires all blockchain connection variables together', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        BLOCKCHAIN_RPC_URL: 'http://127.0.0.1:8545',
        ...validAuthenticationConfig,
      }),
    ).toThrow(
      'BLOCKCHAIN_RPC_URL, BLOCKCHAIN_PRIVATE_KEY, and CONTRACT_ADDRESS must be configured together',
    );
  });

  it.each(['a'.repeat(64), 'wallet-key-without-a-fixed-format'])(
    'does not enforce a private key format during environment validation (case %#)',
    (privateKey) => {
      const result = validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        ...validAuthenticationConfig,
        BLOCKCHAIN_RPC_URL: 'http://127.0.0.1:8545',
        BLOCKCHAIN_PRIVATE_KEY: privateKey,
        CONTRACT_ADDRESS: `0x${'b'.repeat(40)}`,
      });

      expect(result.BLOCKCHAIN_PRIVATE_KEY).toBe(privateKey);
    },
  );

  it('validates blockchain identity and reconciliation settings', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        BLOCKCHAIN_RPC_URL: 'http://127.0.0.1:8545',
        BLOCKCHAIN_PRIVATE_KEY: `0x${'a'.repeat(64)}`,
        CONTRACT_ADDRESS: 'not-an-address',
        ...validAuthenticationConfig,
      }),
    ).toThrow('CONTRACT_ADDRESS must be an EVM address');

    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        BLOCKCHAIN_REQUIRED_CONFIRMATIONS: '0',
        ...validAuthenticationConfig,
      }),
    ).toThrow('BLOCKCHAIN_REQUIRED_CONFIRMATIONS must be an integer from 1 to 100');

    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        BLOCKCHAIN_RECONCILIATION_ENABLED: 'yes',
        ...validAuthenticationConfig,
      }),
    ).toThrow('BLOCKCHAIN_RECONCILIATION_ENABLED must be true or false');

    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        BLOCKCHAIN_RPC_URL: 'ftp://127.0.0.1/registry',
        BLOCKCHAIN_PRIVATE_KEY: `0x${'a'.repeat(64)}`,
        CONTRACT_ADDRESS: `0x${'b'.repeat(40)}`,
        ...validAuthenticationConfig,
      }),
    ).toThrow('BLOCKCHAIN_RPC_URL must be a valid HTTP(S) URL');
  });

  it('validates Gemini extraction settings', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        GEMINI_MODEL: 'invalid model name',
        ...validAuthenticationConfig,
      }),
    ).toThrow('GEMINI_MODEL contains invalid characters');

    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:password@localhost:5432/contracts',
        GEMINI_TIMEOUT_MS: '1000',
        ...validAuthenticationConfig,
      }),
    ).toThrow('GEMINI_TIMEOUT_MS must be an integer from 10000 to 300000');
  });
});
