import type { FastifyInstance } from 'fastify';
import { formatUnits } from '../../billing/fixed.js';
import type { AppContext } from '../../context.js';

export function registerGeneration(app: FastifyInstance, ctx: AppContext) {
  const handler = async (request: import('fastify').FastifyRequest<{ Querystring: { id?: string } }>, reply: import('fastify').FastifyReply) => {
    const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? '');
    const userId = match && await ctx.keys.authenticate(match[1]);
    if (!userId) return reply.code(401).send({ error: { message: 'Invalid API key', type: 'authentication_error' } });
    const id = request.query.id?.replace(/^gen-/, '');
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return reply.code(404).send({ error: 'Generation not found' });
    const result = await ctx.database.query('SELECT * FROM billing_reservation WHERE user_id = $1 AND id = $2', [userId, id]);
    const row = result.rows[0];
    if (!row) return reply.code(404).send({ error: 'Generation not found' });
    return { data: {
      id: `gen-${row.id}`, model: row.model, created_at: row.created_at.toISOString(),
      streamed: row.streamed, cancelled: row.cancelled, latency: row.latency_ms,
      generation_time: row.latency_ms !== null && row.ttft_ms !== null ? Math.max(0, row.latency_ms - row.ttft_ms) : null,
      tokens_prompt: row.input_tokens === null ? null : Number(row.input_tokens),
      tokens_completion: row.output_tokens === null ? null : Number(row.output_tokens),
      native_tokens_cached: row.cached_tokens === null ? null : Number(row.cached_tokens),
      native_tokens_reasoning: row.reasoning_tokens === null ? null : Number(row.reasoning_tokens),
      finish_reason: row.finish_reason, native_finish_reason: row.native_finish_reason,
      total_cost: Number(formatUnits(BigInt(row.charge ?? 0))), usage_estimated: row.usage_estimated,
      tier: row.tier, origin: 'kips',
    } };
  };
  app.get<{ Querystring: { id?: string } }>('/api/v1/generation', handler);
  app.get<{ Querystring: { id?: string } }>('/v1/generation', handler);
}
