import { notifyAfterSettle } from './settle-alerts.js';
import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';
import { BillingError } from '../billing/store.js';
import { attributionId, type UsageReport } from './contracts.js';
import { EstimateError, estimateEmbeddingsHold, estimateMessagesHold, estimateResponsesHold } from './estimate.js';
import { DEFAULT_UPSTREAM_SETTINGS } from './upstream.js';
import { normalizeBaseURL } from './omniroute.js';
import { writeSse } from './sse.js';
import { createModelHealth } from './health.js';
import { ModelTextRewriter, sanitizeModels } from './model-names.js';
import { StreamText } from './stream-text.js';
export { sanitizeModels } from './model-names.js';

export type Endpoint = 'embeddings' | 'messages' | 'responses';
type Obj = Record<string, any>;
const obj = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const valid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const allowedFields: Record<Endpoint, Set<string>> = {
  embeddings: new Set(['model', 'input', 'encoding_format', 'dimensions', 'user']),
  messages: new Set(['model', 'messages', 'system', 'max_tokens', 'metadata', 'stop_sequences', 'stream', 'temperature', 'top_p', 'top_k', 'tools', 'tool_choice', 'thinking', 'service_tier']),
  responses: new Set(['model', 'input', 'instructions', 'max_output_tokens', 'metadata', 'parallel_tool_calls', 'previous_response_id', 'reasoning', 'store', 'stream', 'temperature', 'text', 'tool_choice', 'tools', 'top_p', 'truncation', 'user', 'include']),
};
export function usageFor(endpoint: Endpoint, value: unknown): UsageReport | null {
  const u = obj(value);
  const input = endpoint === 'embeddings' ? u.prompt_tokens : u.input_tokens;
  const output = endpoint === 'embeddings' ? 0 : u.output_tokens;
  if (!valid(input) || !valid(output)) return null;
  const cached = endpoint === 'messages' ? (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) : obj(u.input_tokens_details).cached_tokens;
  const reasoning = obj(u.output_tokens_details).reasoning_tokens;
  if ((cached !== undefined && !valid(cached)) || (reasoning !== undefined && !valid(reasoning))) return null;
  return { promptTokens: endpoint === 'messages' ? input + cached : input, completionTokens: output, ...(cached !== undefined ? { cachedTokens: cached } : {}), ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}) };
}
const fail = (reply: FastifyReply, status: number, code: string, message: string, metadata?: Record<string, unknown>) => reply.code(status).send({ error: { message, type: status === 401 ? 'authentication_error' : status >= 500 ? 'server_error' : 'invalid_request_error', code, ...(metadata ? { metadata } : {}) } });
export async function identity(ctx: AppContext, request: FastifyRequest, allowHeader = false) {
  const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? (allowHeader && typeof request.headers['x-api-key'] === 'string' ? request.headers['x-api-key'] : undefined);
  if (!token) return null;
  const key = await ctx.keys.authenticateKey(token);
  return key ? { accountId: key.userId, keyId: key.keyId, allowedModels: key.allowedModels } : null;
}
async function owned(ctx: AppContext, id: string, user: string) {
  return (await ctx.database.query('SELECT tier, reservation_id FROM responses_owner WHERE response_id = $1 AND user_id = $2', [id, user])).rows[0];
}
async function remember(ctx: AppContext, id: unknown, user: string, key: string, tier: string, reservation: string) {
  if (typeof id === 'string' && id.length && id.length <= 500) await ctx.database.query('INSERT INTO responses_owner(response_id,user_id,api_key_id,tier,reservation_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [id, user, key, tier, reservation]);
}
export async function handle(ctx: AppContext, request: FastifyRequest, reply: FastifyReply, endpoint: Endpoint, mode: 'create' | 'count' | 'get' | 'delete' = 'create') {
  const who = await identity(ctx, request, endpoint === 'messages');
  if (!who) return fail(reply, 401, 'invalid_api_key', 'Invalid API key');
  const body = obj(request.body);
  if ((mode === 'create' || mode === 'count') && Object.keys(body).some(key => !allowedFields[endpoint].has(key))) return fail(reply, 400, 'unsupported_parameter', 'Unsupported parameter');
  const responseId = (request.params as { id?: string } | undefined)?.id;
  const owner = responseId ? await owned(ctx, responseId, who.accountId) : endpoint === 'responses' && typeof body.previous_response_id === 'string' ? await owned(ctx, body.previous_response_id, who.accountId) : undefined;
  if ((mode === 'get' || mode === 'delete') && !owner) return fail(reply, 404, 'response_not_found', 'Response not found');
  if (endpoint === 'responses' && mode === 'create' && body.previous_response_id !== undefined && !owner) return fail(reply, 404, 'response_not_found', 'Response not found');
  // Stored responses do not carry a model: route them using the original reservation model.
  let model = body.model;
  if (responseId) {
    const found = await ctx.database.query("SELECT model FROM billing_reservation WHERE id = $2 OR ($2::text IS NULL AND api_key_id = (SELECT api_key_id FROM responses_owner WHERE response_id=$1) AND endpoint='responses') ORDER BY created_at DESC LIMIT 1", [responseId, owner?.reservation_id ?? null]);
    model = found.rows[0]?.model;
  }
  if (typeof model === 'string' && who.allowedModels !== null && !who.allowedModels.includes(model)) return reply.code(403).send({ error: { type: 'permission_error', code: 'model_not_allowed' } });
  const modelRoute = typeof model === 'string' ? (await ctx.modelRoute()).get(model) : undefined;
  const route = modelRoute && owner?.tier ? { ...modelRoute, tier: owner.tier as typeof modelRoute.tier } : modelRoute;
  if (!route) return fail(reply, 404, 'model_not_found', 'Model not found');
  if (!ctx.fenceAlive()) return fail(reply, 503, 'gateway_unavailable', 'Gateway unavailable');
  const admission = ctx.limiter.admit(who.accountId);
  if (!admission.accepted) { reply.header('Retry-After', admission.retryAfter); return fail(reply, 429, admission.code, 'Gateway limit exceeded'); }
  const controller = new AbortController(); ctx.activeControllers.add(controller);
  const onClose = () => { if (!reply.raw.writableEnded) controller.abort(); };
  reply.raw.once('close', onClose);
  const started = Date.now();
  let ttft: number | undefined, finishReason: string | undefined, healthError: string | undefined;
  let upstreamCalled = false;
  let upstreamHeaders: Headers | undefined;
  const stats = (errorCode?: string) => ({ latencyMs: Date.now() - started, ttftMs: ttft, streamed: body.stream === true, cancelled: controller.signal.aborted && !timedOut, finishReason, errorCode });
  const withMetadata = (usage: UsageReport, raw: unknown): UsageReport => {
    const cost = upstreamHeaders?.get('x-omniroute-response-cost');
    return { ...usage, estimated: obj(raw).estimated === true, upstreamRequestId: upstreamHeaders?.get('x-omniroute-request-id'), upstreamProvider: upstreamHeaders?.get('x-omniroute-provider'), upstreamCostUsd: cost && /^\d{1,10}(?:\.\d{1,10})?$/.test(cost) ? cost : null };
  };
  let reservation: string | undefined;
  let terminal = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let phaseTimeout: ReturnType<typeof setTimeout> | undefined;
  const expire = () => { timedOut = true; controller.abort(); };
  const armPhase = (ms: number) => { if (phaseTimeout) clearTimeout(phaseTimeout); phaseTimeout = setTimeout(expire, ms); };
  let timedOut = false;
  const textStream = new StreamText(endpoint === 'messages' ? 'messages' : 'responses', new ModelTextRewriter(route.upstreamModel, model));
  const flushText = async (keys = textStream.keys(), abnormal = false, signal = controller.signal) => {
    for (const parsed of textStream.flushKeys(keys, abnormal, route.upstreamModel, model)) {
      await writeSse(reply.raw, `event: ${parsed.type}\ndata: ${JSON.stringify(parsed)}\n\n`, signal);
    }
  };
  const streamed = body.stream === true;
  try {
    const config = ctx.omniRoute ? { ...ctx.omniRoute, ...DEFAULT_UPSTREAM_SETTINGS, allowInsecureHttp: false } : await ctx.upstreams?.resolveRaw(route.tier);
    if (!config) return fail(reply, 503, 'model_unavailable', 'Model unavailable');
    const settings = { ...DEFAULT_UPSTREAM_SETTINGS, ...config };
    if (mode === 'create') {
      const estimateConfig = { inputBound: Number(route.inputBound), outputBound: Number(route.outputBound), defaultOutputHold: settings.defaultOutputHold ?? 1024 };
      const estimate = (endpoint === 'embeddings' ? estimateEmbeddingsHold : endpoint === 'messages' ? estimateMessagesHold : estimateResponsesHold)(body, estimateConfig);
      if (endpoint === 'messages') body.max_tokens = Math.min(body.max_tokens ?? estimateConfig.defaultOutputHold, estimateConfig.outputBound);
      if (endpoint === 'responses') body.max_output_tokens = Math.min(body.max_output_tokens ?? estimateConfig.outputBound, estimateConfig.outputBound);
      reservation = randomUUID();
      const overhead = endpoint === 'embeddings' ? 0 : await ctx.overhead.get(model).then(value => body.stream ? value.streamInputOverheadTokens : value.inputOverheadTokens);
    await ctx.billing.reserveCall({ id: reservation, accountId: who.accountId, apiKeyId: who.keyId, endpoint, source: 'api', model, tier: route.tier, inputBound: route.inputBound, outputBound: route.outputBound, holdInput: BigInt(estimate.promptTokens + overhead), holdOutput: BigInt(estimate.outputTokens) });
      reply.header('X-Generation-Id', `gen-${reservation}`);
    }
    if (controller.signal.aborted || !ctx.fenceAlive()) throw new Error('cancelled');
    const hash = ctx.options.upstreamSecret ? attributionId(who.accountId, ctx.options.upstreamSecret) : undefined;
    if (hash && mode !== 'get' && mode !== 'delete') {
      if (endpoint === 'messages') body.metadata = { ...obj(body.metadata), user_id: hash };
      else body.user = hash;
    }
    const headers: Record<string, string> = { authorization: `Bearer ${settings.apiKey}`, accept: streamed ? 'text/event-stream' : 'application/json' };
    if (hash) headers['X-OmniRoute-Session-Id'] = `kips:${hash}`;
    if (endpoint === 'messages') for (const name of ['anthropic-version', 'anthropic-beta']) { const value = request.headers[name]; if (typeof value === 'string') headers[name] = value; }
    const path = mode === 'count' ? 'messages/count_tokens' : responseId ? `responses/${encodeURIComponent(responseId)}` : endpoint;
    if (mode === 'create' || mode === 'count') headers['content-type'] = 'application/json';
    timeout = setTimeout(expire, settings.timeoutTotalMs ?? 900000);
    armPhase(settings.timeoutFirstTokenMs ?? 120000);
    upstreamCalled = true;
    const response = await (ctx.options.upstreamFetch ?? fetch)(`${normalizeBaseURL(settings.baseURL, settings.allowInsecureHttp === true || settings.trustedPrivateHttp === true)}/${path}`, { method: mode === 'get' ? 'GET' : mode === 'delete' ? 'DELETE' : 'POST', headers, ...(mode === 'create' || mode === 'count' ? { body: JSON.stringify({ ...body, model: route.upstreamModel }) } : {}), signal: controller.signal, redirect: 'error' });
    upstreamHeaders = response.headers;
    if (!response.ok) {
      if (response.status >= 500 || response.status === 429 || response.status === 408) healthError = 'upstream_error';
      const status = [400, 404, 413, 422, 429].includes(response.status) ? response.status : 502;
      if (status === 429 && response.headers.get('retry-after')) reply.header('Retry-After', response.headers.get('retry-after')!);
      await response.body?.cancel();
      const code = status === 400 || status === 422 ? 'invalid_request_error' : status === 404 ? 'model_not_found' : status === 413 ? 'request_too_large' : status === 429 ? 'rate_limit_error' : response.status === 401 || response.status === 403 ? 'upstream_auth_error' : 'upstream_error';
      return fail(reply, status, code, 'Upstream request failed');
    }
    if (streamed && mode === 'create') {
      reply.hijack(); reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'X-Generation-Id': `gen-${reservation}` });
      const reader = response.body?.getReader(); if (!reader) throw new Error('missing stream');
      const decoder = new TextDecoder(); let pending = ''; let inputUsage: Obj = {}; let final: UsageReport | null = null; let failed = false; let completed = false;
      while (true) {
        const chunk = await reader.read(); if (chunk.done) break;
        if (chunk.value.byteLength) { ttft ??= Date.now() - started; armPhase(settings.timeoutIdleMs ?? 90000); }
        if (controller.signal.aborted || !ctx.fenceAlive()) throw new Error('cancelled');
        pending += decoder.decode(chunk.value, { stream: true });
        if (Buffer.byteLength(pending) > 4 * 1024 * 1024) { controller.abort(); throw new Error('stream buffer exceeds size limit'); }
        let boundary: RegExpExecArray | null;
        while ((boundary = /\r?\n\r?\n/.exec(pending))) {
          const frame = pending.slice(0, boundary.index); pending = pending.slice(boundary.index + boundary[0].length);
          if (Buffer.byteLength(frame) > 1024 * 1024) { controller.abort(); throw new Error('stream event exceeds size limit'); }
          const event = /^event:\s*(.*)$/m.exec(frame)?.[1]; const data = [...frame.matchAll(/^data:\s?(.*)$/gm)].map(m => m[1]).join('\n');
          let parsed: Obj = {};
          if (data) { try { const value: unknown = JSON.parse(data); if (!value || typeof value !== 'object' || Array.isArray(value)) failed = true; else parsed = obj(value); } catch { failed = true; } }
          else if (event && event !== 'ping') failed = true;
          if (endpoint === 'messages') {
            if (event === 'message_start') inputUsage = obj(obj(parsed.message).usage);
            if (event === 'message_delta') { const raw = { ...inputUsage, ...obj(parsed.usage) }; const usage = usageFor('messages', raw); if (usage) final = withMetadata(usage, raw); finishReason = obj(parsed.delta).stop_reason ?? finishReason; }
            if (event === 'message_stop') completed = true;
            if (event === 'error' || parsed.type === 'error') failed = true;
          } else {
            if (event === 'response.created') await remember(ctx, obj(parsed.response).id, who.accountId, who.keyId, route.tier, reservation!);
            if (event === 'response.completed') { completed = true; const raw = obj(parsed.response).usage; const usage = usageFor('responses', raw); if (usage) final = withMetadata(usage, raw); finishReason = obj(parsed.response).status; }
            if (event === 'response.failed' || event === 'error' || parsed.type === 'response.failed' || parsed.type === 'error') failed = true;
          }
          if (!parsed.type && event) parsed.type = event;
          textStream.rewriteDeltas(parsed);
          const abnormal = event === 'error' || event === 'response.failed' || event === 'response.incomplete';
          await flushText(textStream.appendEndingCarries(parsed, abnormal ? textStream.keys() : textStream.endingKeys(parsed), abnormal), abnormal);
          if (event === 'response.failed') {
            await writeSse(reply.raw, `event: response.failed\ndata: ${JSON.stringify({ type: 'response.failed', response: { model, status: 'failed', error: { code: 'upstream_error', message: 'The upstream request failed.' } } })}\n\n`, controller.signal);
          } else if (!failed) {
            if (typeof parsed.model === 'string') parsed.model = model;
            if (typeof obj(parsed.message).model === 'string') parsed.message.model = model;
            if (typeof obj(parsed.response).model === 'string') parsed.response.model = model;
            const safeFrame = data ? frame.replace(/^data:.*(?:\r?\ndata:.*)*/gm, () => `data: ${JSON.stringify(textStream.sanitize(parsed, route.upstreamModel, model))}`) : frame;
            await writeSse(reply.raw, safeFrame + boundary[0], controller.signal);
          }
        }
        if (Buffer.byteLength(pending) > 1024 * 1024) { controller.abort(); throw new Error('stream event exceeds size limit'); }
      }
      if (pending.trim()) failed = true;
      await flushText(textStream.keys(), failed || !completed);
      if (final && completed && !failed && !controller.signal.aborted && ctx.fenceAlive()) { const settlement = await ctx.billing.settleUsage(reservation!, who.accountId, final, stats(), controller.signal); terminal = true; notifyAfterSettle(ctx, who.accountId, settlement); }
      if (!terminal && ctx.fenceAlive()) { healthError = failed ? 'upstream_error' : 'missing_usage'; await ctx.billing.releaseCall(reservation!, who.accountId, 'failed', stats(healthError)); terminal = true; }
      if (failed || !completed || !final) {
        const error = endpoint === 'messages' ? { type: 'error', error: { type: 'api_error', message: 'The upstream request failed.' } } : { type: 'error', code: 'upstream_error', message: 'The upstream request failed.' };
        reply.raw.write(`event: error\ndata: ${JSON.stringify(error)}\n\n`);
      }
      reply.raw.end(); return reply;
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('missing response body');
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 16 * 1024 * 1024) { controller.abort(); throw new Error('response exceeds size limit'); }
      if (chunk.value.byteLength) { ttft ??= Date.now() - started; armPhase(settings.timeoutIdleMs ?? 90000); }
      chunks.push(chunk.value);
    }
    const result = obj(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (mode === 'create') {
      const usage = usageFor(endpoint, result.usage);
      if (!usage) { healthError = 'missing_usage'; return fail(reply, 502, 'missing_usage', 'Upstream did not report usage'); }
      finishReason = typeof result.stop_reason === 'string' ? result.stop_reason : typeof result.status === 'string' ? result.status : undefined;
      if (endpoint === 'responses') await remember(ctx, result.id, who.accountId, who.keyId, route.tier, reservation!);
      if (typeof result.model === 'string') result.model = model;
      const settlement = await ctx.billing.settleUsage(reservation!, who.accountId, withMetadata(usage, result.usage), stats(), controller.signal); terminal = true; notifyAfterSettle(ctx, who.accountId, settlement);
    }
    if (typeof result.model === 'string') result.model = model;
    return reply.send(sanitizeModels(result, route.upstreamModel, model));
  } catch (error) {
    if (upstreamCalled && !(error instanceof BillingError) && !(error instanceof EstimateError) && (!controller.signal.aborted || timedOut)) healthError = timedOut ? 'upstream_timeout' : 'upstream_error';
    if (reply.raw.headersSent) {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        const event = endpoint === 'messages' ? { type: 'error', error: { type: timedOut ? 'timeout_error' : 'api_error', message: timedOut ? 'The upstream request timed out.' : 'The upstream request failed.' } } : { type: 'error', code: timedOut ? 'timeout' : 'upstream_error', message: timedOut ? 'The upstream request timed out.' : 'The upstream request failed.' };
        try {
          const signal = AbortSignal.timeout(2000);
          await flushText(textStream.keys(), true, signal);
          await writeSse(reply.raw, `event: error\ndata: ${JSON.stringify(event)}\n\n`, signal);
        } catch { /* client closed or final write deadline expired */ }
        if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
      }
      return reply;
    }
    if (error instanceof BillingError) return fail(reply, ['price_not_found', 'charge_overflow'].includes(error.code) ? 503 : 402, error.code === 'charge_overflow' ? 'model_unavailable' : error.code, error.message, error.metadata);
    if (error instanceof EstimateError) return fail(reply, 400, error.code, error.message, error.metadata);
    return fail(reply, timedOut ? 504 : 502, timedOut ? 'timeout' : 'upstream_error', timedOut ? 'Upstream timed out' : 'Upstream request failed');
  } finally {
    if (timeout) clearTimeout(timeout);
    if (phaseTimeout) clearTimeout(phaseTimeout);
    if (reservation && !terminal && ctx.fenceAlive()) { try { await ctx.billing.releaseCall(reservation, who.accountId, controller.signal.aborted && !timedOut ? 'interrupted' : 'failed', stats(healthError)); } catch { /* fence recovery handles outstanding holds */ } }
    if (upstreamCalled && (!controller.signal.aborted || timedOut)) {
      try { const health = createModelHealth(ctx.database, { onDegraded: ctx.onDegraded }); if (healthError) await health.recordFailure(model, route.tier, healthError); else await health.recordSuccess(model, route.tier); } catch (error) { request.log.error(error, 'Failed to record model health'); }
    }
    controller.abort(); ctx.activeControllers.delete(controller); admission.release(); reply.raw.off('close', onClose);
  }
}
