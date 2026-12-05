import type { FastifyInstance } from 'fastify';
import { formatUnits } from '../../billing/fixed.js';
import type { AppContext } from '../../context.js';
import { TIERS, type Tier } from '../../gateway/upstream.js';
import { modelCapabilities } from './model-tests.js';
import { publicModelName } from '../../gateway/model-names.js';

type TestSummary = { ok: boolean; at: string; ttftMs?: number | null };
type HealthSummary = { since: string | null; failures: number; lastError: string | null };

type Connection = {
  tier: Tier;
  models: string[];
  capabilities: Record<string, unknown>;
};

type ReadinessRow = {
  model: string;
  tier: Tier;
  connected: boolean;
  duplicate: boolean;
  priced: boolean;
  multiplier: string | null;
  lastBasic: TestSummary | null;
  lastStream: TestSummary | null;
  lastTools?: TestSummary | null;
  degraded: HealthSummary | null;
  capabilities: Record<string, unknown>;
  ready: boolean;
  blockers: string[];
};

function asDate(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

function statusCapabilities(connection: unknown): Record<string, unknown> {
  if (!connection || typeof connection !== 'object' || Array.isArray(connection)) return {};
  const value = (connection as { capabilities?: unknown }).capabilities;
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function testSummary(row: Record<string, unknown> | undefined, includeTtft: boolean): TestSummary | null {
  if (!row) return null;
  const at = asDate(row.created_at);
  if (!at) return null;
  return { ok: row.ok === true, at, ...(includeTtft ? { ttftMs: row.ttft_ms === null || row.ttft_ms === undefined ? null : Number(row.ttft_ms) } : {}) };
}

function healthSummary(row: Record<string, unknown> | undefined): HealthSummary | null {
  if (!row) return null;
  const since = asDate(row.degraded_since);
  const failures = Number(row.consecutive_failures ?? 0);
  const lastError = typeof row.last_error === 'string' ? row.last_error : null;
  if (!Number.isFinite(failures) && !since && !lastError) return null;
  return { since, failures: Number.isFinite(failures) ? failures : 0, lastError };
}

function blockerList(input: {
  connected: boolean;
  duplicate: boolean;
  priced: boolean;
  lastBasic: TestSummary | null;
  lastStream: TestSummary | null;
  degraded: HealthSummary | null;
}) {
  const blockers: string[] = [];
  if (!input.connected) blockers.push('Not connected');
  if (input.duplicate) blockers.push('Multiple upstream models have the same public name');
  if (!input.priced) blockers.push('No price');
  if (!input.lastBasic?.ok) blockers.push('Basic test not passed');
  if (!input.lastStream?.ok) blockers.push('Stream test not passed');
  if (input.degraded?.since) blockers.push(`Degraded: ${input.degraded.failures} failures`);
  return blockers;
}

async function connectionRows(ctx: AppContext): Promise<Connection[]> {
  if (ctx.omniRoute) return [{ tier: 'regular', models: [ctx.omniRoute.model], capabilities: {} }];
  if (!ctx.upstreams) return [];
  const values = await Promise.all(TIERS.map(async tier => {
    const connection = await ctx.upstreams!.status(tier);
    if (!connection) return null;
    return { tier, models: connection.models.map(model => publicModelName(tier, model)), capabilities: statusCapabilities(connection) };
  }));
  return values.filter((value): value is Connection => value !== null);
}

/** Owner-only model readiness checklist. It reports the latest persisted result for each test mode. */
export function registerOwnerReadiness(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/owner/readiness', { preHandler: ctx.requireOwner }, async () => {
    const [connections, prices, tests, health] = await Promise.all([
      connectionRows(ctx),
      ctx.database.query<{ model: string; multiplier: string }>('SELECT DISTINCT ON (model) model, multiplier FROM billing_price ORDER BY model, version DESC'),
      ctx.database.query('SELECT DISTINCT ON (model, mode) model, mode, ok, created_at, ttft_ms FROM owner_model_test WHERE owner_id = $1 ORDER BY model, mode, created_at DESC, id DESC', [ctx.ownerId()!]),
      ctx.database.query('SELECT model, consecutive_failures, last_error, degraded_since FROM model_health'),
    ]);

    const priceByModel = new Map(prices.rows.map(row => [row.model, formatUnits(BigInt(row.multiplier))]));
    const testsByModel = new Map<string, Map<string, Record<string, unknown>>>();
    for (const row of tests.rows) {
      const byMode = testsByModel.get(row.model) ?? new Map<string, Record<string, unknown>>();
      if (!byMode.has(row.mode)) byMode.set(row.mode, row as Record<string, unknown>);
      testsByModel.set(row.model, byMode);
    }
    const healthByModel = new Map(health.rows.map(row => [row.model, row as Record<string, unknown>]));
    const allModels = new Set<string>();
    const tiersByModel = new Map<string, Tier[]>();
    for (const connection of connections) {
      for (const model of connection.models) {
        allModels.add(model);
        const tiers = tiersByModel.get(model) ?? [];
        tiers.push(connection.tier);
        tiersByModel.set(model, tiers);
      }
    }
    // The deterministic fixture is still an offered model when no upstream is configured.
    // It is intentionally not considered connected/readiness-ready.
    for (const [model] of await ctx.modelRoute()) allModels.add(model);

    const items: ReadinessRow[] = [];
    for (const model of [...allModels].sort((a, b) => a.localeCompare(b))) {
      const tiers = tiersByModel.get(model) ?? [];
      const tier = tiers[0] ?? (ctx.omniRoute?.model === model ? 'regular' : 'regular');
      const duplicate = tiers.length > 1;
      const connected = Boolean(ctx.omniRoute?.model === model || tiers.includes(tier));
      const byMode = testsByModel.get(model);
      const lastBasic = testSummary(byMode?.get('basic'), false);
      const lastStream = testSummary(byMode?.get('stream'), true);
      const tools = testSummary(byMode?.get('tools'), false);
      const degraded = healthSummary(healthByModel.get(model));
      const capabilities = ctx.omniRoute?.model === model ? {} : await modelCapabilities(ctx, tier, model);
      const multiplier = priceByModel.get(model) ?? null;
      const priced = multiplier !== null;
      const blockers = blockerList({ connected, duplicate, priced, lastBasic, lastStream, degraded });
      items.push({
        model,
        tier,
        connected,
        duplicate,
        priced,
        multiplier,
        lastBasic,
        lastStream,
        ...(tools ? { lastTools: tools } : {}),
        degraded,
        capabilities,
        ready: blockers.length === 0,
        blockers,
      });
    }
    return { items };
  });

  app.post<{ Params: { model: string } }>('/api/owner/model-health/:model/clear', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: { params: { type: 'object', required: ['model'], properties: { model: { type: 'string', minLength: 1, maxLength: 300 } } } },
  }, async (request, reply) => {
    if (!(await ctx.modelRoute()).has(request.params.model)) return reply.code(400).send({ error: 'This model is not offered.', code: 'model_not_found' });
    await ctx.database.query('DELETE FROM model_health WHERE model = $1', [request.params.model]);
    return reply.send({ cleared: true, model: request.params.model });
  });
}
