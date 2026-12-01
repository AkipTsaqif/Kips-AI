import Fastify from 'fastify';
import type { Auth } from './auth/auth.js';
import { createKeyStore } from './keys/keys.js';
import type { Pool } from 'pg';
import { fixtureStream, models, pieces, usage } from './fixture.js';
import { randomUUID } from 'node:crypto';
import { createBillingStore } from './billing/store.js';
import { formatUnits, parseUnits, tokenCharge } from './billing/fixed.js';

// Bounds are verified for the deterministic fixture only.
const fixtureInputBound = 3n;
const fixtureOutputBound = 2n;

type CompletionRequest = {
  model: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
};

export function createApp(options: { auth: Auth; database: Pool; baseURL: string; ownerAccountId?: string; streamSource?: (outputCap: number) => AsyncGenerator<string> }) {
  const { auth, database, baseURL, streamSource = fixtureStream } = options;
  const keys = createKeyStore(database);
  const billing = createBillingStore(database);
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  const handleAuth = (path: string | ((request: import('fastify').FastifyRequest) => string)): import('fastify').RouteHandlerMethod => async (request, reply) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined && name !== 'host' && name !== 'content-length') headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    let body: string | undefined;
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.body !== undefined) {
      body = typeof request.body === 'string' ? request.body : JSON.stringify(request.body);
    }
    const target = new URL(typeof path === 'string' ? path : path(request), baseURL);
    target.search = new URL(request.url, baseURL).search;
    let response: Response;
    try { response = await auth.handler(new Request(target, { method: request.method, headers, body })); }
    catch { return reply.code(500).send({ error: 'Internal Server Error' }); }
    response.headers.forEach((value, name) => { if (name !== 'set-cookie') reply.header(name, value); });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) reply.header('set-cookie', cookies);
    return reply.code(response.status).send(Buffer.from(await response.arrayBuffer()));
  };
  for (const path of ['/sign-up/email', '/sign-in/email', '/sign-in/social', '/sign-out', '/request-password-reset', '/reset-password', '/send-verification-email']) {
    app.post(`/api/auth${path}`, handleAuth(`/api/auth${path}`));
  }
  for (const path of ['/get-session', '/verify-email', '/callback/google']) {
    app.get(`/api/auth${path}`, handleAuth(`/api/auth${path}`));
  }
  app.get('/api/auth/reset-password/:token', handleAuth((request) => `/api/auth/reset-password/${encodeURIComponent((request.params as { token: string }).token)}`));
  app.post('/api/auth/link-social', { preHandler: [requireOrigin, requireVerifiedSession] }, handleAuth('/api/auth/link-social'));
  async function authorizeKey(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
    const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? '');
    if (!match || !await keys.authenticate(match[1])) return reply.code(401).send({ error: { message: 'Invalid API key', type: 'authentication_error' } });
  }
  async function requireOrigin(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
    if (request.headers.origin !== baseURL) return reply.code(403).send({ error: 'Invalid origin' });
  }
  async function session(request: import('fastify').FastifyRequest) {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    try { return await auth.api.getSession({ headers, query: { disableRefresh: true } }); }
    catch { throw new Error('Session lookup failed'); }
  }
  async function requireVerifiedSession(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
    const current = await session(request);
    if (!current?.user.emailVerified) return reply.code(401).send({ error: 'Verified session required' });
  }
  async function requireOwner(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
    const current = await session(request);
    if (!current?.user.emailVerified) return reply.code(401).send({ error: 'Verified session required' });
    if (!options.ownerAccountId || current.user.id !== options.ownerAccountId) return reply.code(403).send({ error: 'Owner required' });
  }
  app.get('/api/owner/prices', { preHandler: requireOwner }, async () => {
    const result = await database.query('SELECT version, model, multiplier, owner_id, effective_at FROM billing_price ORDER BY version DESC');
    return result.rows.map(row => ({ version: row.version as string, model: row.model as string, multiplier: formatUnits(BigInt(row.multiplier)), ownerAccountId: row.owner_id as string, effectiveAt: row.effective_at as Date }));
  });
  app.post<{ Body: { model: string; multiplier: string } }>('/api/owner/prices', {
    preHandler: [requireOrigin, requireOwner],
    schema: { body: { type: 'object', additionalProperties: false, required: ['model', 'multiplier'], properties: { model: { type: 'string' }, multiplier: { type: 'string', maxLength: 32 } } } },
  }, async (request, reply) => {
    if (!models.some(model => model.enabled && model.id === request.body.model)) return reply.code(400).send({ error: 'Unsupported model' });
    let multiplier: bigint;
    try {
      multiplier = parseUnits(request.body.multiplier);
      tokenCharge(fixtureInputBound, fixtureOutputBound, multiplier);
    } catch { return reply.code(400).send({ error: 'Invalid multiplier' }); }
    const price = await billing.setPrice(request.body.model, multiplier, options.ownerAccountId!);
    return reply.code(201).send({ version: price.version.toString(), effectiveAt: price.effectiveAt });
  });
  app.get('/api/keys', async (request, reply) => {
    const user = await session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return keys.list(user.user.id);
  });
  app.post('/api/keys', { preHandler: requireOrigin }, async (request, reply) => {
    const user = await session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return reply.code(201).send(await keys.create(user.user.id));
  });
  app.delete<{ Params: { id: string } }>('/api/keys/:id', { preHandler: requireOrigin }, async (request, reply) => {
    const user = await session(request);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    return (await keys.revoke(user.user.id, request.params.id)) ? reply.code(204).send() : reply.code(404).send({ error: 'Not found' });
  });
  app.get('/v1/models', { preHandler: authorizeKey }, async () => ({
    object: 'list',
    data: models.filter((model) => model.enabled).map(({ id }) => ({ id, object: 'model', created: 0, owned_by: 'fixture' })),
  }));
  app.post<{ Body: CompletionRequest }>('/v1/chat/completions', {
    preHandler: authorizeKey,
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['model', 'messages'],
        properties: {
          model: { type: 'string', minLength: 1 },
          messages: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['role', 'content'], properties: { role: { type: 'string', enum: ['system', 'user', 'assistant'] }, content: { type: 'string' } } } },
          stream: { type: 'boolean' },
          stream_options: { type: 'object', additionalProperties: false, properties: { include_usage: { type: 'boolean' } } },
        },
      },
    },
  }, async (request, reply) => {
    const { model, stream, stream_options } = request.body;
    if (!models.some((item) => item.enabled && item.id === model)) {
      return reply.code(404).send({ error: { message: 'Model not found', type: 'invalid_request_error', code: 'model_not_found' } });
    }
    if (stream_options && !stream) {
      return reply.code(400).send({ error: { message: 'stream_options requires streaming', type: 'invalid_request_error' } });
    }
    // This bound and constant usage apply only to the deterministic local fixture.
    // Bound the request shape rather than claiming a production tokenizer bound.
    if (request.body.messages.length > 16 || request.body.messages.some(message => Buffer.byteLength(message.content, 'utf8') > 4096)) {
      return reply.code(400).send({ error: { message: 'Fixture input exceeds bound', type: 'invalid_request_error' } });
    }
    const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? '');
    const accountId = match && await keys.authenticate(match[1]);
    if (!accountId) return reply.code(401).send({ error: { message: 'Invalid API key', type: 'authentication_error' } });
    const reservationId = randomUUID();
    let disconnected = reply.raw.destroyed;
    const onClose = () => { disconnected = true; };
    reply.raw.once('close', onClose);
    try {
      await billing.reserve({ id: reservationId, accountId, model, inputBound: fixtureInputBound, outputBound: fixtureOutputBound });
    } catch (error) {
      reply.raw.off('close', onClose);
      if (error instanceof Error && error.message === 'Charge overflow') return reply.code(503).send({ error: { message: 'Model price is not representable', type: 'model_unavailable' } });
      if (error instanceof Error && error.message === 'Insufficient balance') return reply.code(402).send({ error: { message: 'Insufficient balance', type: 'insufficient_balance', code: 'insufficient_balance' } });
      if (error instanceof Error && error.message === 'Price not found') return reply.code(503).send({ error: { message: 'Model has no price', type: 'model_unavailable' } });
      throw error;
    }
    reply.raw.off('close', onClose);
    if (disconnected || reply.raw.destroyed) {
      await billing.release(reservationId, accountId);
      return reply;
    }
    const base = { id: 'chatcmpl-fixture', created: 0, model };
    if (!stream) {
      if (usage.prompt_tokens !== 3 || usage.completion_tokens !== 2 || usage.total_tokens !== 5 || pieces.length !== 2) {
        await billing.release(reservationId, accountId);
        throw new Error('Invalid fixture usage');
      }
      await billing.settle(reservationId, accountId, 3n, 2n);
      return { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: pieces.join(''), refusal: null }, finish_reason: 'stop' }], usage };
    }

    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const send = (data: unknown) => reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    let settled = false;
    try {
      const includeUsage = stream_options?.include_usage === true;
      let first = true;
      let output = '';
      for await (const content of streamSource(2)) {
        if (reply.raw.destroyed) throw new Error('Client disconnected');
        output += content;
        if (output.length > pieces.join('').length || !pieces.join('').startsWith(output)) throw new Error('Fixture output exceeds verified bound');
        send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(first ? { role: 'assistant' } : {}), content }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
        first = false;
      }
      if (reply.raw.destroyed) throw new Error('Client disconnected');
      if (output !== pieces.join('')) throw new Error('Incomplete fixture output');
      await billing.settle(reservationId, accountId, 3n, 2n);
      settled = true;
      if (first) send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
      send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], ...(includeUsage ? { usage: null } : {}) });
      if (includeUsage) send({ ...base, object: 'chat.completion.chunk', choices: [], usage });
      reply.raw.end('data: [DONE]\n\n');
    } catch (error) {
      if (!settled) try { await billing.release(reservationId, accountId); } catch (releaseError) { request.log.error(releaseError); }
      request.log.error(error);
      reply.raw.destroy();
    }
  });
  return app;
}
