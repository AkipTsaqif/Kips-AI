import type { FastifyInstance } from 'fastify';
import { parseMerchantQris } from '../../payments/shopeepay.js';
import type { AppContext } from '../../context.js';

export function registerOwnerMerchant(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/owner/merchant-qris', { preHandler: ctx.requireOwner }, async () => {
    const result = await ctx.database.query('SELECT * FROM payment_merchant_qris ORDER BY version DESC');
    const history = result.rows.map(row => ({ version: row.version as string, merchantName: row.merchant_name as string,
      merchantCity: parseMerchantQris(row.payload).merchantCity, ownerAccountId: row.owner_id as string, effectiveAt: row.effective_at as Date }));
    return { current: history[0] ? { ...history[0], payload: result.rows[0].payload as string } : null,
      usingDemo: !history.length && ctx.options.payments?.manualShopeePay?.demo === true, history };
  });
  app.post<{ Body: { payload: string } }>('/api/owner/merchant-qris', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: { body: { type: 'object', additionalProperties: false, required: ['payload'], properties: { payload: { type: 'string', maxLength: 512 } } } },
  }, async (request, reply) => {
    let parsed: ReturnType<typeof parseMerchantQris>;
    try { parsed = parseMerchantQris(request.body.payload); }
    catch (error) { return reply.code(400).send({ error: `Invalid QRIS: ${error instanceof Error ? error.message : 'invalid payload'}` }); }
    const result = await ctx.database.query('INSERT INTO payment_merchant_qris (payload, merchant_name, owner_id) VALUES ($1,$2,$3) RETURNING version,effective_at', [parsed.normalizedPayload, parsed.merchantName, ctx.options.ownerAccountId!]);
    return reply.code(201).send({ version: result.rows[0].version, merchantName: parsed.merchantName, effectiveAt: result.rows[0].effective_at });
  });
}
