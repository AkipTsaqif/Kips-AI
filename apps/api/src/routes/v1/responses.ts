import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context.js';
import { handle } from '../../gateway/passthrough.js';
export function registerResponses(app: FastifyInstance, ctx: AppContext) {
  app.post('/v1/responses', (request, reply) => handle(ctx, request, reply, 'responses'));
  app.get('/v1/responses/:id', (request, reply) => handle(ctx, request, reply, 'responses', 'get'));
  app.delete('/v1/responses/:id', (request, reply) => handle(ctx, request, reply, 'responses', 'delete'));
}
