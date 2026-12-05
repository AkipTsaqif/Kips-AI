import { randomUUID } from 'node:crypto';
import { estimateTextTokens } from '../../gateway/estimate.js';
import type { FastifyInstance } from 'fastify';
import { fixtureStream, pieces, usage } from '../../fixture.js';
import type { AppContext } from '../../context.js';
import { publicModelName } from '../../gateway/model-names.js';
import { openApiKey, type Tier } from '../../gateway/upstream.js';

const OWNER_TEST_MAX_TOKENS = 64;
const OWNER_TEST_TIMEOUT_MS = 60_000;
const MODEL_ID_MAX = 300;

type TestMode = 'basic' | 'stream' | 'tools';
type RequestedMode = TestMode | 'all';

type UsageResult = { inputTokens: number; outputTokens: number };
type ModeResult = {
  mode: TestMode;
  ok: boolean;
  latencyMs: number;
  ttftMs?: number | null;
  inputTokens?: number | null;
  inputOverheadTokens?: number;
  outputTokens?: number | null;
  finishReason?: string | null;
  error?: string;
  /** Returned to the owner only; never written to owner_model_test. */
  reply?: string;
  toolCall?: string;
};

type Probe = {
  baseURL: string;
  apiKey: string;
  fetchImpl: typeof fetch;
};

type RecordValue = Record<string, unknown>;

class ProbeError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'ProbeError';
  }
}

