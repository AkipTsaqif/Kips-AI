import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';

export function registerKeys(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/keys', async (request, reply) => {
    const user = await ctx.session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return ctx.keys.list(user.user.id);
  });
  app.post('/api/keys', { preHandler: ctx.requireOrigin }, async (request, reply) => {
    const user = await ctx.session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return reply.code(201).send(await ctx.keys.create(user.user.id));
  });
  app.delete<{ Params: { id: string } }>('/api/keys/:id', { preHandler: ctx.requireOrigin }, async (request, reply) => {
    const user = await ctx.session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return (await ctx.keys.revoke(user.user.id, request.params.id)) ? reply.code(204).send() : reply.code(404).send({ error: 'Not found' });
  });
}
