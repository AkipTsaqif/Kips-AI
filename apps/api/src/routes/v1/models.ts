import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context.js';

export function registerModels(app: FastifyInstance, ctx: AppContext) {
  app.get('/v1/models', { preHandler: ctx.authorizeKey }, async () => {
    const route = await ctx.modelRoute();
    return { object: 'list', data: [...route.keys()].map(id => ({ id, object: 'model', created: 0, owned_by: 'kips' })) };
  });
}
