import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';
import { createKeyManager, type KeyChanges, type KeyLimit } from '../keys/manage.js';

function parseChanges(body: unknown): KeyChanges | null {
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) return null;
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => !['name', 'allowedModels', 'limits'].includes(k))) return null;
  const changes: KeyChanges = {};
  if ('name' in input) {
    if (typeof input.name !== 'string' || input.name.trim().length < 1 || input.name.trim().length > 60) return null;
    changes.name = input.name.trim();
  }
  if ('allowedModels' in input) {
    if (input.allowedModels !== null && (!Array.isArray(input.allowedModels) || input.allowedModels.length < 1 || input.allowedModels.length > 100 || input.allowedModels.some(m => typeof m !== 'string' || m.length < 1 || m.length > 300))) return null;
    changes.allowedModels = input.allowedModels as string[] | null;
  }
  if ('limits' in input) {
    if (!Array.isArray(input.limits) || input.limits.length > 3) return null;
    const seen = new Set<string>();
    for (const item of input.limits) {
      if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(k => !['tier', 'tokens', 'period'].includes(k)) || !['regular', 'premium', 'unrestricted'].includes(item.tier) || !Number.isSafeInteger(item.tokens) || item.tokens < 1 || item.tokens > 1_000_000_000_000 || !['daily', 'weekly', 'monthly', 'lifetime'].includes(item.period) || seen.has(item.tier)) return null;
      seen.add(item.tier);
    }
    changes.limits = input.limits as KeyLimit[];
  }
  return changes;
}

export function registerKeys(app: FastifyInstance, ctx: AppContext) {
  const manager = createKeyManager(ctx.database);
  app.get('/api/keys', async (request, reply) => {
    const user = await ctx.session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return manager.list(user.user.id);
  });
  app.post('/api/keys', { preHandler: ctx.requireOrigin }, async (request, reply) => {
    const user = await ctx.session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    const models = await ctx.modelRoute();
    const changes = parseChanges(request.body);
    if (!changes || (changes.allowedModels && changes.allowedModels.some(model => !models.has(model)))) return reply.code(400).send({ error: 'Invalid key settings' });
    try { return reply.code(201).send(await manager.create(user.user.id, changes)); }
    catch (error) {
      if ((error as { constraint?: string }).constraint === 'api_key_user_name') return reply.code(409).send({ error: 'name_taken' });
      throw error;
    }
  });
  app.patch<{ Params: { id: string } }>('/api/keys/:id', { preHandler: ctx.requireOrigin }, async (request, reply) => {
    const user = await ctx.session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    const models = await ctx.modelRoute();
    const changes = parseChanges(request.body);
    if (!changes || (changes.allowedModels && changes.allowedModels.some(model => !models.has(model)))) return reply.code(400).send({ error: 'Invalid key settings' });
    try {
      return await manager.update(user.user.id, request.params.id, changes) ? reply.code(204).send() : reply.code(404).send({ error: 'Not found' });
    } catch (error) {
      if ((error as { constraint?: string }).constraint === 'api_key_user_name') return reply.code(409).send({ error: 'name_taken' });
      throw error;
    }
  });
  app.delete<{ Params: { id: string } }>('/api/keys/:id', { preHandler: ctx.requireOrigin }, async (request, reply) => {
    const user = await ctx.session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return (await ctx.keys.revoke(user.user.id, request.params.id)) ? reply.code(204).send() : reply.code(404).send({ error: 'Not found' });
  });
}