function isRecord(value: unknown): value is RecordValue {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asObject(value: unknown): RecordValue | null {
  return isRecord(value) ? value : null;
}

function normalizeProbeBaseURL(value: string): string {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new ProbeError('Invalid upstream base URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new ProbeError('Invalid upstream base URL');
  let path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) path = path.slice(0, -'/chat/completions'.length);
  if (!path.endsWith('/v1')) path = `${path}/v1`;
  url.pathname = path;
  return url.toString().replace(/\/+$/, '');
}

function completionURL(baseURL: string): string {
  return `${normalizeProbeBaseURL(baseURL)}/chat/completions`;
}

function timeoutSignal() {
  return AbortSignal.timeout(OWNER_TEST_TIMEOUT_MS);
}

function parseUsage(value: unknown): UsageResult {
  const usageValue = asObject(value);
  const input = usageValue?.prompt_tokens;
  const output = usageValue?.completion_tokens;
  const total = usageValue?.total_tokens;
  if (typeof input !== 'number' || typeof output !== 'number' || typeof total !== 'number' || !Number.isSafeInteger(input) || !Number.isSafeInteger(output) || !Number.isSafeInteger(total) || input < 0 || output < 0 || total < 0 || total !== input + output) throw new ProbeError('Upstream usage is missing or invalid');
  return { inputTokens: input, outputTokens: output };
}

function safeProbeError(error: unknown): string {
  if (error instanceof ProbeError) return error.message;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'Upstream test timed out';
  return 'Upstream test failed';
}

async function postCompletion(probe: Probe, body: RecordValue): Promise<RecordValue> {
  let response: Response;
  try {
    response = await probe.fetchImpl(completionURL(probe.baseURL), {
      method: 'POST',
      redirect: 'error',
      headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${probe.apiKey}` },
      body: JSON.stringify(body),
      signal: timeoutSignal(),
    });
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new ProbeError('Upstream test timed out');
    throw new ProbeError('Could not reach upstream');
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* Never surface upstream response content. */ }
    throw new ProbeError(`Upstream returned HTTP ${response.status}`, response.status);
  }
  try {
    const value: unknown = await response.json();
    if (!isRecord(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new ProbeError('Upstream returned invalid JSON');
  }
}

function parseCompletion(value: RecordValue): { usage: UsageResult; reply: string; finishReason: string; toolCall?: string } {
  const choices = value.choices;
  if (!Array.isArray(choices) || choices.length < 1 || !isRecord(choices[0])) throw new ProbeError('Upstream returned an invalid completion');
  const choice = choices[0];
  const message = asObject(choice.message);
  const finishReason = choice.finish_reason;
  if (!message || typeof finishReason !== 'string' || !finishReason) throw new ProbeError('Upstream returned an incomplete completion');
  const usageValue = parseUsage(value.usage);
  const reply = typeof message.content === 'string' ? message.content : '';
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  let toolCall: string | undefined;
  if (toolCalls.length > 0 && isRecord(toolCalls[0])) {
    const fn = asObject(toolCalls[0].function);
    if (typeof fn?.name === 'string' && fn.name) toolCall = fn.name;
  }
  return { usage: usageValue, reply, finishReason, ...(toolCall ? { toolCall } : {}) };
}

function nextSeparator(buffer: string): { index: number; length: number } | undefined {
  let best: { index: number; length: number } | undefined;
  for (const separator of ['\r\n\r\n', '\n\n', '\r\r']) {
    const index = buffer.indexOf(separator);
    if (index >= 0 && (!best || index < best.index)) best = { index, length: separator.length };
  }
  return best;
}

function parseSSEEvent(event: string): RecordValue | '[DONE]' | null {
  const data: string[] = [];
  for (const line of event.split(/\r\n|\r|\n/)) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) data.push(line.slice(5).startsWith(' ') ? line.slice(6) : line.slice(5));
  }
  if (!data.length) return null;
  const payload = data.join('\n');
  if (payload === '[DONE]') return '[DONE]';
  try {
    const value: unknown = JSON.parse(payload);
    return isRecord(value) ? value : null;
  } catch {
    throw new ProbeError('Upstream returned invalid SSE data');
  }
}

async function runProbeStream(probe: Probe, body: RecordValue, started: number): Promise<{ usage: UsageResult; reply: string; finishReason: string; ttftMs: number }> {
  let response: Response;
  try {
    response = await probe.fetchImpl(completionURL(probe.baseURL), {
      method: 'POST',
      redirect: 'error',
      headers: { accept: 'text/event-stream', 'content-type': 'application/json', authorization: `Bearer ${probe.apiKey}` },
      body: JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } }),
      signal: timeoutSignal(),
    });
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new ProbeError('Upstream test timed out');
    throw new ProbeError('Could not reach upstream');
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* Never surface upstream response content. */ }
    throw new ProbeError(`Upstream returned HTTP ${response.status}`, response.status);
  }
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) throw new ProbeError('Upstream did not return an SSE stream');

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let done = false;
  let sawContent = false;
  let sawFinish = false;
  let sawDone = false;
  let firstTokenAt: number | undefined;
  let finishReason: string | undefined;
  let finalUsage: UsageResult | undefined;
  let reply = '';

  const handleEvent = (event: RecordValue | '[DONE]' | null) => {
    if (!event) return;
    if (event === '[DONE]') { sawDone = true; return; }
    if (event.error) throw new ProbeError('Upstream returned an SSE error');
    const choices = event.choices;
    if (!Array.isArray(choices)) throw new ProbeError('Upstream returned an invalid SSE chunk');
    if (choices.length === 0) {
      if (event.usage !== undefined && event.usage !== null) finalUsage = parseUsage(event.usage);
      return; // Empty heartbeat chunks are valid.
    }
    if (!isRecord(choices[0])) throw new ProbeError('Upstream returned an invalid SSE choice');
    const choice = choices[0];
    const delta = asObject(choice.delta);
    if (delta && typeof delta.content === 'string' && delta.content.length > 0) {
      sawContent = true;
      firstTokenAt ??= Date.now();
      reply += delta.content;
    }
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
      if (typeof choice.finish_reason !== 'string' || !choice.finish_reason) throw new ProbeError('Upstream returned an invalid finish reason');
      sawFinish = true;
      finishReason = choice.finish_reason;
    }
    if (event.usage !== undefined && event.usage !== null) finalUsage = parseUsage(event.usage);
  };

  try {
    while (!sawDone) {
      const result = await reader.read();
      if (result.value) {
        try { buffer += decoder.decode(result.value, { stream: true }); }
        catch { throw new ProbeError('Upstream returned invalid SSE encoding'); }
        for (;;) {
          const separator = nextSeparator(buffer);
          if (!separator) break;
          const event = buffer.slice(0, separator.index);
          buffer = buffer.slice(separator.index + separator.length);
          handleEvent(parseSSEEvent(event));
          if (sawDone) break;
        }
      }
      if (result.done) { done = true; break; }
    }
    try { buffer += decoder.decode(); }
    catch { throw new ProbeError('Upstream returned invalid SSE encoding'); }
    if (buffer.trim() && !sawDone) handleEvent(parseSSEEvent(buffer));
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new ProbeError('Upstream test timed out');
    throw new ProbeError('Upstream stream failed');
  } finally {
    try { await reader.cancel(); } catch { /* best effort */ }
  }

  if (done && !sawDone) throw new ProbeError('Upstream SSE stream ended before [DONE]');
  if (!sawContent || !sawFinish || !finalUsage || firstTokenAt === undefined) throw new ProbeError('Upstream stream did not include content, finish reason, and usage');
  return { usage: finalUsage, reply, finishReason: finishReason!, ttftMs: Math.max(0, firstTokenAt - started) };
}

function routeOutputCap(route: Awaited<ReturnType<AppContext['modelRoute']>> extends Map<string, infer R> ? R : never) {
  const value = Number(route.outputBound);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(OWNER_TEST_MAX_TOKENS, value) : OWNER_TEST_MAX_TOKENS;
}

/**
 * Read the normalized capability object for one model. The upstream store keeps
 * capabilities keyed by model id; the status method is preferred so this also
 * works with the newer store shape, while the database fallback keeps this
 * route compatible with the current store during migration rollout.
 */
export async function modelCapabilities(ctx: AppContext, tier: Tier, model: string): Promise<RecordValue> {
  const status = ctx.upstreams ? await ctx.upstreams.status(tier) : null;
  const statusValue = status as unknown as RecordValue | null;
  const matches = status?.models.filter(id => publicModelName(tier, id) === model) ?? [];
  const upstreamModel = matches.length === 1 ? matches[0] : model;
  const fromStatus = capabilityForModel(statusValue?.capabilities, upstreamModel);
  if (fromStatus) return fromStatus;
  if (!ctx.upstreams) return {};
  const result = await ctx.database.query<{ capabilities: unknown }>('SELECT capabilities FROM upstream_tier WHERE tier = $1', [tier]);
  return capabilityForModel(result.rows[0]?.capabilities, upstreamModel) ?? {};
}

function capabilityForModel(value: unknown, model: string): RecordValue | null {
  const record = asObject(value);
  if (!record) return null;
  const keyed = asObject(record[model]);
  if (keyed) return keyed;
  const known = ['contextLength', 'maxOutputTokens', 'vision', 'tools', 'reasoning', 'structuredOutput', 'kind', 'pricingUsdPerMillion', 'tool_calling'];
  if (known.some(key => key in record)) return record;
  return null;
}

async function probeFor(ctx: AppContext, tier: Tier): Promise<Probe | null> {
  if (ctx.omniRoute) return { baseURL: ctx.omniRoute.baseURL, apiKey: ctx.omniRoute.apiKey, fetchImpl: ctx.options.upstreamFetch ?? fetch };
  if (!ctx.upstreams || !ctx.options.upstreamSecret) return null;
  const result = await ctx.database.query<{ base_url: string; api_key_ciphertext: string }>('SELECT base_url, api_key_ciphertext FROM upstream_tier WHERE tier = $1', [tier]);
  const row = result.rows[0];
  if (!row) return null;
  try {
    return { baseURL: row.base_url, apiKey: openApiKey(ctx.options.upstreamSecret, row.api_key_ciphertext), fetchImpl: ctx.options.upstreamFetch ?? fetch };
  } catch {
    return null;
  }
}

async function basicWithAdapter(route: Awaited<ReturnType<AppContext['modelRoute']>> extends Map<string, infer R> ? R : never, model: string, prompt: string, signal: AbortSignal) {
  if (!route.adapter) return { usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens }, reply: pieces.join(''), finishReason: 'stop' };
  const result = await route.adapter.complete({ messages: [{ role: 'user', content: prompt }], model, maxTokens: routeOutputCap(route) }, signal);
  return { usage: { inputTokens: result.usage.prompt_tokens, outputTokens: result.usage.completion_tokens }, reply: result.content, finishReason: result.finishReason };
}

async function streamWithAdapter(route: Awaited<ReturnType<AppContext['modelRoute']>> extends Map<string, infer R> ? R : never, model: string, prompt: string, started: number, signal: AbortSignal) {
  if (!route.adapter) {
    let reply = '';
    let firstTokenAt: number | undefined;
    for await (const piece of fixtureStream(routeOutputCap(route), signal)) {
      firstTokenAt ??= Date.now();
      reply += piece;
    }
    return { usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens }, reply, finishReason: 'stop', ttftMs: Math.max(0, (firstTokenAt ?? Date.now()) - started) };
  }
  let reply = '';
  let firstTokenAt: number | undefined;
  let final: { inputTokens: number; outputTokens: number } | undefined;
  let finishReason: string | undefined;
  for await (const event of route.adapter.stream({ messages: [{ role: 'user', content: prompt }], model, maxTokens: routeOutputCap(route) }, signal)) {
    if (event.type === 'delta') {
      if (typeof event.content === 'string' && event.content.length > 0) {
        firstTokenAt ??= Date.now();
        reply += event.content;
      }
    } else {
      final = { inputTokens: event.usage.prompt_tokens, outputTokens: event.usage.completion_tokens };
      finishReason = event.finishReason;
    }
  }
  if (!reply || !final || !finishReason || firstTokenAt === undefined) throw new ProbeError('Upstream stream did not include content, finish reason, and usage');
  return { usage: final, reply, finishReason, ttftMs: Math.max(0, firstTokenAt - started) };
}

async function runMode(ctx: AppContext, route: Awaited<ReturnType<AppContext['modelRoute']>> extends Map<string, infer R> ? R : never, model: string, prompt: string, mode: TestMode): Promise<ModeResult> {
  const started = Date.now();
  try {
    model = route.upstreamModel;
    const probe = await probeFor(ctx, route.tier);
    if (mode === 'basic') {
      const value = probe
        ? parseCompletion(await postCompletion(probe, { model, messages: [{ role: 'user', content: prompt }], max_tokens: routeOutputCap(route) }))
        : await basicWithAdapter(route, model, prompt, timeoutSignal());
      return { mode, ok: true, latencyMs: Date.now() - started, inputTokens: value.usage.inputTokens, outputTokens: value.usage.outputTokens, finishReason: value.finishReason, reply: value.reply.slice(0, 280) };
    }
    if (mode === 'stream') {
      const value = probe
        ? await runProbeStream(probe, { model, messages: [{ role: 'user', content: prompt }], max_tokens: routeOutputCap(route) }, started)
        : await streamWithAdapter(route, model, prompt, started, timeoutSignal());
      return { mode, ok: true, latencyMs: Date.now() - started, ttftMs: value.ttftMs, inputTokens: value.usage.inputTokens, outputTokens: value.usage.outputTokens, finishReason: value.finishReason, reply: value.reply.slice(0, 280) };
    }
    if (!probe) throw new ProbeError('Tools probe is unavailable for this connection');
    const value = parseCompletion(await postCompletion(probe, {
      model,
      messages: [{ role: 'user', content: 'Call the get_time tool.' }],
      tools: [{ type: 'function', function: { name: 'get_time', description: 'Return the current time.', parameters: { type: 'object', properties: {}, additionalProperties: false } } }],
      tool_choice: { type: 'function', function: { name: 'get_time' } },
      max_tokens: routeOutputCap(route),
    }));
    if (!value.toolCall) throw new ProbeError('Upstream did not return a tool call');
    return { mode, ok: true, latencyMs: Date.now() - started, inputTokens: value.usage.inputTokens, outputTokens: value.usage.outputTokens, finishReason: value.finishReason, toolCall: value.toolCall };
  } catch (error) {
    return { mode, ok: false, latencyMs: Date.now() - started, error: safeProbeError(error) };
  }
}

async function logResult(ctx: AppContext, ownerId: string, tier: Tier, model: string, result: ModeResult) {
  const id = randomUUID();
  await ctx.database.query(
    `INSERT INTO owner_model_test
       (id, owner_id, tier, model, mode, ok, latency_ms, ttft_ms, input_tokens, output_tokens, finish_reason, error, reply_preview)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL)`,
    [id, ownerId, tier, model, result.mode, result.ok, result.latencyMs, result.ttftMs ?? null, result.ok ? result.inputTokens : null, result.ok ? result.outputTokens : null, result.ok ? result.finishReason ?? null : null, result.ok ? null : (result.error ?? 'Upstream test failed').slice(0, 500)],
  );
  return id;
}

export function registerOwnerModelTests(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/owner/model-overhead', { preHandler: ctx.requireOwner }, async () => {
    const rows = await ctx.database.query('SELECT * FROM model_overhead ORDER BY model');
    return { items: rows.rows.map(row => ({ model: row.model, inputOverheadTokens: row.input_overhead_tokens, streamInputOverheadTokens: row.stream_input_overhead_tokens, source: row.source, measuredAt: row.measured_at, updatedAt: row.updated_at })) };
  });
  app.put<{ Params: { model: string }; Body: { inputOverheadTokens: number; streamInputOverheadTokens: number } }>('/api/owner/model-overhead/:model', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: { params: { type: 'object', required: ['model'], properties: { model: { type: 'string', minLength: 1, maxLength: 300 } } }, body: { type: 'object', additionalProperties: false, required: ['inputOverheadTokens', 'streamInputOverheadTokens'], properties: { inputOverheadTokens: { type: 'integer', minimum: 0, maximum: 1000000 }, streamInputOverheadTokens: { type: 'integer', minimum: 0, maximum: 1000000 } } } },
  }, async (request, reply) => {
    if (!(await ctx.modelRoute()).has(request.params.model)) return reply.code(400).send({ error: 'This model is not offered.', code: 'model_not_found' });
    await ctx.database.query(`INSERT INTO model_overhead (model,input_overhead_tokens,stream_input_overhead_tokens,source,updated_by) VALUES ($1,$2,$3,'manual',$4) ON CONFLICT (model) DO UPDATE SET input_overhead_tokens=EXCLUDED.input_overhead_tokens, stream_input_overhead_tokens=EXCLUDED.stream_input_overhead_tokens, source='manual', updated_at=clock_timestamp(), updated_by=EXCLUDED.updated_by`, [request.params.model, request.body.inputOverheadTokens, request.body.streamInputOverheadTokens, ctx.ownerId()]);
    ctx.overhead.invalidate(request.params.model);
    return { ok: true };
  });
  app.delete<{ Params: { model: string } }>('/api/owner/model-overhead/:model', { preHandler: [ctx.requireOrigin, ctx.requireOwner] }, async (request, reply) => {
    if (!(await ctx.modelRoute()).has(request.params.model)) return reply.code(400).send({ error: 'This model is not offered.', code: 'model_not_found' });
    await ctx.database.query('DELETE FROM model_overhead WHERE model=$1', [request.params.model]);
    ctx.overhead.invalidate(request.params.model);
    return { ok: true };
  });
  app.post<{ Body: { model: string; prompt?: string; mode?: RequestedMode } }>('/api/owner/model-tests', {
    preHandler: [ctx.requireOrigin, ctx.requireOwner],
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['model'],
        properties: {
          model: { type: 'string', minLength: 1, maxLength: MODEL_ID_MAX },
          prompt: { type: 'string', minLength: 1, maxLength: 2000 },
          mode: { type: 'string', enum: ['basic', 'stream', 'tools', 'all'] },
        },
      },
    },
  }, async (request, reply) => {
    const route = (await ctx.modelRoute()).get(request.body.model);
    if (!route) return reply.code(404).send({ error: 'This model is not offered. Connect its tier, or reload models.', code: 'model_not_found' });
    const prompt = request.body.prompt ?? 'Reply with the single word: OK';
    const capabilities = await modelCapabilities(ctx, route.tier, request.body.model);
    const requested = request.body.mode ?? 'all';
    const hasTools = capabilities.tools === true || capabilities.tool_calling === true;
    const modes: TestMode[] = requested === 'all'
      ? (hasTools ? ['basic', 'stream', 'tools'] : ['basic', 'stream'])
      : [requested];
    const started = Date.now();
    const results: ModeResult[] = [];
    const ids: string[] = [];
    for (const mode of modes) {
      const result = await runMode(ctx, route, request.body.model, prompt, mode);
      if (result.ok && result.inputTokens != null && mode !== 'tools') {
        const measured = Math.max(0, result.inputTokens - estimateTextTokens(prompt) - 4);
        result.inputOverheadTokens = measured;
        if (measured <= 1_000_000) {
          const column = mode === 'basic' ? 'input_overhead_tokens' : 'stream_input_overhead_tokens';
          await ctx.database.query(`INSERT INTO model_overhead (model, ${column}, source, measured_at, updated_by) VALUES ($1,$2,'measured',clock_timestamp(),$3) ON CONFLICT (model) DO UPDATE SET ${column}=EXCLUDED.${column}, measured_at=clock_timestamp(), updated_at=clock_timestamp(), updated_by=EXCLUDED.updated_by WHERE model_overhead.source='measured'`, [request.body.model, measured, ctx.ownerId()]);
          ctx.overhead.invalidate(request.body.model);
        }
      }
      results.push(result);
      ids.push(await logResult(ctx, ctx.ownerId()!, route.tier, request.body.model, result));
    }
    const primary = results.find(result => result.mode === 'basic') ?? results[0];
    const publicResults = results.map(({ reply: resultReply, ...result }) => resultReply === undefined ? result : { ...result, reply: resultReply });
    const failed = results.find(result => !result.ok);
    return {
      id: ids[0],
      tier: route.tier,
      model: request.body.model,
      mode: requested,
      ok: !failed,
      latencyMs: Date.now() - started,
      results: publicResults,
      ...(primary?.inputTokens !== undefined ? { inputTokens: primary.inputTokens } : {}),
      ...(primary?.outputTokens !== undefined ? { outputTokens: primary.outputTokens } : {}),
      ...(primary?.finishReason ? { finishReason: primary.finishReason } : {}),
      ...(primary?.ttftMs !== undefined ? { ttftMs: primary.ttftMs } : {}),
      ...(primary?.reply !== undefined ? { reply: primary.reply } : {}),
      ...(failed ? { error: failed.error } : {}),
    };
  });

  app.get('/api/owner/model-tests', { preHandler: ctx.requireOwner }, async () => {
    const rows = await ctx.database.query(
      `SELECT id, tier, model, mode, ok, latency_ms, ttft_ms, input_tokens, output_tokens, finish_reason, error, created_at
         FROM owner_model_test WHERE owner_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100`,
      [ctx.ownerId()!],
    );
    return {
      items: rows.rows.map(row => ({
        id: row.id,
        tier: row.tier,
        model: row.model,
        mode: row.mode,
        ok: row.ok,
        latencyMs: row.latency_ms,
        ttftMs: row.ttft_ms,
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        finishReason: row.finish_reason,
        error: row.error,
        // Deliberately do not expose persisted reply_preview values.
        replyPreview: null,
        createdAt: (row.created_at as Date).toISOString(),
      })),
    };
  });
}
