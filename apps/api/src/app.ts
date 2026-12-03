import { createShopeePayManualGateway, parseMerchantQris } from './payments/shopeepay.js';
import { MANUAL_MATCH_WINDOW, manualShopeePayRoutes } from './payments/manual.js';
import { defaultTopupRate, paymentRoutes } from './payments/routes.js';
import Fastify from 'fastify';
import type { Auth } from './auth/auth.js';
import { createKeyStore } from './keys/keys.js';
import type { Pool } from 'pg';
import { fixtureStream, models, pieces, usage } from './fixture.js';
import { randomUUID } from 'node:crypto';
import { createBillingStore } from './billing/store.js';
import { formatUnits, parseUnits, tokenCharge } from './billing/fixed.js';
import { createAdmissionLimiter, type GatewayLimits } from './gateway/limits.js';
import { createOmniRouteAdapter, type OmniRouteAdapter, type OmniRouteConfig, type OmniRouteMessage, type OmniRouteStreamEvent, type OmniRouteUsage } from './gateway/omniroute.js';
import { TIERS, UpstreamError, createUpstreamStore, type Tier, type UpstreamStore } from './gateway/upstream.js';

// Bounds are verified for the deterministic fixture only. The opt-in OmniRoute
// adapter uses the operator-provided bounds instead.
const fixtureInputBound = 3n;
const fixtureOutputBound = 2n;
const upstreamCleanupTimeoutMs = 250;

type CompletionRequest = {
  model: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
};

type PaymentsConfig = Omit<import('./payments/routes.js').PaymentOptions, 'database' | 'sessionUser' | 'baseURL'> & { manualShopeePay?: { staticPayload: string; demo?: boolean } };

type CreateAppOptions = {
  payments?: PaymentsConfig;
  auth: Auth;
  database: Pool;
  baseURL: string;
  ownerAccountId?: string;
  streamSource?: (outputCap: number, signal: AbortSignal) => AsyncGenerator<string>;
  limits?: GatewayLimits;
  finalUsage?: () => typeof usage | null;
  omniRoute?: OmniRouteConfig;
  // Server secret (>= 32 chars) that encrypts owner-entered OmniRoute keys.
  // Without it the owner Models page is disabled and the fixture/env route is used.
  upstreamSecret?: string;
  upstreamFetch?: typeof fetch;
};

// Which upstream serves a customer request: a fixed env OmniRoute model, the
// owner-configured tier, or the deterministic fixture.
type ModelRoute = { tier: Tier; adapter?: OmniRouteAdapter; inputBound: bigint; outputBound: bigint };

