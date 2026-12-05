import { createSumoPodGateway } from './payments/sumopod.js';
import { createUpstreamStore } from './gateway/upstream.js';
import { seedUpstreams } from './gateway/seed-upstreams.js';
import pg from 'pg';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { applyDefaultPrices, defaultPricesPath, loadDefaultPrices } from './billing/default-prices.js';
import { createApp } from './app.js';
import { createAuth } from './auth/auth.js';
import { createLogMailer, createSmtpMailer, type TemplateMailer } from './auth/mail.js';
import { loadConfig } from './config.js';
import { runMigrations } from './migrate.js';
import { createAlertService } from './notify/alerts.js';
import { createAlertTriggers } from './notify/triggers.js';
import { registerPortalStatic } from './static.js';
import type { Mailer } from './auth/auth.js';
import type { Pool } from 'pg';

export type ServerConfig = ReturnType<typeof loadConfig>;

/**
 * Dependencies that are useful for tests and controlled local rehearsals.
 * Production uses the defaults, which create and own a PostgreSQL pool and
 * the configured mailer.
 */
export type ServerDependencies = {
  database?: Pool;
  mailer?: Mailer;
  webRoot?: URL;
};

const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const CLOSE_TIMEOUT_MS = 30_000;

function maskEmail(email: string): string {
  const [local, domain, ...extra] = email.trim().split('@');
  if (!local || !domain || extra.length) return '[masked]';
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some(label => !label)) return '[masked]';
  return `${local[0]}***@${labels[0][0]}***.${labels.slice(1).join('.')}`;
}

function pathOnly(value: string): string {
  try {
    return new URL(value, 'http://kips.invalid').pathname;
  } catch {
    return value.split('?')[0] || '/';
  }
}

function loggerOptions() {
  return {
    level: 'info',
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers.x-api-key',
        'apiKey',
        'seedUpstream.keys',
        '*.seedUpstream.keys',
        'KIPS_SEED_UPSTREAM_REGULAR_KEY',
        'KIPS_SEED_UPSTREAM_PREMIUM_KEY',
        'KIPS_SEED_UPSTREAM_UNRESTRICTED_KEY',
        'webhookSecret',
        '*.apiKey',
        '*.webhookSecret',
        'res.headers["set-cookie"]',
        'res.headers.set-cookie',
        'body',
        'req.body',
      ],
      censor: '[redacted]',
    },
    serializers: {
      req(request: { method: string; url: string; id: string; ip: string }) {
        return {
          method: request.method,
          url: pathOnly(request.url),
          reqId: request.id,
          remoteAddress: request.ip,
        };
      },
      res(reply: { statusCode: number }) {
        return { status: reply.statusCode };
      },
    },
  };
}

function smtpEnvironment(config: ServerConfig): NodeJS.ProcessEnv {
  if (!config.smtp) return {};
  return {
    SMTP_HOST: config.smtp.host,
    SMTP_PORT: String(config.smtp.port),
    SMTP_USER: config.smtp.user,
    SMTP_PASSWORD: config.smtp.password,
    SMTP_FROM: config.smtp.from,
    SMTP_TLS: config.smtp.tls,
  };
}

function createMailer(config: ServerConfig, dependencies: ServerDependencies): TemplateMailer {
  if (dependencies.mailer) return dependencies.mailer as TemplateMailer;
  if (config.smtp) return createSmtpMailer(smtpEnvironment(config));
  if (config.allowNoEmail) return createLogMailer();
  throw new Error('SMTP configuration is required unless KIPS_ALLOW_NO_EMAIL=1');
}

