import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fixtureStream, pieces, usage as fixtureUsage } from '../../fixture.js';
import { BillingError } from '../../billing/store.js';
import { notifyAfterSettle } from '../../gateway/settle-alerts.js';
import { attributionId, GatewayError, sendGatewayError, type RequestStats, type UsageReport } from '../../gateway/contracts.js';
import { estimateChatHold, EstimateError } from '../../gateway/estimate.js';
import { createModelHealth } from '../../gateway/health.js';
import { ModelTextRewriter, sanitizeModels } from '../../gateway/model-names.js';
import { StreamText } from '../../gateway/stream-text.js';
import { completionSchema } from '../../gateway/schema/chat.js';
import { parseSse, writeSse } from '../../gateway/sse.js';
import { UpstreamClientError, type UpstreamHeaders, type UpstreamResponse } from '../../gateway/upstream-client.js';
import type { AppContext, CompletionRequest } from '../../context.js';

export { completionSchema };
const fields = new Set(Object.keys(completionSchema.body.properties));
const record = (value: unknown): Record<string, any> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : undefined;

export async function rejectUnsupported(request: FastifyRequest, reply: FastifyReply) {
  const body = record(request.body);
  if (!body) return;
  const unknown = Object.keys(body).filter(key => !fields.has(key));
  if (unknown.length) return sendGatewayError(reply, new GatewayError(400, 'invalid_request_error', `Unsupported parameter: ${unknown.join(', ')}`, 'unsupported_parameter'));
}

function usageReport(value: unknown, headers?: UpstreamHeaders): UsageReport | undefined {
  const u = record(value);
  if (!u || !Number.isSafeInteger(u.prompt_tokens) || u.prompt_tokens < 0 || !Number.isSafeInteger(u.completion_tokens) || u.completion_tokens < 0) return;
  const optional = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : null;
  const cost = headers?.upstreamCostUsd;
  return { promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens, cachedTokens: optional(record(u.prompt_tokens_details)?.cached_tokens), reasoningTokens: optional(record(u.completion_tokens_details)?.reasoning_tokens), estimated: u.estimated === true, upstreamRequestId: headers?.upstreamRequestId, upstreamProvider: headers?.upstreamProvider, upstreamCostUsd: cost && /^\d{1,10}(?:\.\d{1,10})?$/.test(cost) ? cost : null };
}

