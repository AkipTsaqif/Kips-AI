import { createAlertSettings } from './notify/settings.js';
import { createOverheadStore } from './gateway/overhead.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Auth } from './auth/auth.js';
import { createKeyStore } from './keys/keys.js';
import type { Pool } from 'pg';
import { fixtureStream, models, usage } from './fixture.js';
import { createBillingStore } from './billing/store.js';
import { createAdmissionLimiter, type GatewayLimits } from './gateway/limits.js';
import { createOmniRouteAdapter, type OmniRouteAdapter, type OmniRouteConfig } from './gateway/omniroute.js';
import { TIERS, createUpstreamStore, type Tier, type UpstreamStore } from './gateway/upstream.js';
import { createUpstreamClient } from './gateway/upstream-client.js';
import { publicModelName } from './gateway/model-names.js';

export type CompletionRequest = {
  model: string;
  messages: { role: string; content: unknown; [key: string]: unknown }[];
  [key: string]: unknown;
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
};

export type OwnerAccountId = string | (() => string | undefined);

export type PaymentsConfig = Omit<import('./payments/routes.js').PaymentOptions, 'database' | 'sessionUser' | 'baseURL'> & { manualShopeePay?: { staticPayload?: string; demo?: boolean } };

export type CreateAppOptions = {
  payments?: PaymentsConfig;
  auth: Auth;
  database: Pool;
  baseURL: string;
  ownerAccountId?: OwnerAccountId;
  streamSource?: (outputCap: number, signal: AbortSignal) => AsyncGenerator<string>;
  limits?: GatewayLimits;
  finalUsage?: () => typeof usage | null;
  omniRoute?: OmniRouteConfig;
  fastify?: {
    trustProxy?: boolean | string | string[];
    logger?: unknown;
    bodyLimit?: number;
  };
  // Server secret (>= 32 chars) that encrypts owner-entered OmniRoute keys.
  // Without it the owner Models page is disabled and the fixture/env route is used.
  upstreamSecret?: string;
  upstreamFetch?: typeof fetch;
  alerts?: Pick<ReturnType<typeof import('./notify/triggers.js').createAlertTriggers>, 'onNegativeBalance' | 'onOverageSpike' | 'onPaymentWaiting' | 'onPaymentFeeShortfall' | 'onPaymentNeedsReview'>;
  onDegraded?: (model: string, tier: Tier, failures: number, error: string) => Promise<unknown>;
};

// Which upstream serves a customer request: a fixed env OmniRoute model, the
// owner-configured tier, or the deterministic fixture.
export type ModelRoute = { tier: Tier; upstreamModel: string; adapter?: OmniRouteAdapter; upstreamClient?: ReturnType<typeof createUpstreamClient>; inputBound: bigint; outputBound: bigint; defaultOutputHold?: number; timeoutFirstTokenMs?: number; timeoutIdleMs?: number; timeoutTotalMs?: number; trustedPrivateHttp?: boolean };

export type AppContext = {
  options: CreateAppOptions;
  database: Pool;
  baseURL: string;
  auth: Auth;
  keys: ReturnType<typeof createKeyStore>;
  billing: ReturnType<typeof createBillingStore>;
  overhead: ReturnType<typeof createOverheadStore>;
  alertSettings: ReturnType<typeof createAlertSettings>;
  limiter: ReturnType<typeof createAdmissionLimiter>;
  upstreams: UpstreamStore | undefined;
  omniRoute: OmniRouteConfig | undefined;
  omniAdapter: OmniRouteAdapter | undefined;
  fixtureInputBound: bigint;
  fixtureOutputBound: bigint;
  modelRoute(): Promise<Map<string, ModelRoute>>;
  onDegraded?: CreateAppOptions['onDegraded'];
  alerts?: CreateAppOptions['alerts'];
  fenceAlive(): boolean;
  generation(): string | undefined;
  activeControllers: Set<AbortController>;
  session(request: FastifyRequest): Promise<Awaited<ReturnType<Auth['api']['getSession']>>>;
  requireOrigin(request: FastifyRequest, reply: FastifyReply): Promise<unknown>;
  requireReadOrigin(request: FastifyRequest, reply: FastifyReply): Promise<unknown>;
  requireVerifiedSession(request: FastifyRequest, reply: FastifyReply): Promise<unknown>;
  requireOwner(request: FastifyRequest, reply: FastifyReply): Promise<unknown>;
  ownerId(): string | undefined;
  authorizeKey(request: FastifyRequest, reply: FastifyReply): Promise<unknown>;
  tierSchema: { readonly type: 'string'; readonly enum: readonly Tier[] };
  setFenceState(alive: boolean, generation: string | undefined): void;
};