function closeWithDeadline(operation: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>(resolve => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref();
  });
  return Promise.race([operation.then(() => undefined), deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Start the production gateway. Migrations and the gateway ownership fence are
 * established before the listening socket is exposed.
 */
export async function startServer(config: ServerConfig, dependencies: ServerDependencies = {}) {
  const database = dependencies.database ?? new pg.Pool({ connectionString: config.databaseURL, max: 20 });
  const ownsDatabase = !dependencies.database;
  let app: ReturnType<typeof createApp> | undefined;
  let alerts: ReturnType<typeof createAlertService> | undefined;
  let ownerTimer: ReturnType<typeof setInterval> | undefined;
  let ownerId: string | undefined;
  let ownerPolling = false;
  let applicationReady = false;
  let closePromise: Promise<void> | undefined;

  const findOwner = async (): Promise<string | undefined> => {
    const result = await database.query<{ id: string }>(
      'SELECT id FROM "user" WHERE lower(email) = lower($1) AND "emailVerified" = true ORDER BY "createdAt", id LIMIT 1',
      [config.ownerEmail],
    );
    return result.rows[0]?.id;
  };

  try {
    const prices = await loadDefaultPrices(defaultPricesPath());
    await runMigrations(database);
    ownerId = await findOwner();

    const mailer = createMailer(config, dependencies);
    const auth = createAuth(
      database,
      config.publicURL,
      config.authSecret,
      config.google ?? { clientId: 'disabled', clientSecret: 'disabled' },
      mailer,
    );
    const ownerAccountId = () => ownerId;
    alerts = createAlertService({ database, telegram: config.telegram });
    const triggers = createAlertTriggers(alerts);
    const appOptions = {
      auth,
      database,
      baseURL: config.publicURL,
      ownerAccountId,
      upstreamSecret: config.upstreamSecret,
      onDegraded: triggers.onModelDegraded,
      alerts: triggers,
      payments: {
        ...config.payments,
        ...(config.paymentProvider === 'sumopod' ? { gateway: createSumoPodGateway(config.sumopod) } : { manualShopeePay: { staticPayload: config.fallbackQris ?? null } }),
      },
      limits: config.limits,
      fastify: {
        trustProxy: config.trustProxy,
        bodyLimit: 25 * 1024 * 1024,
        logger: loggerOptions(),
      },
    };
    // The shared app contract is widened by the production foundation to
    // accept the lazy owner resolver and a null QRIS fallback. Keep this
    // entrypoint source-compatible with the pre-foundation worktree as well.
    app = createApp(appOptions as unknown as Parameters<typeof createApp>[0]);
    const applyPrices = async (id: string) => {
      const result = await applyDefaultPrices(database, id, prices);
      app!.log.info(`Default prices: added ${result.added.length}, skipped ${result.skipped}`);
    };
    const applySeeds = async (id: string) => {
      if (!config.seedUpstream) return;
      const results = await seedUpstreams(createUpstreamStore(database, config.upstreamSecret), id, config.seedUpstream);
      for (const result of results) if (result.result === 'failed') app!.log.warn(`Could not seed ${result.tier}: ${result.code}`);
    };
    if (ownerId) { await applyPrices(ownerId); await applySeeds(ownerId); }

    app.addHook('onRequest', async (request, reply) => {
      const path = pathOnly(request.url);
      if (!config.google && (path === '/api/auth/sign-in/social' || path === '/api/auth/link-social')) {
        return reply.code(503).send({ error: 'Google login is not configured' });
      }
    });

    app.addHook('onSend', async (request, reply, payload) => {
      if (config.publicURL.startsWith('https:')) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
      reply.header('x-content-type-options', 'nosniff');
      reply.header('referrer-policy', 'strict-origin-when-cross-origin');
      reply.header('x-frame-options', 'DENY');
      const path = pathOnly(request.url);
      if (!path.startsWith('/v1/') && !path.startsWith('/api/')) reply.header('content-security-policy', CSP);
      return payload;
    });

    app.get('/healthz', async () => ({ status: 'ok' }));
    app.get('/readyz', async (_request, reply) => {
      if (!applicationReady || !app?.fenceAlive()) return reply.code(503).send({ status: 'not_ready' });
      try {
        await database.query('SELECT 1');
        return { status: 'ok' };
      } catch {
        return reply.code(503).send({ status: 'not_ready' });
      }
    });

    await registerPortalStatic(app, dependencies.webRoot);

    if (!ownerId) {
      const message = `Owner account not found yet: sign up and verify ${maskEmail(config.ownerEmail)}`;
      // Fastify's logger is structured when enabled. The console fallback keeps
      // the startup warning visible in the pre-foundation fixture app.
      if (app.log && typeof app.log.warn === 'function') app.log.warn(message);
      else console.warn(message);
      ownerTimer = setInterval(() => {
        if (ownerPolling || ownerId) return;
        ownerPolling = true;
        void findOwner().then(async found => {
          if (found) {
            ownerId = found;
            if (ownerTimer) clearInterval(ownerTimer);
            ownerTimer = undefined;
            try { await applyPrices(found); }
            catch (error) { app?.log.error({ err: error }, 'Default prices apply failed'); }
            await applySeeds(found);
          }
        }).catch(error => {
          if (app?.log && typeof app.log.error === 'function') app.log.error({ err: error instanceof Error ? error.message : 'owner lookup failed' }, 'Owner lookup failed');
        }).finally(() => { ownerPolling = false; });
      }, config.ownerPollMs);
      ownerTimer.unref();
    }

    if (config.telegram) alerts.start();

    const address = await app.listen({ host: config.host, port: config.port });
    applicationReady = true;

    const close = async () => {
      if (closePromise) return closePromise;
      applicationReady = false;
      closePromise = (async () => {
        if (ownerTimer) clearInterval(ownerTimer);
        ownerTimer = undefined;
        try {
          if (app) await closeWithDeadline(app.close(), CLOSE_TIMEOUT_MS);
        } finally {
          try {
            alerts?.stop();
          } finally {
            if (ownsDatabase) await closeWithDeadline(database.end(), CLOSE_TIMEOUT_MS);
          }
        }
      })();
      return closePromise;
    };

    return { app, address, close };
  } catch (error) {
    if (ownerTimer) clearInterval(ownerTimer);
    alerts?.stop();
    try { await app?.close(); } catch { /* preserve the startup error */ }
    if (ownsDatabase) await database.end().catch(() => {});
    throw error;
  }
}

async function main() {
  const config = loadConfig();
  const server = await startServer(config);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await server.close();
    } finally {
      process.exitCode = 0;
    }
  };
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Server startup failed:', error instanceof Error ? error.message : 'unknown error');
    process.exitCode = 1;
  });
}
