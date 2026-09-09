const REQUIRED_URL_VARIABLES = ['DATABASE_URL'] as const;
const REQUIRED_SECRET_VARIABLES = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'] as const;
const JWT_DURATION_PATTERN = /^\d+(ms|s|m|h|d|w|y)$/;

function requireNonEmptyString(config: Record<string, unknown>, key: string): string {
  const value = config[key];

  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Environment variable ${key} is required.`);
  }

  return value.trim();
}

function requirePostgresUrl(value: string, key: string): void {
  if (!value.startsWith('postgresql://') && !value.startsWith('postgres://')) {
    throw new Error(`Environment variable ${key} must be a PostgreSQL connection URL.`);
  }
}

export function validateEnvironment(config: Record<string, unknown>): Record<string, unknown> {
  for (const key of REQUIRED_URL_VARIABLES) {
    requirePostgresUrl(requireNonEmptyString(config, key), key);
  }

  if (typeof config.DIRECT_URL === 'string' && config.DIRECT_URL.trim() !== '') {
    requirePostgresUrl(config.DIRECT_URL.trim(), 'DIRECT_URL');
  }

  for (const key of REQUIRED_SECRET_VARIABLES) {
    const secret = requireNonEmptyString(config, key);
    if (secret.length < 32) {
      throw new Error(`Environment variable ${key} must contain at least 32 characters.`);
    }
  }

  if (config.JWT_ACCESS_SECRET === config.JWT_REFRESH_SECRET) {
    throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different.');
  }

  const resendApiKey = config.RESEND_API_KEY;
  const resendDomain = config.RESEND_DOMAIN;
  const hasResendApiKey = typeof resendApiKey === 'string' && resendApiKey.trim() !== '';
  const hasResendDomain = typeof resendDomain === 'string' && resendDomain.trim() !== '';
  if (hasResendApiKey !== hasResendDomain) {
    throw new Error('RESEND_API_KEY and RESEND_DOMAIN must be configured together.');
  }

  const cloudinaryKeys = ['CLOUD_NAME', 'CLOUD_API_KEY', 'CLOUD_API_SECRET'] as const;
  const cloudinaryConfigured = cloudinaryKeys.map(
    (key) => typeof config[key] === 'string' && config[key].trim() !== '',
  );
  if (cloudinaryConfigured.some(Boolean) && !cloudinaryConfigured.every(Boolean)) {
    throw new Error('CLOUD_NAME, CLOUD_API_KEY, and CLOUD_API_SECRET must be configured together.');
  }

  const durationDefaults = {
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '30d',
    GUEST_SIGNING_TOKEN_EXPIRES_IN: '10m',
  } as const;
  for (const key of Object.keys(durationDefaults) as Array<keyof typeof durationDefaults>) {
    const duration = String(config[key] ?? durationDefaults[key]);
    if (!JWT_DURATION_PATTERN.test(duration)) {
      throw new Error(`Environment variable ${key} must be a duration such as 15m or 30d.`);
    }
  }

  const port = Number(config.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('Environment variable PORT must be an integer between 1 and 65535.');
  }

  const integerSettings = {
    OTP_TTL_SECONDS: { defaultValue: 300, min: 60, max: 900 },
    OTP_RESEND_COOLDOWN_SECONDS: { defaultValue: 60, min: 15, max: 300 },
    OTP_MAX_ATTEMPTS: { defaultValue: 5, min: 3, max: 10 },
    SIGNING_INVITATION_TTL_HOURS: { defaultValue: 72, min: 1, max: 720 },
  } as const;
  const parsedIntegerSettings: Record<string, number> = {};
  for (const [key, limits] of Object.entries(integerSettings)) {
    const value = Number(config[key] ?? limits.defaultValue);
    if (!Number.isInteger(value) || value < limits.min || value > limits.max) {
      throw new Error(
        `Environment variable ${key} must be an integer from ${limits.min} to ${limits.max}.`,
      );
    }
    parsedIntegerSettings[key] = value;
  }

  const exposeOtp = String(config.OTP_EXPOSE_IN_RESPONSE ?? 'false').toLowerCase() === 'true';
  if (config.NODE_ENV === 'production' && exposeOtp) {
    throw new Error('OTP_EXPOSE_IN_RESPONSE must be false in production.');
  }

  return {
    ...config,
    NODE_ENV: config.NODE_ENV ?? 'development',
    PORT: port,
    API_PREFIX: config.API_PREFIX ?? 'api/v1',
    CORS_ORIGINS: config.CORS_ORIGINS ?? 'http://localhost:3000,http://localhost:5173',
    JWT_ACCESS_EXPIRES_IN: config.JWT_ACCESS_EXPIRES_IN ?? '15m',
    JWT_REFRESH_EXPIRES_IN: config.JWT_REFRESH_EXPIRES_IN ?? '30d',
    GUEST_SIGNING_TOKEN_EXPIRES_IN: config.GUEST_SIGNING_TOKEN_EXPIRES_IN ?? '10m',
    ...(hasResendApiKey ? { RESEND_API_KEY: String(resendApiKey).trim() } : {}),
    ...(hasResendDomain ? { RESEND_DOMAIN: String(resendDomain).trim() } : {}),
    OTP_EXPOSE_IN_RESPONSE: exposeOtp,
    ...parsedIntegerSettings,
  };
}
