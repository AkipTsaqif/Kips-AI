import type { FastifyInstance, RouteHandlerMethod, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';

export function registerAuth(app: FastifyInstance, ctx: AppContext) {
  const handleAuth = (path: string | ((request: FastifyRequest) => string)): RouteHandlerMethod => async (request, reply) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined && name !== 'host' && name !== 'content-length') headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    let body: string | undefined;
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.body !== undefined) {
      body = typeof request.body === 'string' ? request.body : JSON.stringify(request.body);
    }
    const target = new URL(typeof path === 'string' ? path : path(request), ctx.baseURL);
    target.search = new URL(request.url, ctx.baseURL).search;
    let response: Response;
    try { response = await ctx.auth.handler(new Request(target, { method: request.method, headers, body })); }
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
  app.post('/api/auth/link-social', { preHandler: [ctx.requireOrigin, ctx.requireVerifiedSession] }, handleAuth('/api/auth/link-social'));
}