export function createAppContext(options: CreateAppOptions): AppContext {
  const { auth, database, baseURL } = options;
  const omniRoute = options.omniRoute;
  const omniAdapter = omniRoute ? createOmniRouteAdapter(omniRoute) : undefined;
  const fixtureInputBound = 3n;
  const fixtureOutputBound = 2n;
  const inputBound = omniRoute ? BigInt(omniRoute.inputBound) : fixtureInputBound;
  const outputBound = omniRoute ? BigInt(omniRoute.outputBound) : fixtureOutputBound;
  const fixtureModelIds = models.filter(model => model.enabled).map(model => model.id);
  const upstreams: UpstreamStore | undefined = options.upstreamSecret ? createUpstreamStore(database, options.upstreamSecret, options.upstreamFetch) : undefined;
  let generationValue: string | undefined;
  let fenceIsAlive = false;

  async function modelRoute(): Promise<Map<string, ModelRoute>> {
    const routes = new Map<string, ModelRoute>();
    if (omniRoute) {
      routes.set(omniRoute.model, { tier: 'regular', upstreamModel: omniRoute.model, adapter: omniAdapter, upstreamClient: createUpstreamClient({ ...omniRoute, fetchImpl: options.upstreamFetch }), inputBound, outputBound });
      return routes;
    }
    const connected = await Promise.all(TIERS.map(async tier => ({ tier, connection: upstreams ? await upstreams.resolve(tier) : null })));
    const duplicates = new Set<string>();
    for (const { tier, connection } of connected) {
      if (!connection) continue;
      for (const upstreamModel of connection.models) {
        const model = publicModelName(tier, upstreamModel);
        if (routes.has(model) || duplicates.has(model)) { routes.delete(model); duplicates.add(model); continue; }
        routes.set(model, { tier, upstreamModel, adapter: connection.adapter, upstreamClient: connection.upstreamClient, inputBound: BigInt(connection.inputBound), outputBound: BigInt(connection.outputBound), defaultOutputHold: connection.defaultOutputHold, timeoutFirstTokenMs: connection.timeoutFirstTokenMs, timeoutIdleMs: connection.timeoutIdleMs, timeoutTotalMs: connection.timeoutTotalMs, trustedPrivateHttp: connection.trustedPrivateHttp });
      }
    }
    if (!connected.some(item => item.connection)) for (const model of fixtureModelIds) routes.set(model, { tier: 'regular', upstreamModel: model, inputBound, outputBound });
    return routes;
  }

  const keys = createKeyStore(database);
  const billing = createBillingStore(database, () => generationValue);
  const overhead = createOverheadStore(database);
  const limiter = createAdmissionLimiter(options.limits ?? { requestsPerMinute: 60, concurrency: 4 });
  const activeControllers = new Set<AbortController>();

  async function authorizeKey(request: FastifyRequest, reply: FastifyReply) {
    const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? '');
    if (!match || !await keys.authenticate(match[1])) return reply.code(401).send({ error: { message: 'Invalid API key', type: 'authentication_error' } });
  }

  async function requireOrigin(request: FastifyRequest, reply: FastifyReply) {
    if (request.headers.origin !== baseURL) return reply.code(403).send({ error: 'Invalid origin' });
  }

  async function session(request: FastifyRequest) {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    try { return await auth.api.getSession({ headers, query: { disableRefresh: true } }); }
    catch { throw new Error('Session lookup failed'); }
  }

  async function requireVerifiedSession(request: FastifyRequest, reply: FastifyReply) {
    const current = await session(request);
    if (!current?.user.emailVerified) return reply.code(401).send({ error: 'Verified session required' });
  }

  function ownerId(): string | undefined {
    return typeof options.ownerAccountId === 'function' ? options.ownerAccountId() : options.ownerAccountId;
  }

  async function requireOwner(request: FastifyRequest, reply: FastifyReply) {
    const current = await session(request);
    if (!current?.user.emailVerified) return reply.code(401).send({ error: 'Verified session required' });
    const configuredOwnerId = ownerId();
    if (!configuredOwnerId || current.user.id !== configuredOwnerId) return reply.code(403).send({ error: 'Owner required' });
  }

  async function requireReadOrigin(request: FastifyRequest, reply: FastifyReply) {
    if (request.headers.origin !== undefined && request.headers.origin !== baseURL) return reply.code(403).send({ error: 'Invalid origin' });
  }

  const tierSchema = { type: 'string', enum: [...TIERS] } as const;

  return {
    options,
    database,
    baseURL,
    auth,
    keys,
    billing,
    alertSettings: createAlertSettings(database),
    limiter,
    upstreams,
    omniRoute,
    omniAdapter,
    fixtureInputBound,
    fixtureOutputBound,
    modelRoute,
    onDegraded: options.onDegraded,
    alerts: options.alerts,
    overhead,
    fenceAlive: () => fenceIsAlive,
    generation: () => generationValue,
    activeControllers,
    session,
    requireOrigin,
    requireReadOrigin,
    requireVerifiedSession,
    requireOwner,
    ownerId,
    authorizeKey,
    tierSchema,
    setFenceState(alive, generation) {
      fenceIsAlive = alive;
      generationValue = generation;
    },
  };
}

export { fixtureStream };
