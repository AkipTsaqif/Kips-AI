import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';
import { formatUnits } from '../billing/fixed.js';

/** Customer-visible models are the routes actually served by the gateway. */
export function registerCustomerModels(app: FastifyInstance, ctx: AppContext) {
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
