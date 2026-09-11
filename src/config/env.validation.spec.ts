import { validateEnvironment } from './env.validation.js';

describe('validateEnvironment', () => {
  const validAuthenticationConfig = {
    JWT_ACCESS_SECRET: 'access-secret-with-at-least-32-characters',
    JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
  };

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
    expect(result.OTP_MAX_ATTEMPTS).toBe(5);
    expect(result.OTP_EXPOSE_IN_RESPONSE).toBe(false);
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
});
