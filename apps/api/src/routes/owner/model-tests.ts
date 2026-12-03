import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { pieces, usage } from '../../fixture.js';
import type { AppContext } from '../../context.js';

export function registerOwnerModelTests(app: FastifyInstance, ctx: AppContext) {
  // Owner model test: one short call straight to the tier's OmniRoute connection.
  // No customer balance, reservation or ledger row is touched; every attempt is logged.
  const OWNER_TEST_MAX_TOKENS = 64;
  app.post<{ Body: { model: string; prompt?: string } }>('/api/owner/model-tests', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: { body: { type: 'object', additionalProperties: false, required: ['model'], properties: { model: { type: 'string', minLength: 1, maxLength: 300 }, prompt: { type: 'string', minLength: 1, maxLength: 2000 } } } },
  }, async (request, reply) => {
    const route = (await ctx.modelRoute()).get(request.body.model);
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
    await ctx.database.query(
      'INSERT INTO owner_model_test (id, owner_id, tier, model, ok, latency_ms, input_tokens, output_tokens, finish_reason, error, reply_preview) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [id, ctx.options.ownerAccountId!, route.tier, request.body.model, outcome.ok, latencyMs, outcome.ok ? outcome.inputTokens : null, outcome.ok ? outcome.outputTokens : null, outcome.ok ? outcome.finishReason : null, outcome.ok ? null : outcome.error.slice(0, 500), preview],
    );
    return { id, tier: route.tier, model: request.body.model, latencyMs, ...(outcome.ok ? { ok: true, reply: outcome.content, inputTokens: outcome.inputTokens, outputTokens: outcome.outputTokens, finishReason: outcome.finishReason } : { ok: false, error: outcome.error }) };
  });
  app.get('/api/owner/model-tests', { preHandler: ctx.requireOwner }, async () => {
    const rows = await ctx.database.query('SELECT * FROM owner_model_test ORDER BY created_at DESC, id DESC LIMIT 50');
    return { items: rows.rows.map(row => ({ id: row.id, tier: row.tier, model: row.model, ok: row.ok, latencyMs: row.latency_ms, inputTokens: row.input_tokens, outputTokens: row.output_tokens, finishReason: row.finish_reason, error: row.error, replyPreview: row.reply_preview, createdAt: (row.created_at as Date).toISOString() })) };
  });
}
