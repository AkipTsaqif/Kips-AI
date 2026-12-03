import type { FastifyInstance } from 'fastify';
import { defaultTopupRate } from '../../payments/routes.js';
import type { Tier } from '../../gateway/upstream.js';
import type { AppContext } from '../../context.js';

export function registerOwnerTopup(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/owner/topup-rate', { preHandler: ctx.requireOwner }, async () => {
    const result = await ctx.database.query('SELECT * FROM payment_topup_rate ORDER BY version DESC');
    const tiers = Object.fromEntries((['regular', 'premium', 'unrestricted'] as const).map(tier => {
      const history = result.rows.filter(row => row.tier === tier).map(row => ({ version: row.version as string, idrPerMillionTokens: Number(row.idr_per_million_tokens), ownerAccountId: row.owner_id as string, effectiveAt: row.effective_at as Date }));
      return [tier, { current: history[0] ?? null, history }];
    }));
    return { tiers, ...tiers.regular, defaultIdrPerMillionTokens: ctx.options.payments ? defaultTopupRate(ctx.options.payments.creditsPerIdr) : null };
  });
  app.post<{ Body: { tier: Tier; idrPerMillionTokens: number } }>('/api/owner/topup-rate', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: { body: { type: 'object', additionalProperties: false, required: ['tier', 'idrPerMillionTokens'], properties: { tier: ctx.tierSchema, idrPerMillionTokens: { type: 'integer', minimum: 1, maximum: 1000000000 } } } },
  }, async (request, reply) => {
    const result = await ctx.database.query('INSERT INTO payment_topup_rate (idr_per_million_tokens,owner_id,tier) VALUES ($1,$2,$3) RETURNING version,effective_at', [request.body.idrPerMillionTokens, ctx.options.ownerAccountId!, request.body.tier]);
    return reply.code(201).send({ version: result.rows[0].version, effectiveAt: result.rows[0].effective_at });
  });
}