export function createApp(options: CreateAppOptions) {
  const { auth, database, baseURL, streamSource = fixtureStream } = options;
  const omniRoute = options.omniRoute;
  const omniAdapter = omniRoute ? createOmniRouteAdapter(omniRoute) : undefined;
  const inputBound = omniRoute ? BigInt(omniRoute.inputBound) : fixtureInputBound;
  const outputBound = omniRoute ? BigInt(omniRoute.outputBound) : fixtureOutputBound;
  const fixtureModelIds = models.filter(model => model.enabled).map(model => model.id);
  const upstreams: UpstreamStore | undefined = options.upstreamSecret ? createUpstreamStore(database, options.upstreamSecret, options.upstreamFetch) : undefined;
  async function modelRoute(): Promise<Map<string, ModelRoute>> {
    const routes = new Map<string, ModelRoute>();
    if (omniRoute) {
      routes.set(omniRoute.model, { tier: 'regular', adapter: omniAdapter, inputBound, outputBound });
      return routes;
    }
    const connected = await Promise.all(TIERS.map(async tier => ({ tier, connection: upstreams ? await upstreams.resolve(tier) : null })));
    const duplicates = new Set<string>();
    for (const { tier, connection } of connected) {
      if (!connection) continue;
      for (const model of connection.models) {
        if (routes.has(model) || duplicates.has(model)) { routes.delete(model); duplicates.add(model); continue; }
        routes.set(model, { tier, adapter: connection.adapter, inputBound: BigInt(connection.inputBound), outputBound: BigInt(connection.outputBound) });
      }
    }
    if (!connected.some(item => item.connection)) for (const model of fixtureModelIds) routes.set(model, { tier: 'regular', inputBound, outputBound });
    return routes;
  }
  const keys = createKeyStore(database);
  let generation: string | undefined;
  const billing = createBillingStore(database, () => generation);
  const limiter = createAdmissionLimiter(options.limits ?? { requestsPerMinute: 60, concurrency: 4 });
  let fence: import('pg').PoolClient | undefined;
  let fenceAlive = false;
  const activeControllers = new Set<AbortController>();
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  app.addHook('onReady', async () => {
    const client = await database.connect();
    fence = client;
    try {
      const lock = await client.query("SELECT pg_try_advisory_lock(hashtextextended('kips-gateway-owner', 0)) AS acquired");
      if (!lock.rows[0].acquired) throw new Error('Gateway already owned');
      client.on('error', () => { fenceAlive = false; generation = undefined; for (const controller of activeControllers) controller.abort(); });
      generation = (await client.query('UPDATE gateway_fence SET generation = generation + 1 WHERE singleton = true RETURNING generation')).rows[0].generation;
      // Every billing transaction takes FOR SHARE and checks this generation.
      // The UPDATE above therefore waits for all old-owner transactions before
      // recovery starts; an old transaction cannot commit after this generation.
      // Together with the exclusive lifetime lock, this rules out recovering a
      // hold concurrently with a still-live transaction from the prior owner.
      const holds = await client.query("SELECT id, user_id FROM billing_reservation WHERE status = 'held'");
      for (const row of holds.rows) await billing.release(row.id, row.user_id, 'recovered');
      fenceAlive = true;
    } catch (error) { client.release(true); fence = undefined; throw error; }
  });
  app.addHook('onClose', async () => {
    fenceAlive = false; generation = undefined;
    for (const controller of activeControllers) controller.abort();
    if (fence) { await fence.query("SELECT pg_advisory_unlock(hashtextextended('kips-gateway-owner', 0))").catch(() => {}); fence.release(); fence = undefined; }
  });
  const handleAuth = (path: string | ((request: import('fastify').FastifyRequest) => string)): import('fastify').RouteHandlerMethod => async (request, reply) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined && name !== 'host' && name !== 'content-length') headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    let body: string | undefined;
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.body !== undefined) {
      body = typeof request.body === 'string' ? request.body : JSON.stringify(request.body);
    }
    const target = new URL(typeof path === 'string' ? path : path(request), baseURL);
    target.search = new URL(request.url, baseURL).search;
    let response: Response;
    try { response = await auth.handler(new Request(target, { method: request.method, headers, body })); }
    catch { return reply.code(500).send({ error: 'Internal Server Error' }); }
    response.headers.forEach((value, name) => { if (name !== 'set-cookie') reply.header(name, value); });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) reply.header('set-cookie', cookies);
    return reply.code(response.status).send(Buffer.from(await response.arrayBuffer()));
  };
  for (const path of ['/sign-up/email', '/sign-in/email', '/sign-in/social', '/sign-out', '/request-password-reset', '/reset-password', '/send-verification-email']) {
    app.post(`/api/auth${path}`, handleAuth(`/api/auth${path}`));
  }
  for (const path of ['/get-session', '/verify-email', '/callback/google']) {
    app.get(`/api/auth${path}`, handleAuth(`/api/auth${path}`));
  }
  app.get('/api/auth/reset-password/:token', handleAuth((request) => `/api/auth/reset-password/${encodeURIComponent((request.params as { token: string }).token)}`));
  app.post('/api/auth/link-social', { preHandler: [requireOrigin, requireVerifiedSession] }, handleAuth('/api/auth/link-social'));
  async function authorizeKey(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
    const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? '');
    if (!match || !await keys.authenticate(match[1])) return reply.code(401).send({ error: { message: 'Invalid API key', type: 'authentication_error' } });
  }
  async function requireOrigin(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
    if (request.headers.origin !== baseURL) return reply.code(403).send({ error: 'Invalid origin' });
  }
  async function session(request: import('fastify').FastifyRequest) {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    try { return await auth.api.getSession({ headers, query: { disableRefresh: true } }); }
    catch { throw new Error('Session lookup failed'); }
  }
  if (options.payments) {
    const { manualShopeePay, gateway, ...terms } = options.payments;
    const sessionUser = async (request: import('fastify').FastifyRequest) => {
      const current = await session(request);
      return current?.user.emailVerified ? current.user.id : null;
    };
    if (manualShopeePay && (gateway || !options.ownerAccountId)) throw new Error('Manual ShopeePay needs an owner and cannot use an automated gateway');
    if (gateway?.provider === 'shopeepay-manual') throw new Error('Use manualShopeePay configuration');
    app.register(paymentRoutes, { ...terms, database, baseURL, sessionUser,
      gateway: manualShopeePay ? createShopeePayManualGateway(manualShopeePay.staticPayload, async client => (await client.query('SELECT payload FROM payment_merchant_qris ORDER BY version DESC LIMIT 1')).rows[0]?.payload ?? null, MANUAL_MATCH_WINDOW) : gateway });
    if (manualShopeePay) app.register(manualShopeePayRoutes, { database, baseURL, sessionUser, ownerAccountId: options.ownerAccountId! });
  }
  async function requireVerifiedSession(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
    const current = await session(request);
    if (!current?.user.emailVerified) return reply.code(401).send({ error: 'Verified session required' });
  }
  async function requireOwner(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
    const current = await session(request);
    if (!current?.user.emailVerified) return reply.code(401).send({ error: 'Verified session required' });
    if (!options.ownerAccountId || current.user.id !== options.ownerAccountId) return reply.code(403).send({ error: 'Owner required' });
  }
  async function requireReadOrigin(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
    if (request.headers.origin !== undefined && request.headers.origin !== baseURL) return reply.code(403).send({ error: 'Invalid origin' });
  }
  // Tells the portal which navigation to show. Owner routes still enforce access on the server.
  app.get('/api/account', { preHandler: [requireReadOrigin, requireVerifiedSession] }, async request => {
    const current = (await session(request))!;
    return {
      id: current.user.id,
      email: current.user.email,
      isOwner: Boolean(options.ownerAccountId) && current.user.id === options.ownerAccountId,
      models: [...(await modelRoute())].map(([id, route]) => ({ id, tier: route.tier })),
    };
  });
  const tierSchema = { type: 'string', enum: [...TIERS] } as const;
  const upstreamError = (reply: import('fastify').FastifyReply, error: unknown) => {
    if (error instanceof UpstreamError) return reply.code(error.code === 'not_configured' ? 404 : error.code === 'invalid_settings' ? 400 : 502).send({ error: error.message, code: error.code });
    throw error;
  };
  app.get('/api/owner/upstreams', { preHandler: requireOwner }, async () => {
    if (!upstreams) return { available: false, envOverride: Boolean(omniRoute), customerTier: 'regular', tiers: [], duplicates: [] };
    const tiers = await Promise.all(TIERS.map(async tier => ({ tier, connection: await upstreams.status(tier) })));
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { connection } of tiers) for (const model of connection?.models ?? []) { if (seen.has(model)) duplicates.add(model); else seen.add(model); }
    return { available: true, envOverride: Boolean(omniRoute), customerTier: 'regular', tiers, duplicates: [...duplicates].sort() };
  });
  app.put<{ Params: { tier: Tier }; Body: { baseURL: string; apiKey?: string; allowInsecureHttp?: boolean; inputBound: number; outputBound: number } }>('/api/owner/upstreams/:tier', {
    preHandler: [requireOrigin, requireOwner],
    schema: {
      params: { type: 'object', required: ['tier'], properties: { tier: tierSchema } },
      body: { type: 'object', additionalProperties: false, required: ['baseURL', 'inputBound', 'outputBound'], properties: {
        baseURL: { type: 'string', minLength: 1, maxLength: 512 },
        apiKey: { type: 'string', minLength: 8, maxLength: 512, pattern: '^[\\x21-\\x7e]+$' },
        allowInsecureHttp: { type: 'boolean' },
        inputBound: { type: 'integer', minimum: 1, maximum: 10000000 },
        outputBound: { type: 'integer', minimum: 1, maximum: 10000000 },
      } },
    },
  }, async (request, reply) => {
    if (!upstreams) return reply.code(503).send({ error: 'Set KIPS_UPSTREAM_SECRET on the server to store OmniRoute keys.', code: 'not_available' });
    try {
      const { baseURL, apiKey, allowInsecureHttp = false, inputBound: inBound, outputBound: outBound } = request.body;
      return await upstreams.save(request.params.tier, options.ownerAccountId!, { baseURL: baseURL.trim(), apiKey, allowInsecureHttp, inputBound: inBound, outputBound: outBound });
    } catch (error) { return upstreamError(reply, error); }
  });
  app.post<{ Params: { tier: Tier } }>('/api/owner/upstreams/:tier/refresh', {
    preHandler: [requireOrigin, requireOwner],
    schema: { params: { type: 'object', required: ['tier'], properties: { tier: tierSchema } } },
  }, async (request, reply) => {
    if (!upstreams) return reply.code(503).send({ error: 'Upstream storage is not available.', code: 'not_available' });
    try { return await upstreams.refresh(request.params.tier); }
    catch (error) { return upstreamError(reply, error); }
  });
  // Owner model test: one short call straight to the tier's OmniRoute connection.
  // No customer balance, reservation or ledger row is touched; every attempt is logged.
  const OWNER_TEST_MAX_TOKENS = 64;
  app.post<{ Body: { model: string; prompt?: string } }>('/api/owner/model-tests', {
    preHandler: [requireOrigin, requireOwner],
    schema: { body: { type: 'object', additionalProperties: false, required: ['model'], properties: { model: { type: 'string', minLength: 1, maxLength: 300 }, prompt: { type: 'string', minLength: 1, maxLength: 2000 } } } },
  }, async (request, reply) => {
    const route = (await modelRoute()).get(request.body.model);
    if (!route) return reply.code(404).send({ error: 'This model is not offered. Connect its tier, or reload models.', code: 'model_not_found' });
    const prompt = request.body.prompt ?? 'Reply with the single word: OK';
    const started = Date.now();
    let outcome: { ok: true; content: string; inputTokens: number; outputTokens: number; finishReason: string } | { ok: false; error: string };
    if (!route.adapter) {
      outcome = { ok: true, content: pieces.join(''), inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens, finishReason: 'stop' };
    } else {
      try {
        const result = await route.adapter.complete({ messages: [{ role: 'user', content: prompt }], model: request.body.model, maxTokens: OWNER_TEST_MAX_TOKENS }, AbortSignal.timeout(60_000));
        outcome = { ok: true, content: result.content, inputTokens: result.usage.prompt_tokens, outputTokens: result.usage.completion_tokens, finishReason: result.finishReason };
      } catch (error) {
        const status = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? ` (HTTP ${error.status})` : '';
        outcome = { ok: false, error: `${error instanceof Error ? error.message : 'Upstream call failed'}${status}` };
      }
    }
    const latencyMs = Date.now() - started;
    const id = randomUUID();
    const preview = outcome.ok ? outcome.content.slice(0, 280) : null;
    await database.query(
      'INSERT INTO owner_model_test (id, owner_id, tier, model, ok, latency_ms, input_tokens, output_tokens, finish_reason, error, reply_preview) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [id, options.ownerAccountId!, route.tier, request.body.model, outcome.ok, latencyMs, outcome.ok ? outcome.inputTokens : null, outcome.ok ? outcome.outputTokens : null, outcome.ok ? outcome.finishReason : null, outcome.ok ? null : outcome.error.slice(0, 500), preview],
    );
    return { id, tier: route.tier, model: request.body.model, latencyMs, ...(outcome.ok ? { ok: true, reply: outcome.content, inputTokens: outcome.inputTokens, outputTokens: outcome.outputTokens, finishReason: outcome.finishReason } : { ok: false, error: outcome.error }) };
  });
  app.get('/api/owner/model-tests', { preHandler: requireOwner }, async () => {
    const rows = await database.query('SELECT * FROM owner_model_test ORDER BY created_at DESC, id DESC LIMIT 50');
    return { items: rows.rows.map(row => ({ id: row.id, tier: row.tier, model: row.model, ok: row.ok, latencyMs: row.latency_ms, inputTokens: row.input_tokens, outputTokens: row.output_tokens, finishReason: row.finish_reason, error: row.error, replyPreview: row.reply_preview, createdAt: (row.created_at as Date).toISOString() })) };
  });
  app.delete<{ Params: { tier: Tier } }>('/api/owner/upstreams/:tier', {
    preHandler: [requireOrigin, requireOwner],
    schema: { params: { type: 'object', required: ['tier'], properties: { tier: tierSchema } } },
  }, async (request, reply) => {
    if (!upstreams) return reply.code(503).send({ error: 'Upstream storage is not available.', code: 'not_available' });
    await upstreams.remove(request.params.tier);
    return reply.code(204).send();
  });
  app.get('/api/balance', { preHandler: [requireReadOrigin, requireVerifiedSession] }, async request => {
    const current = (await session(request))!;
    const result = await database.query('SELECT tier, credits FROM customer_tier_balance WHERE user_id = $1', [current.user.id]);
    const balances = Object.fromEntries(result.rows.map(row => [row.tier, formatUnits(BigInt(row.credits))]));
    return { balances, availableCredits: balances.regular };
  });
  app.get<{ Querystring: { cursor?: string; limit?: string } }>('/api/history/calls', { preHandler: [requireReadOrigin, requireVerifiedSession] }, async (request, reply) => {
    const current = (await session(request))!;
    const limit = request.query.limit === undefined ? 20 : Number(request.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return reply.code(400).send({ error: 'Invalid limit' });
    let cursor: { createdAt: string; id: string } | undefined;
    if (request.query.cursor) {
      try {
        cursor = JSON.parse(Buffer.from(request.query.cursor, 'base64url').toString());
        if (!cursor || typeof cursor.id !== 'string' || typeof cursor.createdAt !== 'string' || !Number.isFinite(Date.parse(cursor.createdAt))) throw new Error();
      } catch { return reply.code(400).send({ error: 'Invalid cursor' }); }
    }
    const rows = await database.query(`SELECT r.*, to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time, l.id AS ledger_id FROM billing_reservation r LEFT JOIN billing_ledger l ON l.reservation_id = r.id WHERE r.user_id = $1 AND ($2::timestamptz IS NULL OR (r.created_at, r.id) < ($2::timestamptz, $3::text)) ORDER BY r.created_at DESC, r.id DESC LIMIT $4`, [current.user.id, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1]);
    const page = rows.rows.slice(0, limit);
    const items = page.map(row => ({ requestId: row.id, createdAt: row.created_at.toISOString(), model: row.model, tier: row.tier, source: row.source ?? 'api', status: row.outcome ?? row.status, inputTokens: row.input_tokens === null ? null : Number(row.input_tokens), outputTokens: row.output_tokens === null ? null : Number(row.output_tokens), multiplier: formatUnits(BigInt(row.multiplier)), creditsDeducted: formatUnits(BigInt(row.charge ?? 0)), ledgerEntryId: row.ledger_id ?? null }));
    const last = page.at(-1);
    return { items, nextCursor: rows.rows.length > limit && last ? Buffer.from(JSON.stringify({ createdAt: last.cursor_time, id: last.id })).toString('base64url') : null };
  });
  app.get('/api/owner/merchant-qris', { preHandler: requireOwner }, async () => {
    const result = await database.query('SELECT * FROM payment_merchant_qris ORDER BY version DESC');
    const history = result.rows.map(row => ({ version: row.version as string, merchantName: row.merchant_name as string,
      merchantCity: parseMerchantQris(row.payload).merchantCity, ownerAccountId: row.owner_id as string, effectiveAt: row.effective_at as Date }));
    return { current: history[0] ? { ...history[0], payload: result.rows[0].payload as string } : null,
      usingDemo: !history.length && options.payments?.manualShopeePay?.demo === true, history };
  });
  app.post<{ Body: { payload: string } }>('/api/owner/merchant-qris', {
    preHandler: [requireOrigin, requireOwner],
    schema: { body: { type: 'object', additionalProperties: false, required: ['payload'], properties: { payload: { type: 'string', maxLength: 512 } } } },
  }, async (request, reply) => {
    let parsed: ReturnType<typeof parseMerchantQris>;
    try { parsed = parseMerchantQris(request.body.payload); }
    catch (error) { return reply.code(400).send({ error: `Invalid QRIS: ${error instanceof Error ? error.message : 'invalid payload'}` }); }
    const result = await database.query('INSERT INTO payment_merchant_qris (payload, merchant_name, owner_id) VALUES ($1,$2,$3) RETURNING version,effective_at', [parsed.normalizedPayload, parsed.merchantName, options.ownerAccountId!]);
    return reply.code(201).send({ version: result.rows[0].version, merchantName: parsed.merchantName, effectiveAt: result.rows[0].effective_at });
  });
  app.get('/api/owner/topup-rate', { preHandler: requireOwner }, async () => {
    const result = await database.query('SELECT * FROM payment_topup_rate ORDER BY version DESC');
    const tiers = Object.fromEntries(TIERS.map(tier => {
      const history = result.rows.filter(row => row.tier === tier).map(row => ({ version: row.version as string, idrPerMillionTokens: Number(row.idr_per_million_tokens), ownerAccountId: row.owner_id as string, effectiveAt: row.effective_at as Date }));
      return [tier, { current: history[0] ?? null, history }];
    }));
    return { tiers, ...tiers.regular, defaultIdrPerMillionTokens: options.payments ? defaultTopupRate(options.payments.creditsPerIdr) : null };
  });
  app.post<{ Body: { tier: Tier; idrPerMillionTokens: number } }>('/api/owner/topup-rate', {
    preHandler: [requireOrigin, requireOwner],
    schema: { body: { type: 'object', additionalProperties: false, required: ['tier', 'idrPerMillionTokens'], properties: { tier: tierSchema, idrPerMillionTokens: { type: 'integer', minimum: 1, maximum: 1000000000 } } } },
  }, async (request, reply) => {
    const result = await database.query('INSERT INTO payment_topup_rate (idr_per_million_tokens,owner_id,tier) VALUES ($1,$2,$3) RETURNING version,effective_at', [request.body.idrPerMillionTokens, options.ownerAccountId!, request.body.tier]);
    return reply.code(201).send({ version: result.rows[0].version, effectiveAt: result.rows[0].effective_at });
  });
  app.get('/api/owner/prices', { preHandler: requireOwner }, async () => {
    const result = await database.query('SELECT version, model, multiplier, owner_id, effective_at FROM billing_price ORDER BY version DESC');
    return result.rows.map(row => ({ version: row.version as string, model: row.model as string, multiplier: formatUnits(BigInt(row.multiplier)), ownerAccountId: row.owner_id as string, effectiveAt: row.effective_at as Date }));
  });
  app.post<{ Body: { model: string; multiplier: string } }>('/api/owner/prices', {
    preHandler: [requireOrigin, requireOwner],
    schema: { body: { type: 'object', additionalProperties: false, required: ['model', 'multiplier'], properties: { model: { type: 'string' }, multiplier: { type: 'string', maxLength: 32 } } } },
  }, async (request, reply) => {
    const route = (await modelRoute()).get(request.body.model);
    if (!route) return reply.code(400).send({ error: 'Unsupported model' });
    let multiplier: bigint;
    try {
      multiplier = parseUnits(request.body.multiplier);
      tokenCharge(route.inputBound, route.outputBound, multiplier);
    } catch { return reply.code(400).send({ error: 'Invalid multiplier' }); }
    const price = await billing.setPrice(request.body.model, multiplier, options.ownerAccountId!);
    return reply.code(201).send({ version: price.version.toString(), effectiveAt: price.effectiveAt });
  });
  app.get('/api/keys', async (request, reply) => {
    const user = await session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return keys.list(user.user.id);
  });
  app.post('/api/keys', { preHandler: requireOrigin }, async (request, reply) => {
    const user = await session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return reply.code(201).send(await keys.create(user.user.id));
  });
  app.delete<{ Params: { id: string } }>('/api/keys/:id', { preHandler: requireOrigin }, async (request, reply) => {
    const user = await session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return (await keys.revoke(user.user.id, request.params.id)) ? reply.code(204).send() : reply.code(404).send({ error: 'Not found' });
  });
  app.get('/v1/models', { preHandler: authorizeKey }, async () => {
    const route = await modelRoute();
    return { object: 'list', data: [...route.keys()].map(id => ({ id, object: 'model', created: 0, owned_by: 'kips' })) };
  });
  const completionSchema = {
    body: {
      type: 'object', additionalProperties: false, required: ['model', 'messages'],
      properties: {
        model: { type: 'string', minLength: 1 },
        messages: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['role', 'content'], properties: { role: { type: 'string', enum: ['system', 'user', 'assistant'] }, content: { type: 'string' } } } },
        stream: { type: 'boolean' },
        stream_options: { type: 'object', additionalProperties: false, properties: { include_usage: { type: 'boolean' } } },
      },
    },
  } as const;
  // Customer portal playground: same admission, billing and limits as the API, but the
  // account comes from the verified session (no API key in the browser). Buffered only.
  app.post<{ Body: CompletionRequest }>('/api/playground/completions', {
    preHandler: [requireOrigin, requireVerifiedSession],
    schema: completionSchema,
  }, async (request, reply) => {
    if (request.body.stream || request.body.stream_options) return reply.code(400).send({ error: { message: 'The playground does not stream', type: 'invalid_request_error' } });
    const current = await session(request);
    if (!current?.user.emailVerified) return reply.code(401).send({ error: { message: 'Verified session required', type: 'authentication_error' } });
    const started = Date.now();
    const result = await complete(request, reply, current.user.id, 'playground');
    if (result && typeof result === 'object' && 'object' in result) return { ...result, kips: { tier: (await modelRoute()).get(request.body.model)?.tier ?? null, latencyMs: Date.now() - started } };
    return result;
  });
  app.post<{ Body: CompletionRequest }>('/v1/chat/completions', {
    preHandler: authorizeKey,
    schema: completionSchema,
  }, async (request, reply) => {
    const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? '');
    const accountId = match && await keys.authenticate(match[1]);
    if (!accountId) return reply.code(401).send({ error: { message: 'Invalid API key', type: 'authentication_error' } });
    return complete(request, reply, accountId, 'api');
  });
  async function complete(request: import('fastify').FastifyRequest<{ Body: CompletionRequest }>, reply: import('fastify').FastifyReply, accountId: string, source: 'api' | 'playground') {
    const { model, stream, stream_options } = request.body;
    const route = (await modelRoute()).get(model);
    if (!route) {
      return reply.code(404).send({ error: { message: 'Model not found', type: 'invalid_request_error', code: 'model_not_found' } });
    }
    const omniAdapter = route.adapter;
    const { inputBound, outputBound } = route;
    if (stream_options && !stream) {
      return reply.code(400).send({ error: { message: 'stream_options requires streaming', type: 'invalid_request_error' } });
    }
    // This bound and constant usage apply only to the deterministic local fixture.
    // Bound the request shape rather than claiming a production tokenizer bound.
    if (!omniAdapter && (request.body.messages.length > 16 || request.body.messages.some(message => Buffer.byteLength(message.content, 'utf8') > 4096))) {
      return reply.code(400).send({ error: { message: 'Fixture input exceeds bound', type: 'invalid_request_error' } });
    }
    if (!fenceAlive) return reply.code(503).send({ error: { message: 'Gateway unavailable', type: 'server_error' } });
    const admission = limiter.admit(accountId);
    if (!admission.accepted) return reply.header('Retry-After', admission.retryAfter).code(429).send({ error: { message: 'Gateway limit exceeded', type: 'rate_limit_error', code: admission.code } });
    const reservationId = randomUUID();
    let disconnected = reply.raw.destroyed;
    const controller = new AbortController();
    activeControllers.add(controller);
    const onClose = () => { disconnected = true; controller.abort(); };
    reply.raw.once('close', onClose);
    try {
      await billing.reserve({ id: reservationId, accountId, model, inputBound, outputBound, tier: route.tier, source });
    } catch (error) {
      reply.raw.off('close', onClose);
      admission.release(); activeControllers.delete(controller);
      if (error instanceof Error && error.message === 'Charge overflow') return reply.code(503).send({ error: { message: 'Model price is not representable', type: 'model_unavailable' } });
      if (error instanceof Error && error.message === 'Insufficient balance') return reply.code(402).send({ error: { message: 'Insufficient balance', type: 'insufficient_balance', code: 'insufficient_balance' } });
      if (error instanceof Error && error.message === 'Price not found') return reply.code(503).send({ error: { message: 'Model has no price', type: 'model_unavailable' } });
      throw error;
    }
    if (disconnected || reply.raw.destroyed || controller.signal.aborted || !fenceAlive) {
      if (fenceAlive) await billing.release(reservationId, accountId);
      admission.release(); activeControllers.delete(controller);
      reply.raw.off('close', onClose);
      return reply;
    }
    const base = { id: omniAdapter ? `chatcmpl-kips-${reservationId}` : 'chatcmpl-fixture', created: 0, model };
    const validatedFixtureUsage = () => {
      const final = options.finalUsage ? options.finalUsage() : usage;
      if (!final || !Number.isSafeInteger(final.prompt_tokens) || !Number.isSafeInteger(final.completion_tokens) || final.prompt_tokens < 0 || final.completion_tokens < 0 || final.prompt_tokens > Number(inputBound) || final.completion_tokens > Number(outputBound) || final.total_tokens !== final.prompt_tokens + final.completion_tokens) throw new Error('Invalid fixture usage');
      return final;
    };
    const validatedOmniUsage = (final: OmniRouteUsage) => {
      if (!Number.isSafeInteger(final.prompt_tokens) || !Number.isSafeInteger(final.completion_tokens) || !Number.isSafeInteger(final.total_tokens) || final.prompt_tokens < 0 || final.completion_tokens < 0 || final.prompt_tokens > Number(inputBound) || final.completion_tokens > Number(outputBound) || final.total_tokens !== final.prompt_tokens + final.completion_tokens) throw new Error('Invalid OmniRoute usage');
      return final;
    };
    if (!stream) {
      let final: OmniRouteUsage | typeof usage;
      let content: string;
      let finishReason: 'stop' | 'length';
      try {
        if (omniAdapter) {
          const result = await omniAdapter.complete({ messages: request.body.messages as OmniRouteMessage[], model }, controller.signal);
          final = validatedOmniUsage(result.usage);
          content = result.content;
          finishReason = result.finishReason;
        } else {
          final = validatedFixtureUsage();
          content = pieces.join('');
          finishReason = 'stop';
        }
        if (controller.signal.aborted || !fenceAlive) throw new Error('Gateway unavailable');
        await billing.settle(reservationId, accountId, BigInt(final.prompt_tokens), BigInt(final.completion_tokens), controller.signal);
      } catch (error) {
        if (fenceAlive) await billing.release(reservationId, accountId, controller.signal.aborted ? 'interrupted' : 'failed');
        throw error;
      } finally { admission.release(); activeControllers.delete(controller); reply.raw.off('close', onClose); }
      return { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content, refusal: null }, finish_reason: finishReason }], usage: final };
    }

    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const send = (data: unknown) => reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    let settled = false;
    let iterator: AsyncGenerator<string | OmniRouteStreamEvent> | undefined;
    try {
      const includeUsage = stream_options?.include_usage === true;
      let first = true;
      let output = '';
      let final: OmniRouteUsage | typeof usage | undefined;
      let finishReason: 'stop' | 'length' = 'stop';
      if (controller.signal.aborted || !fenceAlive) throw new Error('Gateway unavailable');
      iterator = (omniAdapter
        ? omniAdapter.stream({ messages: request.body.messages as OmniRouteMessage[], model }, controller.signal)
        : streamSource(Number(outputBound), controller.signal)) as AsyncGenerator<string | OmniRouteStreamEvent>;
      const aborted = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) reject(new Error('Client disconnected'));
        else controller.signal.addEventListener('abort', () => reject(new Error('Client disconnected')), { once: true });
      });
      let completed = false;
      while (true) {
        if (controller.signal.aborted || !fenceAlive) throw new Error('Gateway unavailable');
        const next = await Promise.race([iterator.next(), aborted]);
        if (next.done) break;
        if (reply.raw.destroyed) throw new Error('Client disconnected');
        if (omniAdapter) {
          const event = next.value as OmniRouteStreamEvent;
          if (event.type === 'complete') {
            if (completed) throw new Error('Duplicate OmniRoute completion');
            completed = true;
            final = validatedOmniUsage(event.usage);
            finishReason = event.finishReason;
            continue;
          }
          if (completed) throw new Error('OmniRoute data followed completion');
          if (event.role !== undefined || event.content !== undefined) {
            send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(event.role !== undefined ? { role: event.role } : {}), ...(event.content !== undefined ? { content: event.content } : {}) }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
            first = false;
          }
          continue;
        }
        const content = next.value as string;
        output += content;
        if (output.length > pieces.join('').length || !pieces.join('').startsWith(output)) throw new Error('Fixture output exceeds verified bound');
        send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(first ? { role: 'assistant' } : {}), content }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
        first = false;
      }
      if (reply.raw.destroyed) throw new Error('Client disconnected');
      if (omniAdapter) {
        if (!completed || !final) throw new Error('Incomplete OmniRoute output');
      } else {
        if (output !== pieces.join('')) throw new Error('Incomplete fixture output');
        final = validatedFixtureUsage();
      }
      if (controller.signal.aborted || !fenceAlive) throw new Error('Gateway unavailable');
      await billing.settle(reservationId, accountId, BigInt(final.prompt_tokens), BigInt(final.completion_tokens), controller.signal);
      settled = true;
      if (first) send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
      send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finishReason }], ...(includeUsage ? { usage: null } : {}) });
      if (includeUsage) send({ ...base, object: 'chat.completion.chunk', choices: [], usage: final });
      reply.raw.end('data: [DONE]\n\n');
    } catch (error) {
      if (!settled && fenceAlive) try { await billing.release(reservationId, accountId, controller.signal.aborted ? 'interrupted' : 'failed'); } catch { /* do not log billing or request data */ }
      reply.raw.destroy();
    } finally {
      controller.abort();
      if (iterator) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cleanup = Promise.resolve()
          .then(() => iterator!.return(undefined))
          .then(() => 'stopped' as const, () => 'failed' as const);
        const deadline = new Promise<'timed_out'>(resolve => { timer = setTimeout(() => resolve('timed_out'), upstreamCleanupTimeoutMs); });
        const result = await Promise.race([cleanup, deadline]);
        if (timer) clearTimeout(timer);
        // Cancellation cleanup is intentionally bounded; do not log adapter or
        // request details, and do not claim that a stuck upstream stopped.
        void result;
      }
      admission.release(); activeControllers.delete(controller); reply.raw.off('close', onClose);
    }
  }
  return app;
}
