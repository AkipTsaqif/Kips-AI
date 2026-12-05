import type { FastifyInstance } from 'fastify';
import type { AppContext, CompletionRequest } from '../context.js';
import { complete } from './v1/chat.js';
import { formatUnits } from '../billing/fixed.js';

/** Customer-visible models are the routes actually served by the gateway. */
export function registerCustomerModels(app: FastifyInstance, ctx: AppContext) {
  const lastTests = new Map<string, number>();
  app.post<{ Body: { model: string } }>('/api/models/test', {
    preHandler: [ctx.requireOrigin, ctx.requireVerifiedSession],
    schema: { body: { type: 'object', required: ['model'], additionalProperties: false, properties: { model: { type: 'string', minLength: 1, maxLength: 512 } } } },
  }, async (request, reply) => {
    const model = request.body.model;
    if (!(await ctx.modelRoute()).has(model)) return reply.code(404).send({ error: { code: 'model_not_found', message: 'Model not found' } });
    const prices = await ctx.database.query('SELECT 1 FROM billing_price WHERE model = $1 LIMIT 1', [model]);
    if (!prices.rows.length) return reply.code(400).send({ error: { code: 'model_unavailable', message: 'Model is unavailable' } });
    const user = (await ctx.session(request))!.user.id;
    const now = Date.now();
    for (const [key, time] of lastTests) if (now - time >= 10_000) lastTests.delete(key);
    const key = JSON.stringify([user, model]);
    const last = lastTests.get(key);
    if (last !== undefined) return reply.header('Retry-After', String(Math.ceil((10_000 - (now - last)) / 1000))).code(429).send({ error: { code: 'rate_limit_exceeded', message: 'Wait a few seconds' } });
    lastTests.set(key, now);
    const started = Date.now();
    const completionRequest = request as unknown as import('fastify').FastifyRequest<{ Body: CompletionRequest }>;
    completionRequest.body = { model, messages: [{ role: 'user', content: 'Reply with the single word: OK' }], max_tokens: 16 };
    let upstreamCalled = false;
    let result: Awaited<ReturnType<typeof complete>> | undefined;
    try {
      result = await complete(completionRequest, reply, user, 'playground', ctx, undefined, () => { upstreamCalled = true; });
    } finally {
      if (!upstreamCalled && (!result || typeof result !== 'object' || !('object' in result)) && lastTests.get(key) === now) lastTests.delete(key);
    }
    if (reply.sent || !result || typeof result !== 'object' || !('object' in result)) return result;
    const response = result as unknown as { id: string; usage: { prompt_tokens: number; completion_tokens: number }; choices: Array<{ message?: { content?: string } }> };
    const reservation = await ctx.database.query<{ charge: string }>('SELECT charge FROM billing_reservation WHERE id = $1 AND user_id = $2 AND status = $3 LIMIT 1', [response.id.replace(/^gen-/, ''), user, 'settled']);
    if (!reservation.rows[0]) return reply.code(502).send({ error: { code: 'upstream_error', message: 'Could not confirm test charge' } });
    return { ok: true, latencyMs: Date.now() - started, inputTokens: response.usage.prompt_tokens, outputTokens: response.usage.completion_tokens, charged: formatUnits(BigInt(reservation.rows[0].charge)), reply: (response.choices[0]?.message?.content ?? '').slice(0, 60) };
  });

  app.get('/api/models', { preHandler: [ctx.requireReadOrigin, ctx.requireVerifiedSession] }, async () => {
    const [routes, prices, health] = await Promise.all([
      ctx.modelRoute(),
      ctx.database.query<{ model: string; multiplier: string }>('SELECT DISTINCT ON (model) model, multiplier FROM billing_price ORDER BY model, version DESC'),
      ctx.database.query<{ model: string; degraded_since: Date | null }>('SELECT model, degraded_since FROM model_health'),
    ]);
    const priceByModel = new Map(prices.rows.map(row => [row.model, formatUnits(BigInt(row.multiplier))]));
    const degraded = new Set(health.rows.filter(row => row.degraded_since).map(row => row.model));
    const items = await Promise.all([...routes].map(async ([id, route]) => ({
      id, tier: route.tier, multiplier: priceByModel.get(id) ?? null,
      status: !priceByModel.has(id) ? 'unavailable' : degraded.has(id) ? 'degraded' : 'available',
      ...await ctx.overhead.get(id),
    })));
    const order = ['regular', 'premium', 'unrestricted'];
    items.sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier) || a.id.localeCompare(b.id));
    return { items };
  });
}
