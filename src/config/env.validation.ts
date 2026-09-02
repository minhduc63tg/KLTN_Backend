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

  for (const key of ['JWT_ACCESS_EXPIRES_IN', 'JWT_REFRESH_EXPIRES_IN'] as const) {
    const duration = String(config[key] ?? (key === 'JWT_ACCESS_EXPIRES_IN' ? '15m' : '30d'));
    if (!JWT_DURATION_PATTERN.test(duration)) {
      throw new Error(`Environment variable ${key} must be a duration such as 15m or 30d.`);
    }
  }

  const port = Number(config.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('Environment variable PORT must be an integer between 1 and 65535.');
  }

  return {
    ...config,
    NODE_ENV: config.NODE_ENV ?? 'development',
    PORT: port,
    API_PREFIX: config.API_PREFIX ?? 'api/v1',
    CORS_ORIGINS: config.CORS_ORIGINS ?? 'http://localhost:3000,http://localhost:5173',
    JWT_ACCESS_EXPIRES_IN: config.JWT_ACCESS_EXPIRES_IN ?? '15m',
    JWT_REFRESH_EXPIRES_IN: config.JWT_REFRESH_EXPIRES_IN ?? '30d',
  };
}
