import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context.js';
import { handle } from '../../gateway/passthrough.js';
export function registerMessages(app: FastifyInstance, ctx: AppContext) {
  app.post('/v1/messages', (request, reply) => handle(ctx, request, reply, 'messages'));
  app.post('/v1/messages/count_tokens', (request, reply) => handle(ctx, request, reply, 'messages', 'count'));
}
