import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fixtureStream, pieces, usage } from '../../fixture.js';
import type { OmniRouteMessage, OmniRouteStreamEvent, OmniRouteUsage } from '../../gateway/omniroute.js';
import type { AppContext, CompletionRequest } from '../../context.js';

export const completionSchema = {
  body: {
    type: 'object', additionalProperties: false, required: ['model', 'messages'],
    properties: {
      model: { type: 'string', minLength: 1 },
      messages: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['role', 'content'], properties: { role: { type: 'string', enum: ['system', 'user', 'assistant'] }, content: { type: 'string' } } } },
      stream: { type: 'boolean' },
      stream_options: { type: 'object', additionalProperties: false, properties: { include_usage: { type: 'boolean' } } },
    },
  },
} as const;

const upstreamCleanupTimeoutMs = 250;

export async function complete(request: FastifyRequest<{ Body: CompletionRequest }>, reply: FastifyReply, accountId: string, source: 'api' | 'playground', ctx: AppContext) {
  const { model, stream, stream_options } = request.body;
  const route = (await ctx.modelRoute()).get(model);
  if (!route) {
    return reply.code(404).send({ error: { message: 'Model not found', type: 'invalid_request_error', code: 'model_not_found' } });
  }
  const omniAdapter = route.adapter;
  const { inputBound, outputBound } = route;
  if (stream_options && !stream) {
    return reply.code(400).send({ error: { message: 'stream_options requires streaming', type: 'invalid_request_error' } });
  }
  // This bound and constant usage apply only to the deterministic local fixture.
  // Bound the request shape rather than claiming a production tokenizer bound.
  if (!omniAdapter && (request.body.messages.length > 16 || request.body.messages.some(message => Buffer.byteLength(message.content, 'utf8') > 4096))) {
    return reply.code(400).send({ error: { message: 'Fixture input exceeds bound', type: 'invalid_request_error' } });
  }
  if (!ctx.fenceAlive()) return reply.code(503).send({ error: { message: 'Gateway unavailable', type: 'server_error' } });
  const admission = ctx.limiter.admit(accountId);
  if (!admission.accepted) return reply.header('Retry-After', admission.retryAfter).code(429).send({ error: { message: 'Gateway limit exceeded', type: 'rate_limit_error', code: admission.code } });
  const reservationId = randomUUID();
  let disconnected = reply.raw.destroyed;
  const controller = new AbortController();
  ctx.activeControllers.add(controller);
  const onClose = () => { disconnected = true; controller.abort(); };
  reply.raw.once('close', onClose);
  try {
    await ctx.billing.reserve({ id: reservationId, accountId, model, inputBound, outputBound, tier: route.tier, source });
  } catch (error) {
    reply.raw.off('close', onClose);
    admission.release(); ctx.activeControllers.delete(controller);
    if (error instanceof Error && error.message === 'Charge overflow') return reply.code(503).send({ error: { message: 'Model price is not representable', type: 'model_unavailable' } });
    if (error instanceof Error && error.message === 'Insufficient balance') return reply.code(402).send({ error: { message: 'Insufficient balance', type: 'insufficient_balance', code: 'insufficient_balance' } });
    if (error instanceof Error && error.message === 'Price not found') return reply.code(503).send({ error: { message: 'Model has no price', type: 'model_unavailable' } });
    throw error;
  }
  if (disconnected || reply.raw.destroyed || controller.signal.aborted || !ctx.fenceAlive()) {
    if (ctx.fenceAlive()) await ctx.billing.release(reservationId, accountId);
    admission.release(); ctx.activeControllers.delete(controller);
    reply.raw.off('close', onClose);
    return reply;
  }
  const base = { id: omniAdapter ? `chatcmpl-kips-${reservationId}` : 'chatcmpl-fixture', created: 0, model };
  const validatedFixtureUsage = () => {
    const final = ctx.options.finalUsage ? ctx.options.finalUsage() : usage;
    if (!final || !Number.isSafeInteger(final.prompt_tokens) || !Number.isSafeInteger(final.completion_tokens) || final.prompt_tokens < 0 || final.completion_tokens < 0 || final.prompt_tokens > Number(inputBound) || final.completion_tokens > Number(outputBound) || final.total_tokens !== final.prompt_tokens + final.completion_tokens) throw new Error('Invalid fixture usage');
    return final;
  };
  const validatedOmniUsage = (final: OmniRouteUsage) => {
    if (!Number.isSafeInteger(final.prompt_tokens) || !Number.isSafeInteger(final.completion_tokens) || !Number.isSafeInteger(final.total_tokens) || final.prompt_tokens < 0 || final.completion_tokens < 0 || final.prompt_tokens > Number(inputBound) || final.completion_tokens > Number(outputBound) || final.total_tokens !== final.prompt_tokens + final.completion_tokens) throw new Error('Invalid OmniRoute usage');
    return final;
  };
  if (!stream) {
    let final: OmniRouteUsage | typeof usage;
    let content: string;
    let finishReason: 'stop' | 'length';
    try {
      if (omniAdapter) {
        const result = await omniAdapter.complete({ messages: request.body.messages as OmniRouteMessage[], model }, controller.signal);
        final = validatedOmniUsage(result.usage);
        content = result.content;
        finishReason = result.finishReason;
      } else {
        final = validatedFixtureUsage();
        content = pieces.join('');
        finishReason = 'stop';
      }
      if (controller.signal.aborted || !ctx.fenceAlive()) throw new Error('Gateway unavailable');
      await ctx.billing.settle(reservationId, accountId, BigInt(final.prompt_tokens), BigInt(final.completion_tokens), controller.signal);
    } catch (error) {
      if (ctx.fenceAlive()) await ctx.billing.release(reservationId, accountId, controller.signal.aborted ? 'interrupted' : 'failed');
      throw error;
    } finally { admission.release(); ctx.activeControllers.delete(controller); reply.raw.off('close', onClose); }
    return { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content, refusal: null }, finish_reason: finishReason }], usage: final };
  }

  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const send = (data: unknown) => reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
  let settled = false;
  let iterator: AsyncGenerator<string | OmniRouteStreamEvent> | undefined;
  try {
    const includeUsage = stream_options?.include_usage === true;
    let first = true;
    let output = '';
    let final: OmniRouteUsage | typeof usage | undefined;
    let finishReason: 'stop' | 'length' = 'stop';
    if (controller.signal.aborted || !ctx.fenceAlive()) throw new Error('Gateway unavailable');
    iterator = (omniAdapter
      ? omniAdapter.stream({ messages: request.body.messages as OmniRouteMessage[], model }, controller.signal)
      : (ctx.options.streamSource ?? fixtureStream)(Number(outputBound), controller.signal)) as AsyncGenerator<string | OmniRouteStreamEvent>;
    const aborted = new Promise<never>((_, reject) => {
      if (controller.signal.aborted) reject(new Error('Client disconnected'));
      else controller.signal.addEventListener('abort', () => reject(new Error('Client disconnected')), { once: true });
    });
    let completed = false;
    while (true) {
      if (controller.signal.aborted || !ctx.fenceAlive()) throw new Error('Gateway unavailable');
      const next = await Promise.race([iterator.next(), aborted]);
      if (next.done) break;
      if (reply.raw.destroyed) throw new Error('Client disconnected');
      if (omniAdapter) {
        const event = next.value as OmniRouteStreamEvent;
        if (event.type === 'complete') {
          if (completed) throw new Error('Duplicate OmniRoute completion');
          completed = true;
          final = validatedOmniUsage(event.usage);
          finishReason = event.finishReason;
          continue;
        }
        if (completed) throw new Error('OmniRoute data followed completion');
        if (event.role !== undefined || event.content !== undefined) {
          send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(event.role !== undefined ? { role: event.role } : {}), ...(event.content !== undefined ? { content: event.content } : {}) }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
          first = false;
        }
        continue;
      }
      const content = next.value as string;
      output += content;
      if (output.length > pieces.join('').length || !pieces.join('').startsWith(output)) throw new Error('Fixture output exceeds verified bound');
      send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(first ? { role: 'assistant' } : {}), content }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
      first = false;
    }
    if (reply.raw.destroyed) throw new Error('Client disconnected');
    if (omniAdapter) {
      if (!completed || !final) throw new Error('Incomplete OmniRoute output');
    } else {
      if (output !== pieces.join('')) throw new Error('Incomplete fixture output');
      final = validatedFixtureUsage();
    }
    if (controller.signal.aborted || !ctx.fenceAlive()) throw new Error('Gateway unavailable');
    await ctx.billing.settle(reservationId, accountId, BigInt(final.prompt_tokens), BigInt(final.completion_tokens), controller.signal);
    settled = true;
    if (first) send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
    send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finishReason }], ...(includeUsage ? { usage: null } : {}) });
    if (includeUsage) send({ ...base, object: 'chat.completion.chunk', choices: [], usage: final });
    reply.raw.end('data: [DONE]\n\n');
  } catch (error) {
    if (!settled && ctx.fenceAlive()) try { await ctx.billing.release(reservationId, accountId, controller.signal.aborted ? 'interrupted' : 'failed'); } catch { /* do not log billing or request data */ }
    reply.raw.destroy();
  } finally {
    controller.abort();
    if (iterator) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = Promise.resolve()
        .then(() => iterator!.return(undefined))
        .then(() => 'stopped' as const, () => 'failed' as const);
      const deadline = new Promise<'timed_out'>(resolve => { timer = setTimeout(() => resolve('timed_out'), upstreamCleanupTimeoutMs); });
      const result = await Promise.race([cleanup, deadline]);
      if (timer) clearTimeout(timer);
      // Cancellation cleanup is intentionally bounded; do not log adapter or
      // request details, and do not claim that a stuck upstream stopped.
      void result;
    }
    admission.release(); ctx.activeControllers.delete(controller); reply.raw.off('close', onClose);
  }
}

export function registerChat(app: FastifyInstance, ctx: AppContext) {
  app.post<{ Body: CompletionRequest }>('/v1/chat/completions', {
    preHandler: ctx.authorizeKey,
    schema: completionSchema,
  }, async (request, reply) => {
    const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? '');
    const accountId = match && await ctx.keys.authenticate(match[1]);
    if (!accountId) return reply.code(401).send({ error: { message: 'Invalid API key', type: 'authentication_error' } });
    return complete(request, reply, accountId, 'api', ctx);
  });
}
