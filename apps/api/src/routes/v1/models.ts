import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context.js';

export function registerModels(app: FastifyInstance, ctx: AppContext) {
  app.get('/v1/models', { preHandler: ctx.authorizeKey }, async () => {
    const route = await ctx.modelRoute();
    return { object: 'list', data: await Promise.all([...route.keys()].map(async id => { const overhead = await ctx.overhead.get(id); return { id, object: 'model', created: 0, owned_by: 'kips', kips: { input_overhead_tokens: overhead.inputOverheadTokens, stream_input_overhead_tokens: overhead.streamInputOverheadTokens } }; })) };
  });
}
