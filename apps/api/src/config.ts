export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  function required(name: string): string {
    const value = env[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  }
  function integer(name: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
    const value = env[name] ?? String(fallback);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
    return Number(value);
  }
  const publicURL = required('KIPS_PUBLIC_URL');
  let url: URL;
  try { url = new URL(publicURL); } catch { throw new Error('KIPS_PUBLIC_URL must be an origin'); }
  if (url.origin !== publicURL || (url.protocol !== 'https:' && !(url.protocol === 'http:' && env.KIPS_ALLOW_HTTP_ORIGIN === '1'))) throw new Error('KIPS_PUBLIC_URL must be an HTTPS origin (HTTP requires KIPS_ALLOW_HTTP_ORIGIN=1)');
  const databaseURL = required('DATABASE_URL');
  const authSecret = required('KIPS_AUTH_SECRET'), upstreamSecret = required('KIPS_UPSTREAM_SECRET');
  if (authSecret.length < 32) throw new Error('KIPS_AUTH_SECRET must have at least 32 characters');
  if (upstreamSecret.length < 32) throw new Error('KIPS_UPSTREAM_SECRET must have at least 32 characters');
  if (authSecret === upstreamSecret) throw new Error('KIPS_UPSTREAM_SECRET must differ from KIPS_AUTH_SECRET');
  const ownerEmail = required('KIPS_OWNER_EMAIL');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) throw new Error('KIPS_OWNER_EMAIL must be an email address');
  const smtpNames = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM', 'SMTP_TLS'];
  const smtpPresent = smtpNames.some(name => Boolean(env[name]));
  if (smtpPresent && smtpNames.some(name => !env[name])) throw new Error('All SMTP settings must be supplied together');
  if (!smtpPresent && env.NODE_ENV === 'production' && env.KIPS_ALLOW_NO_EMAIL !== '1') throw new Error('SMTP configuration is required in production unless KIPS_ALLOW_NO_EMAIL=1');
  if (smtpPresent && (!/^\d+$/.test(env.SMTP_PORT!) || +env.SMTP_PORT! < 1 || +env.SMTP_PORT! > 65535 || !['implicit', 'starttls'].includes(env.SMTP_TLS!))) throw new Error('Invalid SMTP_PORT or SMTP_TLS');
  if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be supplied together');
  const minIdr = integer('KIPS_TOPUP_MIN_IDR', 10000), maxIdr = integer('KIPS_TOPUP_MAX_IDR', 5000000);
  const presetText = env.KIPS_TOPUP_PRESETS ?? '20000,50000,100000';
  const presets = presetText.split(',').map(value => /^\d+$/.test(value) ? Number(value) : NaN);
  if (minIdr > maxIdr || presets.some(value => !Number.isSafeInteger(value) || value < minIdr || value > maxIdr)) throw new Error('Invalid KIPS_TOPUP_MIN_IDR, KIPS_TOPUP_MAX_IDR or KIPS_TOPUP_PRESETS');
  return { publicURL, databaseURL, authSecret, upstreamSecret, ownerEmail, host: env.KIPS_HOST ?? '0.0.0.0', port: integer('KIPS_PORT', 4178, 0, 65535), trustProxy: env.KIPS_TRUST_PROXY ?? 'loopback,uniquelocal', smtpPresent, google: env.GOOGLE_CLIENT_ID ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET! } : undefined, telegram: { botToken: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID }, payments: { minIdr, maxIdr, presets, creditsPerIdr: BigInt(integer('KIPS_CREDITS_PER_IDR', 1000)) }, limits: { requestsPerMinute: integer('KIPS_RPM', 60), concurrency: integer('KIPS_CONCURRENCY', 4) } };
}
