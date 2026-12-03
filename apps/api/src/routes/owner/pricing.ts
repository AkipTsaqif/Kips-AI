import type { FastifyInstance } from 'fastify';
import { formatUnits, parseUnits, tokenCharge } from '../../billing/fixed.js';
import type { AppContext } from '../../context.js';

export function registerOwnerPricing(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/owner/prices', { preHandler: ctx.requireOwner }, async () => {
    const result = await ctx.database.query('SELECT version, model, multiplier, owner_id, effective_at FROM billing_price ORDER BY version DESC');
    return result.rows.map(row => ({ version: row.version as string, model: row.model as string, multiplier: formatUnits(BigInt(row.multiplier)), ownerAccountId: row.owner_id as string, effectiveAt: row.effective_at as Date }));
  });
  app.post<{ Body: { model: string; multiplier: string } }>('/api/owner/prices', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: { body: { type: 'object', additionalProperties: false, required: ['model', 'multiplier'], properties: { model: { type: 'string' }, multiplier: { type: 'string', maxLength: 32 } } } },
  }, async (request, reply) => {
    const route = (await ctx.modelRoute()).get(request.body.model);
    if (!route) return reply.code(400).send({ error: 'Unsupported model' });
    let multiplier: bigint;
    try {
      multiplier = parseUnits(request.body.multiplier);
      tokenCharge(route.inputBound, route.outputBound, multiplier);
    } catch { return reply.code(400).send({ error: 'Invalid multiplier' }); }
    const price = await ctx.billing.setPrice(request.body.model, multiplier, ctx.options.ownerAccountId!);
    return reply.code(201).send({ version: price.version.toString(), effectiveAt: price.effectiveAt });
  });
}
