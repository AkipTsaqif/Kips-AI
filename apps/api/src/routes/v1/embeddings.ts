import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context.js';
import { handle } from '../../gateway/passthrough.js';
export function registerEmbeddings(app: FastifyInstance, ctx: AppContext) {
  app.post('/v1/embeddings', (request, reply) => handle(ctx, request, reply, 'embeddings'));
}
