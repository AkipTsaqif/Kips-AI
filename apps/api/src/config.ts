export type SmtpConfig = {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  tls: 'implicit' | 'starttls';
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  function required(name: string): string {
    const value = env[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  }

  function integer(name: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
    const value = env[name] ?? String(fallback);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
      throw new Error(`${name} must be an integer between ${min} and ${max}`);
    }
    return Number(value);
  }

  const publicURL = required('KIPS_PUBLIC_URL');
  let url: URL;
  try {
    url = new URL(publicURL);
  } catch {
    throw new Error('KIPS_PUBLIC_URL must be an origin');
  }
  if (url.origin !== publicURL || (url.protocol !== 'https:' && !(url.protocol === 'http:' && env.KIPS_ALLOW_HTTP_ORIGIN === '1'))) {
    throw new Error('KIPS_PUBLIC_URL must be an HTTPS origin (HTTP requires KIPS_ALLOW_HTTP_ORIGIN=1)');
  }

  const databaseURL = required('DATABASE_URL');
  const authSecret = required('KIPS_AUTH_SECRET');
  const upstreamSecret = required('KIPS_UPSTREAM_SECRET');
  if (authSecret.length < 32) throw new Error('KIPS_AUTH_SECRET must have at least 32 characters');
  if (upstreamSecret.length < 32) throw new Error('KIPS_UPSTREAM_SECRET must have at least 32 characters');
  if (authSecret === upstreamSecret) throw new Error('KIPS_UPSTREAM_SECRET must differ from KIPS_AUTH_SECRET');

  const ownerEmail = required('KIPS_OWNER_EMAIL');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) throw new Error('KIPS_OWNER_EMAIL must be an email address');

  const smtpNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM', 'SMTP_TLS'] as const;
  const smtpPresent = smtpNames.some(name => Boolean(env[name]));
  if (smtpPresent && smtpNames.some(name => !env[name])) throw new Error('All SMTP settings must be supplied together');
  const allowNoEmail = env.KIPS_ALLOW_NO_EMAIL === '1';
  if (!smtpPresent && env.NODE_ENV === 'production' && !allowNoEmail) {
    throw new Error('SMTP configuration is required in production unless KIPS_ALLOW_NO_EMAIL=1');
  }
  if (smtpPresent && (!/^\d+$/.test(env.SMTP_PORT!) || +env.SMTP_PORT! < 1 || +env.SMTP_PORT! > 65535 || !['implicit', 'starttls'].includes(env.SMTP_TLS!))) {
    throw new Error('Invalid SMTP_PORT or SMTP_TLS');
  }
  const smtp: SmtpConfig | undefined = smtpPresent ? {
    host: env.SMTP_HOST!,
    port: Number(env.SMTP_PORT),
    user: env.SMTP_USER!,
    password: env.SMTP_PASSWORD!,
    from: env.SMTP_FROM!,
    tls: env.SMTP_TLS! as SmtpConfig['tls'],
  } : undefined;

  if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be supplied together');
  }

  const telegramPresent = Boolean(env.TELEGRAM_BOT_TOKEN) || Boolean(env.TELEGRAM_CHAT_ID);
  if (telegramPresent && (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID)) {
    throw new Error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must be supplied together');
  }
  const telegram = telegramPresent ? { botToken: env.TELEGRAM_BOT_TOKEN!, chatId: env.TELEGRAM_CHAT_ID! } : undefined;

  const minIdr = integer('KIPS_TOPUP_MIN_IDR', 10000);
  const maxIdr = integer('KIPS_TOPUP_MAX_IDR', 5000000);
  const presetText = env.KIPS_TOPUP_PRESETS ?? '20000,50000,100000';
  const presets = presetText.split(',').map(value => /^\d+$/.test(value) ? Number(value) : NaN);
  if (minIdr > maxIdr || presets.some(value => !Number.isSafeInteger(value) || value < minIdr || value > maxIdr)) {
    throw new Error('Invalid KIPS_TOPUP_MIN_IDR, KIPS_TOPUP_MAX_IDR or KIPS_TOPUP_PRESETS');
  }

  const provider = env.KIPS_PAYMENT_PROVIDER ?? (env.KIPS_SUMOPOD_API_KEY ? 'sumopod' : 'manual');
  if (!['manual', 'sumopod'].includes(provider)) throw new Error('Invalid KIPS_PAYMENT_PROVIDER');
  if (provider === 'sumopod' && !env.KIPS_SUMOPOD_API_KEY) throw new Error('KIPS_SUMOPOD_API_KEY is required');
  // Without the signing secret every payment confirmation would be rejected and paid
  // customers would never receive tokens, so refuse to start instead.
  if (provider === 'sumopod' && !/^whsec_[A-Za-z0-9+/]{16,}={0,2}$/.test(env.KIPS_SUMOPOD_WEBHOOK_SECRET ?? '')) throw new Error('KIPS_SUMOPOD_WEBHOOK_SECRET is required (the whsec_... signing secret from SumoPod webhook settings)');
  function basisPoints(name: string, fallback: string): number {
    const value = env[name] ?? fallback;
    if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error(`${name} must have at most two decimal places`);
    const [whole, fraction = ''] = value.split('.');
    const bps = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    if (bps > 10000n) throw new Error(`${name} must be at most 100`);
    return Number(bps);
  }
  const sumopod = {
    baseUrl: env.KIPS_SUMOPOD_BASE_URL || 'https://api-pay-sandbox.sumopod.com',
    apiKey: env.KIPS_SUMOPOD_API_KEY || '', webhookSecret: env.KIPS_SUMOPOD_WEBHOOK_SECRET || '',
    feeBps: basisPoints('KIPS_SUMOPOD_FEE_PCT', '1.3'), leewayBps: basisPoints('KIPS_SUMOPOD_LEEWAY_PCT', '0.5'),
    fixedIdr: integer('KIPS_SUMOPOD_FEE_FIXED_IDR', 0, 0), timeoutMs: integer('KIPS_SUMOPOD_TIMEOUT_MS', 10000, 1, 10000), returnBaseUrl: publicURL,
  };
  const fallbackQris = env.KIPS_FALLBACK_QRIS?.trim() || undefined;
  const seedKeys = { regular: env.KIPS_SEED_UPSTREAM_REGULAR_KEY, premium: env.KIPS_SEED_UPSTREAM_PREMIUM_KEY, unrestricted: env.KIPS_SEED_UPSTREAM_UNRESTRICTED_KEY };
  if (Object.values(seedKeys).some(Boolean) && !env.KIPS_SEED_UPSTREAM_URL) throw new Error('KIPS_SEED_UPSTREAM_URL is required when seed keys are set');
  const seedUpstream = env.KIPS_SEED_UPSTREAM_URL ? { baseURL: env.KIPS_SEED_UPSTREAM_URL, keys: seedKeys } : undefined;
  return {
    seedUpstream,
    publicURL,
    databaseURL,
    authSecret,
    upstreamSecret,
    ownerEmail,
    host: env.KIPS_HOST ?? '0.0.0.0',
    port: integer('KIPS_PORT', 4178, 0, 65535),
    trustProxy: env.KIPS_TRUST_PROXY ?? 'loopback,uniquelocal',
    smtpPresent,
    smtp,
    allowNoEmail,
    fallbackQris,
    paymentProvider: provider,
    sumopod,
    ownerPollMs: integer('KIPS_OWNER_POLL_MS', 30000, 1, 86_400_000),
    google: env.GOOGLE_CLIENT_ID ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET! } : undefined,
    telegram,
    payments: {
      minIdr,
      maxIdr,
      presets,
      creditsPerIdr: BigInt(integer('KIPS_CREDITS_PER_IDR', 1000)),
    },
    limits: {
      requestsPerMinute: integer('KIPS_RPM', 60),
      concurrency: integer('KIPS_CONCURRENCY', 4),
    },
  };
}
