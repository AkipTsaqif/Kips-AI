import type { FastifyInstance } from 'fastify';
import { complete, completionSchema, rejectUnsupported } from './v1/chat.js';
import type { AppContext, CompletionRequest } from '../context.js';

export function registerPlayground(app: FastifyInstance, ctx: AppContext) {
  // Customer portal playground: same admission, billing and limits as the API, but the
  // account comes from the verified session (no API key in the browser). Buffered only.
  app.post<{ Body: CompletionRequest }>('/api/playground/completions', {
    bodyLimit: 20 * 1024 * 1024,
    preValidation: rejectUnsupported,
    preHandler: [ctx.requireOrigin, ctx.requireVerifiedSession],
    schema: completionSchema,
  }, async (request, reply) => {
    if (request.body.stream || request.body.stream_options) return reply.code(400).send({ error: { message: 'The playground does not stream', type: 'invalid_request_error' } });
    const current = await ctx.session(request);
    if (!current?.user.emailVerified) return reply.code(401).send({ error: { message: 'Verified session required', type: 'authentication_error' } });
    const started = Date.now();
    const result = await complete(request, reply, current.user.id, 'playground', ctx);
    if (result && typeof result === 'object' && 'object' in result) return { ...result, kips: { tier: (await ctx.modelRoute()).get(request.body.model)?.tier ?? null, latencyMs: Date.now() - started } };
    return result;
  });
}
