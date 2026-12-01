import Fastify from 'fastify';
import type { Auth } from './auth/auth.js';
import { createKeyStore } from './keys/keys.js';
import type { Pool } from 'pg';
import { fixtureStream, models, pieces, usage } from './fixture.js';

type CompletionRequest = {
  model: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
};

export function createApp(options: { auth: Auth; database: Pool; baseURL: string; streamSource?: () => AsyncGenerator<string> }) {
  const { auth, database, baseURL, streamSource = fixtureStream } = options;
  const keys = createKeyStore(database);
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
    const base = { id: 'chatcmpl-fixture', created: 0, model };
    if (!stream) return { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: pieces.join(''), refusal: null }, finish_reason: 'stop' }], usage };

    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const send = (data: unknown) => reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    try {
      const includeUsage = stream_options?.include_usage === true;
      let first = true;
      for await (const content of streamSource()) {
        if (reply.raw.destroyed) return;
        send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(first ? { role: 'assistant' } : {}), content }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
        first = false;
      }
      if (first) send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
      send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], ...(includeUsage ? { usage: null } : {}) });
      if (includeUsage) send({ ...base, object: 'chat.completion.chunk', choices: [], usage });
      reply.raw.end('data: [DONE]\n\n');
    } catch (error) {
      request.log.error(error);
      reply.raw.destroy();
    }
  });
  return app;
}
