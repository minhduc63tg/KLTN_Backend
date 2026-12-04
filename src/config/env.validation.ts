import { parseTrustProxy } from './trust-proxy.js';

const REQUIRED_URL_VARIABLES = ['DATABASE_URL'] as const;
const REQUIRED_SECRET_VARIABLES = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'] as const;
const JWT_DURATION_PATTERN = /^\d+(ms|s|m|h|d|w|y)$/;
const EVM_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;
const PROVIDER_MODEL_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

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
  if (!['true', 'false'].includes(String(config.NOTIFICATIONS_ENABLED ?? 'true').toLowerCase())) {
    throw new Error('NOTIFICATIONS_ENABLED must be true or false.');
  }
  if (config.WEB_APP_URL) {
    if (String(config.WEB_APP_URL).includes(',')) {
      throw new Error(
        'WEB_APP_URL must contain exactly one web origin, e.g. http://localhost:5173. Use CORS_ORIGINS for multiple allowed origins.',
      );
    }
    let webUrl: URL;
    try {
      webUrl = new URL(String(config.WEB_APP_URL));
    } catch {
      throw new Error(
        'WEB_APP_URL must be a valid HTTP(S) origin, e.g. http://localhost:5173, not a list of URLs.',
      );
    }
    if (
      !['http:', 'https:'].includes(webUrl.protocol) ||
      webUrl.username ||
      webUrl.password ||
      webUrl.search ||
      webUrl.hash ||
      webUrl.pathname !== '/'
    )
      throw new Error(
        'WEB_APP_URL must be an HTTP(S) origin without credentials, path, query or fragment.',
      );
    if (config.NODE_ENV === 'production' && webUrl.protocol !== 'https:')
      throw new Error('WEB_APP_URL must use HTTPS in production.');
  }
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
  if (config.NODE_ENV === 'production' && hasResendApiKey && !config.WEB_APP_URL) {
    throw new Error('WEB_APP_URL with HTTPS is required for production email links.');
  }

  const geminiApiKey = config.GEMINI_API_KEY;
  const hasGeminiApiKey = typeof geminiApiKey === 'string' && geminiApiKey.trim() !== '';
  const geminiModel = String(config.GEMINI_MODEL ?? 'gemini-2.5-flash').trim();
  if (!PROVIDER_MODEL_PATTERN.test(geminiModel)) {
    throw new Error('Environment variable GEMINI_MODEL contains invalid characters.');
  }
  const geminiChatModel = String(config.GEMINI_CHAT_MODEL ?? '').trim() || geminiModel;
  if (!PROVIDER_MODEL_PATTERN.test(geminiChatModel)) {
    throw new Error('Environment variable GEMINI_CHAT_MODEL contains invalid characters.');
  }

  const cloudinaryKeys = ['CLOUD_NAME', 'CLOUD_API_KEY', 'CLOUD_API_SECRET'] as const;
  const cloudinaryConfigured = cloudinaryKeys.map(
    (key) => typeof config[key] === 'string' && config[key].trim() !== '',
  );
  if (cloudinaryConfigured.some(Boolean) && !cloudinaryConfigured.every(Boolean)) {
    throw new Error('CLOUD_NAME, CLOUD_API_KEY, and CLOUD_API_SECRET must be configured together.');
  }

  const blockchainKeys = [
    'BLOCKCHAIN_RPC_URL',
    'BLOCKCHAIN_PRIVATE_KEY',
    'CONTRACT_ADDRESS',
  ] as const;
  const blockchainConfigured = blockchainKeys.map(
    (key) => typeof config[key] === 'string' && config[key].trim() !== '',
  );
  if (blockchainConfigured.some(Boolean) && !blockchainConfigured.every(Boolean)) {
    throw new Error(
      'BLOCKCHAIN_RPC_URL, BLOCKCHAIN_PRIVATE_KEY, and CONTRACT_ADDRESS must be configured together.',
    );
  }
  const hasBlockchain = blockchainConfigured.every(Boolean);
  if (
    hasBlockchain &&
    config.BLOCKCHAIN_NETWORK_KEY === 'polygon-amoy' &&
    String(config.BLOCKCHAIN_CHAIN_ID).trim() !== '80002'
  ) {
    throw new Error('Polygon Amoy requires BLOCKCHAIN_CHAIN_ID=80002.');
  }
  if (hasBlockchain) {
    const rpcUrl = String(config.BLOCKCHAIN_RPC_URL).trim();
    try {
      const parsedUrl = new URL(rpcUrl);
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        throw new Error();
      }
    } catch {
      throw new Error('Environment variable BLOCKCHAIN_RPC_URL must be a valid HTTP(S) URL.');
    }
    if (!EVM_ADDRESS_PATTERN.test(String(config.CONTRACT_ADDRESS).trim())) {
      throw new Error('Environment variable CONTRACT_ADDRESS must be an EVM address.');
    }
  }
  if (typeof config.BLOCKCHAIN_TRUSTED_EXECUTORS === 'string') {
    const executors = config.BLOCKCHAIN_TRUSTED_EXECUTORS.split(',')
      .map((address) => address.trim())
      .filter((address) => address !== '');
    if (executors.some((address) => !EVM_ADDRESS_PATTERN.test(address))) {
      throw new Error(
        'Environment variable BLOCKCHAIN_TRUSTED_EXECUTORS must be a comma-separated list of EVM addresses.',
      );
    }
  }
  if (
    typeof config.BLOCKCHAIN_CHAIN_ID === 'string' &&
    config.BLOCKCHAIN_CHAIN_ID.trim() !== '' &&
    !POSITIVE_INTEGER_PATTERN.test(config.BLOCKCHAIN_CHAIN_ID.trim())
  ) {
    throw new Error('Environment variable BLOCKCHAIN_CHAIN_ID must be a positive integer.');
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
    DATABASE_TRANSACTION_MAX_WAIT_MS: {
      defaultValue: 10_000,
      min: 1_000,
      max: 60_000,
    },
    DATABASE_TRANSACTION_TIMEOUT_MS: {
      defaultValue: 15_000,
      min: 5_000,
      max: 120_000,
    },
    // Connection pool hardening for serverless Postgres (Neon) that drops idle/old connections.
    DATABASE_POOL_MAX: { defaultValue: 10, min: 1, max: 50 },
    DATABASE_IDLE_TIMEOUT_MS: { defaultValue: 10_000, min: 1_000, max: 300_000 },
    DATABASE_CONNECTION_TIMEOUT_MS: { defaultValue: 15_000, min: 1_000, max: 60_000 },
    DATABASE_CONNECTION_MAX_LIFETIME_SECONDS: { defaultValue: 300, min: 30, max: 3_600 },
    OTP_TTL_SECONDS: { defaultValue: 300, min: 60, max: 900 },
    OTP_RESEND_COOLDOWN_SECONDS: { defaultValue: 60, min: 15, max: 300 },
    OTP_MAX_ATTEMPTS: { defaultValue: 5, min: 3, max: 10 },
    SIGNING_INVITATION_TTL_HOURS: { defaultValue: 72, min: 1, max: 720 },
    BLOCKCHAIN_REQUIRED_CONFIRMATIONS: { defaultValue: 1, min: 1, max: 100 },
    BLOCKCHAIN_REORG_MONITOR_MS: { defaultValue: 86_400_000, min: 60_000, max: 604_800_000 },
    BLOCKCHAIN_CONFIRMED_CHECK_INTERVAL_MS: { defaultValue: 60_000, min: 5_000, max: 3_600_000 },
    BLOCKCHAIN_MISSING_CHECK_THRESHOLD: { defaultValue: 3, min: 2, max: 20 },
    BLOCKCHAIN_MAX_REBROADCAST_ATTEMPTS: { defaultValue: 3, min: 0, max: 10 },
    BLOCKCHAIN_REBROADCAST_COOLDOWN_MS: { defaultValue: 900_000, min: 60_000, max: 86_400_000 },
    BLOCKCHAIN_REPLACEMENT_SCAN_BLOCKS: { defaultValue: 128, min: 1, max: 2_000 },
    BLOCKCHAIN_RECONCILIATION_INTERVAL_MS: {
      defaultValue: 15_000,
      min: 1_000,
      max: 300_000,
    },
    BLOCKCHAIN_RECONCILIATION_BATCH_SIZE: {
      defaultValue: 20,
      min: 1,
      max: 100,
    },
    BLOCKCHAIN_RECONCILIATION_LEASE_MS: {
      defaultValue: 60_000,
      min: 5_000,
      max: 600_000,
    },
    BLOCKCHAIN_RECONCILIATION_BASE_DELAY_MS: {
      defaultValue: 10_000,
      min: 1_000,
      max: 300_000,
    },
    BLOCKCHAIN_PENDING_TIMEOUT_MS: {
      defaultValue: 300_000,
      min: 30_000,
      max: 3_600_000,
    },
    BLOCKCHAIN_DEPLOYMENT_BLOCK: {
      defaultValue: 0,
      min: 0,
      max: 2_147_483_647,
    },
    BLOCKCHAIN_LOG_BLOCK_RANGE: {
      defaultValue: 1_000,
      min: 1,
      max: 10_000,
    },
    GEMINI_TIMEOUT_MS: {
      defaultValue: 120_000,
      min: 10_000,
      max: 300_000,
    },
    GEMINI_FILE_POLL_INTERVAL_MS: {
      defaultValue: 1_000,
      min: 250,
      max: 5_000,
    },
    GEMINI_CHAT_TIMEOUT_MS: {
      defaultValue: 60_000,
      min: 10_000,
      max: 300_000,
    },
    AI_CHAT_RATE_LIMIT_COUNT: {
      defaultValue: 20,
      min: 1,
      max: 1_000,
    },
    AI_CHAT_RATE_LIMIT_WINDOW_SECONDS: {
      defaultValue: 600,
      min: 60,
      max: 86_400,
    },
    AI_CHAT_DAILY_LIMIT: {
      defaultValue: 200,
      min: 1,
      max: 10_000,
    },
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

  const signingProvider = String(config.SIGNING_PROVIDER ?? 'local')
    .trim()
    .toLowerCase();
  if (!['local', 'remote-ca'].includes(signingProvider)) {
    throw new Error('SIGNING_PROVIDER must be local or remote-ca.');
  }
  const documentSignatureFormat = String(config.DOCUMENT_SIGNATURE_FORMAT ?? 'PADES')
    .trim()
    .toUpperCase();
  if (!['PADES', 'LEGACY_EVIDENCE'].includes(documentSignatureFormat)) {
    throw new Error('DOCUMENT_SIGNATURE_FORMAT must be PADES or LEGACY_EVIDENCE.');
  }
  const padesLevel = String(config.PADES_LEVEL ?? 'B-T')
    .trim()
    .toUpperCase();
  if (!['B-B', 'B-T'].includes(padesLevel)) throw new Error('PADES_LEVEL must be B-B or B-T.');
  const tsaUrl = String(config.TSA_URL ?? 'http://timestamp.digicert.com').trim();
  if (tsaUrl !== 'none') {
    let parsed: URL;
    try {
      parsed = new URL(tsaUrl);
    } catch {
      throw new Error('TSA_URL must be an HTTP(S) URL or none.');
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('TSA_URL must be an HTTP(S) URL or none.');
    }
  }
  const tsaFallback = String(config.TSA_FALLBACK ?? 'local')
    .trim()
    .toLowerCase();
  if (!['local', 'none'].includes(tsaFallback))
    throw new Error('TSA_FALLBACK must be local or none.');
  const tsaTimeoutMs = Number(config.TSA_TIMEOUT_MS ?? 10_000);
  if (!Number.isInteger(tsaTimeoutMs) || tsaTimeoutMs < 1_000 || tsaTimeoutMs > 60_000) {
    throw new Error('TSA_TIMEOUT_MS must be an integer from 1000 to 60000.');
  }
  const keystoreSecret = config.SIGNING_KEYSTORE_SECRET;
  if (keystoreSecret !== undefined && String(keystoreSecret).trim() !== '') {
    const value = String(keystoreSecret).trim();
    if (value.length < 32)
      throw new Error('SIGNING_KEYSTORE_SECRET must be at least 32 characters.');
    if (value === config.JWT_ACCESS_SECRET || value === config.JWT_REFRESH_SECRET) {
      throw new Error('SIGNING_KEYSTORE_SECRET must differ from the JWT secrets.');
    }
  }
  const caPassphrase = config.CA_DEMO_KEY_PASSPHRASE;
  if (caPassphrase !== undefined && String(caPassphrase).trim() !== '') {
    if (String(caPassphrase).trim().length < 16) {
      throw new Error('CA_DEMO_KEY_PASSPHRASE must be at least 16 characters.');
    }
  }

  const exposeOtp = String(config.OTP_EXPOSE_IN_RESPONSE ?? 'false').toLowerCase() === 'true';
  if (config.NODE_ENV === 'production' && exposeOtp) {
    throw new Error('OTP_EXPOSE_IN_RESPONSE must be false in production.');
  }
  const reconciliationEnabledValue = String(
    config.BLOCKCHAIN_RECONCILIATION_ENABLED ?? 'true',
  ).toLowerCase();
  if (!['true', 'false'].includes(reconciliationEnabledValue)) {
    throw new Error(
      'Environment variable BLOCKCHAIN_RECONCILIATION_ENABLED must be true or false.',
    );
  }
  const reconciliationEnabled = reconciliationEnabledValue === 'true';
  const trustProxy = parseTrustProxy(config.TRUST_PROXY);

  return {
    ...config,
    NOTIFICATIONS_ENABLED: String(config.NOTIFICATIONS_ENABLED ?? 'true').toLowerCase(),
    NODE_ENV: config.NODE_ENV ?? 'development',
    PORT: port,
    API_PREFIX: config.API_PREFIX ?? 'api/v1',
    CORS_ORIGINS:
      config.CORS_ORIGINS ?? 'http://localhost:3000,http://localhost:5173,http://localhost:8081',
    JWT_ACCESS_EXPIRES_IN: config.JWT_ACCESS_EXPIRES_IN ?? '15m',
    JWT_REFRESH_EXPIRES_IN: config.JWT_REFRESH_EXPIRES_IN ?? '30d',
    GUEST_SIGNING_TOKEN_EXPIRES_IN: config.GUEST_SIGNING_TOKEN_EXPIRES_IN ?? '10m',
    ...(hasResendApiKey ? { RESEND_API_KEY: String(resendApiKey).trim() } : {}),
    ...(hasResendDomain ? { RESEND_DOMAIN: String(resendDomain).trim() } : {}),
    ...(hasGeminiApiKey ? { GEMINI_API_KEY: String(geminiApiKey).trim() } : {}),
    GEMINI_MODEL: geminiModel,
    GEMINI_CHAT_MODEL: geminiChatModel,
    OTP_EXPOSE_IN_RESPONSE: exposeOtp,
    SIGNING_PROVIDER: signingProvider,
    DOCUMENT_SIGNATURE_FORMAT: documentSignatureFormat,
    PADES_LEVEL: padesLevel,
    TSA_URL: tsaUrl,
    TSA_FALLBACK: tsaFallback,
    TSA_TIMEOUT_MS: tsaTimeoutMs,
    PKI_DIR: String(config.PKI_DIR ?? 'pki').trim() || 'pki',
    TRUST_PROXY: trustProxy,
    BLOCKCHAIN_RECONCILIATION_ENABLED: reconciliationEnabled,
    BLOCKCHAIN_NETWORK_KEY: config.BLOCKCHAIN_NETWORK_KEY ?? 'local',
    BLOCKCHAIN_DEPLOYMENT_ID: config.BLOCKCHAIN_DEPLOYMENT_ID ?? 'contract-registry-v1',
    ...(typeof config.BLOCKCHAIN_CHAIN_ID === 'string' && config.BLOCKCHAIN_CHAIN_ID.trim() !== ''
      ? { BLOCKCHAIN_CHAIN_ID: config.BLOCKCHAIN_CHAIN_ID.trim() }
      : {}),
    ...parsedIntegerSettings,
  };
}
