import type { FastifyInstance, FastifyReply } from 'fastify';
import { UpstreamError, type Tier } from '../../gateway/upstream.js';
import { TIERS } from '../../gateway/upstream.js';
import type { AppContext } from '../../context.js';
import { publicModelName } from '../../gateway/model-names.js';

export function registerOwnerUpstreams(app: FastifyInstance, ctx: AppContext) {
  const upstreamError = (reply: FastifyReply, error: unknown) => {
    if (error instanceof UpstreamError) return reply.code(error.code === 'not_configured' ? 404 : error.code === 'invalid_settings' ? 400 : 502).send({ error: error.message, code: error.code });
    throw error;
  };
  app.get('/api/owner/upstreams', { preHandler: ctx.requireOwner }, async () => {
    if (!ctx.upstreams) return { available: false, envOverride: Boolean(ctx.omniRoute), customerTier: 'regular', tiers: [], duplicates: [] };
    const tiers = await Promise.all(TIERS.map(async tier => ({ tier, connection: await ctx.upstreams!.status(tier) })));
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { tier, connection } of tiers) for (const upstreamId of connection?.models ?? []) { const model = publicModelName(tier, upstreamId); if (seen.has(model)) duplicates.add(model); else seen.add(model); }
    const publicTiers = tiers.map(({ tier, connection }) => ({ tier, connection: connection && { ...connection, modelNames: connection.models.map(upstreamId => ({ upstreamId, publicName: publicModelName(tier, upstreamId) })) } }));
    return { available: true, envOverride: Boolean(ctx.omniRoute), customerTier: 'regular', tiers: publicTiers, duplicates: [...duplicates].sort() };
  });
  app.put<{ Params: { tier: Tier }; Body: {
    baseURL: string;
    apiKey?: string;
    allowInsecureHttp?: boolean;
    inputBound: number;
    outputBound: number;
    defaultOutputHold?: number;
    timeoutFirstTokenMs?: number;
    timeoutIdleMs?: number;
    timeoutTotalMs?: number;
    trustedPrivateHttp?: boolean;
  } }>('/api/owner/upstreams/:tier', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: {
      params: { type: 'object', required: ['tier'], properties: { tier: ctx.tierSchema } },
      body: { type: 'object', additionalProperties: false, required: ['baseURL', 'inputBound', 'outputBound'], properties: {
        baseURL: { type: 'string', minLength: 1, maxLength: 512 },
        apiKey: { type: 'string', minLength: 8, maxLength: 512, pattern: '^[\\x21-\\x7e]+$' },
        allowInsecureHttp: { type: 'boolean' },
        inputBound: { type: 'integer', minimum: 1, maximum: 10000000 },
        outputBound: { type: 'integer', minimum: 1, maximum: 10000000 },
        defaultOutputHold: { type: 'integer', minimum: 1, maximum: 10000000 },
        timeoutFirstTokenMs: { type: 'integer', minimum: 1000, maximum: 900000 },
        timeoutIdleMs: { type: 'integer', minimum: 1000, maximum: 900000 },
        timeoutTotalMs: { type: 'integer', minimum: 1000, maximum: 3600000 },
        trustedPrivateHttp: { type: 'boolean' },
      } },
    },
  }, async (request, reply) => {
    if (!ctx.upstreams) return reply.code(503).send({ error: 'Set KIPS_UPSTREAM_SECRET on the server to store OmniRoute keys.', code: 'not_available' });
    try {
      const {
        baseURL,
        apiKey,
        allowInsecureHttp = false,
        inputBound: inBound,
        outputBound: outBound,
        defaultOutputHold,
        timeoutFirstTokenMs,
        timeoutIdleMs,
        timeoutTotalMs,
        trustedPrivateHttp = false,
      } = request.body;
      return await ctx.upstreams.save(request.params.tier, ctx.ownerId()!, {
        baseURL: baseURL.trim(),
        apiKey,
        allowInsecureHttp,
        inputBound: inBound,
        outputBound: outBound,
        defaultOutputHold,
        timeoutFirstTokenMs,
        timeoutIdleMs,
        timeoutTotalMs,
        trustedPrivateHttp,
      });
    } catch (error) { return upstreamError(reply, error); }
  });
  app.post<{ Params: { tier: Tier } }>('/api/owner/upstreams/:tier/refresh', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: { params: { type: 'object', required: ['tier'], properties: { tier: ctx.tierSchema } } },
  }, async (request, reply) => {
    if (!ctx.upstreams) return reply.code(503).send({ error: 'Upstream storage is not available.', code: 'not_available' });
    try { return await ctx.upstreams.refresh(request.params.tier); }
    catch (error) { return upstreamError(reply, error); }
  });
}

export function registerOwnerUpstreamDelete(app: FastifyInstance, ctx: AppContext) {
  app.delete<{ Params: { tier: Tier } }>('/api/owner/upstreams/:tier', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: { params: { type: 'object', required: ['tier'], properties: { tier: ctx.tierSchema } } },
  }, async (request, reply) => {
    if (!ctx.upstreams) return reply.code(503).send({ error: 'Upstream storage is not available.', code: 'not_available' });
    await ctx.upstreams.remove(request.params.tier);
    return reply.code(204).send();
  });
}