async function* abortableFixture(source: AsyncGenerator<string>, signal: AbortSignal) {
  let rejectAbort!: (error: Error) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(new Error('interrupted'));
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  try {
    while (true) {
      const next = await Promise.race([source.next(), aborted]);
      if (next.done) return;
      yield next.value;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (signal.aborted) void source.return(undefined).catch(() => {});
  }
}
async function readBytes(upstream: UpstreamResponse, max = 20 * 1024 * 1024) {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of upstream.bytes()) {
    length += chunk.byteLength;
    if (length > max) throw new GatewayError(502, 'upstream_error', 'Upstream response exceeds the size limit.', 'upstream_error');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function responseError(upstream: UpstreamResponse): Promise<GatewayError> {
  const status = upstream.response.status;
  if (status === 401 || status === 403) return new GatewayError(502, 'upstream_auth_error', 'The model provider rejected the request. Try again later.', 'upstream_auth_error');
  if (status === 408 || status === 504) return new GatewayError(504, 'timeout', 'The model provider timed out.', 'timeout');
  if (status === 429) {
    const retry = upstream.response.headers.get('retry-after');
    return new GatewayError(429, 'rate_limit_error', 'The model provider is rate limited.', 'rate_limit_exceeded', undefined, retry && /^\d+$/.test(retry) ? Number(retry) : undefined);
  }
  if ([400, 404, 413, 422].includes(status)) return new GatewayError(status, 'invalid_request_error', 'The model provider rejected the request.', status === 404 ? 'model_not_found' : status === 413 ? 'request_too_large' : 'invalid_request_error');
  return new GatewayError(502, 'upstream_error', 'The model provider could not process the request.', 'upstream_error');
}
function asGatewayError(error: unknown) {
  if (error instanceof GatewayError) return error;
  if (error instanceof UpstreamClientError && error.kind === 'timeout') return new GatewayError(504, 'timeout', 'The model provider timed out.', 'timeout');
  return new GatewayError(502, 'upstream_error', 'The model provider could not process the request.', 'upstream_error');
}

export async function complete(request: FastifyRequest<{ Body: CompletionRequest }>, reply: FastifyReply, accountId: string, source: 'api' | 'playground', ctx: AppContext, apiKeyId?: string, onUpstreamCall?: () => void) {
  const { model, stream, stream_options } = request.body;
  const route = (await ctx.modelRoute()).get(model);
  if (!route) return sendGatewayError(reply, new GatewayError(404, 'invalid_request_error', 'Model not found', 'model_not_found'));
  if (stream_options && !stream) return sendGatewayError(reply, new GatewayError(400, 'invalid_request_error', 'stream_options requires streaming'));
  let estimate;
  try {
    // The deterministic fixture predates token estimation and has artificial 3/2 bounds.
    // It retains its tiny fixed hold; real upstreams always use the estimator.
    estimate = route.upstreamClient ? estimateChatHold(request.body, { inputBound: Number(route.inputBound), outputBound: Number(route.outputBound), defaultOutputHold: route.defaultOutputHold ?? 1024 }) : { promptTokens: Number(route.inputBound), outputTokens: Number(route.outputBound) };
  } catch (error) {
    if (error instanceof EstimateError) return sendGatewayError(reply, new GatewayError(400, 'invalid_request_error', error.message, error.code, error.metadata));
    throw error;
  }
  if (!ctx.fenceAlive()) return sendGatewayError(reply, new GatewayError(503, 'server_error', 'Gateway unavailable'));
  const admission = ctx.limiter.admit(accountId);
  if (!admission.accepted) return sendGatewayError(reply, new GatewayError(429, 'rate_limit_error', 'Gateway limit exceeded', admission.code, undefined, admission.retryAfter));
  const reservationId = randomUUID(), id = `gen-${reservationId}`, started = Date.now();
  const controller = new AbortController();
  ctx.activeControllers.add(controller);
  let disconnected = reply.raw.destroyed;
  const onClose = () => { if (!reply.raw.writableEnded) { disconnected = true; controller.abort(); } };
  reply.raw.once('close', onClose);
  let reserved = false, terminal = false;
  let upstream: UpstreamResponse | undefined;
  let upstreamCalled = false, healthError: string | undefined;
  const health = createModelHealth(ctx.database, { onDegraded: ctx.onDegraded });
  let ttft: number | undefined, finishReason: string | undefined, nativeFinishReason: string | undefined;
  const stats = (errorCode?: string): RequestStats => ({ latencyMs: Date.now() - started, ttftMs: ttft, streamed: !!stream, cancelled: disconnected, finishReason, nativeFinishReason, errorCode });
  const release = async (code: string) => {
    if (reserved && !terminal && ctx.fenceAlive()) {
      await ctx.billing.releaseCall(reservationId, accountId, disconnected ? 'interrupted' : 'failed', stats(code));
      terminal = true;
    }
  };
  try {
    try {
      const overhead = await ctx.overhead.get(model);
      await ctx.billing.reserveCall({ id: reservationId, accountId, apiKeyId, model, tier: route.tier, endpoint: 'chat', source, holdInput: BigInt(estimate.promptTokens + (stream ? overhead.streamInputOverheadTokens : overhead.inputOverheadTokens)), holdOutput: BigInt(estimate.outputTokens), inputBound: route.inputBound, outputBound: route.outputBound });
      reserved = true;
    } catch (error) {
      if (error instanceof BillingError) return sendGatewayError(reply, new GatewayError(['insufficient_balance', 'negative_balance', 'key_limit_exceeded'].includes(error.code) ? 402 : 503, error.code === 'price_not_found' ? 'model_unavailable' : error.code, error.message, error.code === 'price_not_found' ? 'model_unavailable' : error.code, error.metadata));
      throw error;
    }
    if (disconnected || controller.signal.aborted || !ctx.fenceAlive()) throw new Error('interrupted');
    const secret = ctx.options.upstreamSecret;
    const attribution = secret ? attributionId(accountId, secret) : undefined;
    const body: Record<string, unknown> = { ...request.body, model: route.upstreamModel };
    delete body.user;
    if (attribution) body.user = attribution;
    for (const key of ['max_tokens', 'max_completion_tokens']) if (typeof body[key] === 'number') body[key] = Math.min(body[key] as number, Number(route.outputBound));
    if (body.max_tokens === undefined && body.max_completion_tokens === undefined) body.max_tokens = Number(route.outputBound);
    if (stream) body.stream_options = { ...stream_options, include_usage: true };
    if (route.upstreamClient) {
      upstreamCalled = true;
      onUpstreamCall?.();
      upstream = await route.upstreamClient.open(body, controller.signal, attribution);
      if (!upstream.response.ok) throw await responseError(upstream);
    }
    reply.header('X-Generation-Id', id);
    if (!stream) {
      let result: Record<string, any>;
      if (upstream) {
        try { result = record(JSON.parse(await readBytes(upstream))) ?? {}; }
        catch (error) { if (error instanceof UpstreamClientError || error instanceof GatewayError) throw error; throw new GatewayError(502, 'upstream_error', 'Invalid upstream response.', 'upstream_error'); }
      } else {
        result = { id, created: 0, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: pieces.join(''), refusal: null }, finish_reason: 'stop' }], usage: ctx.options.finalUsage ? ctx.options.finalUsage() : fixtureUsage };
      }
      const final = usageReport(result.usage, upstream?.headers);
      if (!final) throw new GatewayError(502, 'upstream_error', 'Upstream response did not report usage.', 'missing_usage');
      finishReason = typeof result.choices?.[0]?.finish_reason === 'string' ? result.choices[0].finish_reason : undefined;
      nativeFinishReason = typeof result.choices?.[0]?.native_finish_reason === 'string' ? result.choices[0].native_finish_reason : undefined;
      const settlement = await ctx.billing.settleUsage(reservationId, accountId, final, stats(), controller.signal);
      terminal = true;
      notifyAfterSettle(ctx, accountId, settlement);
      return { ...(sanitizeModels(result, route.upstreamModel, model) as Record<string, unknown>), id, model };
    }
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no', 'x-generation-id': id });
    const send = (chunk: unknown, signal = controller.signal) => writeSse(reply.raw, `data: ${JSON.stringify(chunk)}\n\n`, signal);
    let final: UsageReport | undefined;
    let errorSent = false;
    const textStream = new StreamText('chat', new ModelTextRewriter(route.upstreamModel, model));
    const flushText = async (keys = textStream.keys(), abnormal = false, signal = controller.signal) => {
      for (const chunk of textStream.flushKeys(keys, abnormal, route.upstreamModel, model)) await send({ ...chunk, id, model, object: 'chat.completion.chunk' }, signal);
    };
    try {
      if (upstream) {
        for await (const event of parseSse(upstream.bytes())) {
          if (event.data === '[DONE]') break;
          const chunk = record(JSON.parse(event.data));
          if (!chunk) throw new Error('Invalid SSE chunk');
          if (chunk.error) {
            await flushText(textStream.keys(), true);
            const safeError = { message: 'The model provider could not process the request.', type: 'upstream_error', code: 'upstream_error' };
            await send({ id, object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: {}, finish_reason: 'error' }], error: safeError });
            errorSent = true;
            throw new GatewayError(502, 'upstream_error', safeError.message, 'upstream_error');
          }
          if (!Array.isArray(chunk.choices)) throw new Error('Invalid SSE choices');
          const parsed = usageReport(chunk.usage, upstream.headers);
          if (parsed) final = parsed;
          for (const choice of chunk.choices) {
            if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
            if (typeof choice?.native_finish_reason === 'string') nativeFinishReason = choice.native_finish_reason;
            const delta = record(choice?.delta);
            if (ttft === undefined && delta && (delta.content || delta.tool_calls || delta.reasoning || delta.reasoning_content || delta.function_call)) ttft = Date.now() - started;
          }
          textStream.rewriteDeltas(chunk);
          // A terminal chunk may carry its own text: release held carries into that text (keeps
          // order), and send separate deltas only for ending keys without a field in this chunk.
          await flushText(textStream.appendEndingCarries(chunk, textStream.endingKeys(chunk)));
          if (!chunk.choices.length && (!parsed || !stream_options?.include_usage)) continue;
          // Some upstreams put usage on the final chunk that still carries choices (OpenRouter
          // style) instead of a separate choices:[] chunk. Show usage only if the client asked
          // for it: keep the real usage then, otherwise strip it. Content chunks get usage:null
          // (OpenAI behavior) when include_usage is set.
          const { usage: upstreamUsage, ...rest } = chunk;
          const usageField = stream_options?.include_usage ? { usage: parsed ? upstreamUsage : null } : {};
          await send({ ...textStream.sanitize(rest, route.upstreamModel, model), id, model, ...usageField });
        }
      } else {
        let first = true, output = '';
        for await (const part of abortableFixture((ctx.options.streamSource ?? fixtureStream)(Number(route.outputBound), controller.signal), controller.signal)) {
          output += part;
          if (!pieces.join('').startsWith(output)) throw new Error('Invalid fixture output');
          ttft ??= Date.now() - started;
          await send({ id, model, created: 0, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(first ? { role: 'assistant' } : {}), content: part }, finish_reason: null }], ...(stream_options?.include_usage ? { usage: null } : {}) });
          first = false;
        }
        if (output !== pieces.join('')) throw new Error('Incomplete fixture output');
        const raw = ctx.options.finalUsage ? ctx.options.finalUsage() : fixtureUsage;
        final = usageReport(raw);
        finishReason = 'stop';
        await send({ id, model, created: 0, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], ...(stream_options?.include_usage ? { usage: null } : {}) });
        if (stream_options?.include_usage && final) await send({ id, model, created: 0, object: 'chat.completion.chunk', choices: [], usage: raw });
      }
      await flushText(textStream.keys(), !final || !finishReason || disconnected || controller.signal.aborted);
      if (disconnected || controller.signal.aborted) throw new Error('interrupted');
      if (!final) throw new GatewayError(502, 'upstream_error', 'Upstream response did not report usage.', 'missing_usage');
      if (!finishReason) throw new GatewayError(502, 'upstream_error', 'Upstream response did not finish.', 'upstream_error');
      const settlement = await ctx.billing.settleUsage(reservationId, accountId, final, stats(), controller.signal);
      terminal = true;
      notifyAfterSettle(ctx, accountId, settlement);
    } catch (error) {
      healthError = disconnected ? undefined : asGatewayError(error).code ?? 'upstream_error';
      await release(asGatewayError(error).code ?? 'upstream_error');
      if (!disconnected && !reply.raw.destroyed && !reply.raw.writableEnded) {
        try {
          const signal = AbortSignal.timeout(2000);
          await flushText(textStream.keys(), true, signal);
          if (!errorSent) { const mapped = asGatewayError(error); await send({ id, object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: {}, finish_reason: 'error' }], error: { message: mapped.message, type: mapped.type, code: mapped.code } }, signal); }
        } catch { /* client closed or final write deadline expired */ }
      }
    } finally {
      if (!disconnected && !reply.raw.destroyed) reply.raw.end('data: [DONE]\n\n');
    }
    return reply;
  } catch (error) {
    healthError = disconnected ? undefined : asGatewayError(error).code ?? 'upstream_error';
    await release(asGatewayError(error).code ?? 'upstream_error');
    if (disconnected) return reply;
    return sendGatewayError(reply, asGatewayError(error));
  } finally {
    if (upstreamCalled && !disconnected) {
      try { if (healthError) await health.recordFailure(model, route.tier, healthError); else await health.recordSuccess(model, route.tier); } catch (error) { request.log.error(error, 'Failed to record model health'); }
    }
    upstream?.close();
    admission.release(); ctx.activeControllers.delete(controller); reply.raw.off('close', onClose);
  }
}

export function registerChat(app: FastifyInstance, ctx: AppContext) {
  app.post<{ Body: CompletionRequest }>('/v1/chat/completions', {
    bodyLimit: 20 * 1024 * 1024, preValidation: rejectUnsupported, preHandler: ctx.authorizeKey, schema: completionSchema,
  }, async (request, reply) => {
    const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? '');
    const key = match && await ctx.keys.authenticateKey(match[1]);
    if (!key) return sendGatewayError(reply, new GatewayError(401, 'authentication_error', 'Invalid API key'));
    if (key.allowedModels?.length && !key.allowedModels.includes(request.body.model)) return sendGatewayError(reply, new GatewayError(403, 'permission_error', 'This API key cannot use the requested model.', 'model_not_allowed'));
    return complete(request, reply, key.userId, 'api', ctx, key.keyId);
  });
}
