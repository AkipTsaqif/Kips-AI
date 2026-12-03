export type OmniRouteConfig = {
  baseURL: string;
  apiKey: string;
  model: string;
  inputBound: number;
  outputBound: number;
};

export type OmniRouteMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export type OmniRouteUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
};

export type OmniRouteFinishReason = 'stop' | 'length';

export type OmniRouteCompletion = {
  content: string;
  usage: OmniRouteUsage;
  finishReason: OmniRouteFinishReason;
};

export type OmniRouteStreamEvent =
  | { type: 'delta'; role?: 'assistant'; content?: string }
  | { type: 'complete'; usage: OmniRouteUsage; finishReason: OmniRouteFinishReason };

type OmniRouteErrorKind = 'aborted' | 'timeout' | 'upstream' | 'invalid';

export class OmniRouteError extends Error {
  readonly kind: OmniRouteErrorKind;
  readonly status?: number;

  constructor(kind: OmniRouteErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'OmniRouteError';
    this.kind = kind;
    this.status = status;
  }
}

export type AdapterOptions = {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  // Plain HTTP to a non-loopback host sends the key unencrypted. Owner opt-in only.
  allowInsecureHttp?: boolean;
};

// maxTokens may only lower the configured output bound (owner tests use a small cap).
export type OmniRouteRequest = { messages: OmniRouteMessage[]; model?: string; maxTokens?: number };

type RequestState = {
  signal: AbortSignal;
  timedOut: () => boolean;
  cleanup: () => void;
};

type ParsedStreamEvent =
  | { type: 'delta'; role?: 'assistant'; content?: string }
  | { type: 'usage'; usage: OmniRouteUsage }
  | { type: 'finish'; finishReason: OmniRouteFinishReason }
  | { type: 'done' };

const defaultTimeoutMs = 30_000;

function validateBound(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid OmniRoute ${name}`);
}

/** Returns the OpenAI-compatible API root, always ending in /v1. */
export function normalizeBaseURL(baseURL: string, allowInsecureHttp = false): string {
  let url: URL;
  try { url = new URL(baseURL); }
  catch { throw new Error('Invalid OmniRoute base URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid OmniRoute base URL');
  }
  if (url.protocol === 'http:' && !allowInsecureHttp && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('Use HTTPS for a non-loopback OmniRoute endpoint');
  let path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) path = path.slice(0, -'/chat/completions'.length);
  if (!path.endsWith('/v1')) path = `${path}/v1`;
  url.pathname = path;
  url.search = '';
  return url.toString().replace(/\/+$/, '');
}

function completionURL(baseURL: string, allowInsecureHttp = false): string {
  return `${normalizeBaseURL(baseURL, allowInsecureHttp)}/chat/completions`;
}

function validateConfig(config: OmniRouteConfig, allowInsecureHttp = false) {
  if (!config || typeof config !== 'object') throw new Error('Invalid OmniRoute configuration');
  if (typeof config.baseURL !== 'string' || !config.baseURL) throw new Error('Invalid OmniRoute base URL');
  if (typeof config.apiKey !== 'string' || !config.apiKey) throw new Error('Invalid OmniRoute API key');
  if (typeof config.model !== 'string' || !config.model) throw new Error('Invalid OmniRoute model');
  validateBound(config.inputBound, 'input bound');
  validateBound(config.outputBound, 'output bound');
  completionURL(config.baseURL, allowInsecureHttp);
}

function validateUsage(value: unknown, config: OmniRouteConfig): OmniRouteUsage {
  if (!value || typeof value !== 'object') throw new OmniRouteError('invalid', 'Upstream usage is missing');
  const usage = value as Record<string, unknown>;
  const prompt = usage.prompt_tokens;
  const completion = usage.completion_tokens;
  const total = usage.total_tokens;
  if (!Number.isSafeInteger(prompt) || !Number.isSafeInteger(completion) || !Number.isSafeInteger(total) ||
      (prompt as number) < 0 || (completion as number) < 0 || (total as number) < 0 ||
      (prompt as number) > config.inputBound || (completion as number) > config.outputBound ||
      (total as number) !== (prompt as number) + (completion as number)) {
    throw new OmniRouteError('invalid', 'Upstream usage exceeds the configured bounds');
  }
  return { prompt_tokens: prompt as number, completion_tokens: completion as number, total_tokens: total as number };
}

function finishReason(value: unknown): OmniRouteFinishReason {
  if (value !== 'stop' && value !== 'length') throw new OmniRouteError('invalid', 'Upstream completion did not finish safely');
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseJSONCompletion(value: unknown, config: OmniRouteConfig): OmniRouteCompletion {
  if (!isRecord(value) || !Array.isArray(value.choices) || value.choices.length !== 1) {
    throw new OmniRouteError('invalid', 'Invalid upstream completion');
  }
  const choice = value.choices[0];
  if (!isRecord(choice) || choice.index !== 0 || !isRecord(choice.message) || choice.message.role !== 'assistant' || typeof choice.message.content !== 'string') {
    throw new OmniRouteError('invalid', 'Invalid upstream completion');
  }
  return {
    content: choice.message.content,
    finishReason: finishReason(choice.finish_reason),
    usage: validateUsage(value.usage, config),
  };
}

function parseSSEEvent(event: string, config: OmniRouteConfig): ParsedStreamEvent[] {
  const data: string[] = [];
  for (const line of event.split(/\r\n|\r|\n/)) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) {
      data.push(line.slice(5).startsWith(' ') ? line.slice(6) : line.slice(5));
    }
  }
  if (!data.length) return [];
  const payload = data.join('\n');
  if (payload === '[DONE]') return [{ type: 'done' }];
  let value: unknown;
  try { value = JSON.parse(payload); }
  catch { throw new OmniRouteError('invalid', 'Invalid upstream SSE data'); }
  if (!isRecord(value) || !Array.isArray(value.choices)) throw new OmniRouteError('invalid', 'Invalid upstream SSE chunk');

  const events: ParsedStreamEvent[] = [];
  const parsedUsage = value.usage !== undefined && value.usage !== null ? validateUsage(value.usage, config) : undefined;
  if (value.choices.length === 0) {
    if (!parsedUsage) throw new OmniRouteError('invalid', 'Invalid upstream SSE usage chunk');
    return [{ type: 'usage', usage: parsedUsage }];
  }
  if (value.choices.length !== 1 || !isRecord(value.choices[0])) throw new OmniRouteError('invalid', 'Invalid upstream SSE choices');
  const choice = value.choices[0];
  if (choice.index !== 0 || !isRecord(choice.delta)) throw new OmniRouteError('invalid', 'Invalid upstream SSE delta');
  const delta = choice.delta;
  if (delta.role !== undefined && delta.role !== 'assistant') throw new OmniRouteError('invalid', 'Invalid upstream SSE role');
  if (delta.content !== undefined && delta.content !== null && typeof delta.content !== 'string') throw new OmniRouteError('invalid', 'Invalid upstream SSE content');
  if (delta.role !== undefined || delta.content !== undefined && delta.content !== null) {
    events.push({ type: 'delta', ...(delta.role !== undefined ? { role: 'assistant' as const } : {}), ...(delta.content !== undefined && delta.content !== null ? { content: delta.content as string } : {}) });
  }
  if (choice.finish_reason !== undefined && choice.finish_reason !== null) events.push({ type: 'finish', finishReason: finishReason(choice.finish_reason) });
  if (parsedUsage) events.push({ type: 'usage', usage: parsedUsage });
  return events;
}

function nextSeparator(buffer: string): { index: number; length: number } | undefined {
  let best: { index: number; length: number } | undefined;
  for (const separator of ['\r\n\r\n', '\n\n', '\r\r']) {
    const index = buffer.indexOf(separator);
    if (index >= 0 && (!best || index < best.index)) best = { index, length: separator.length };
  }
  return best;
}

function requestError(error: unknown, state: RequestState, parent: AbortSignal): OmniRouteError {
  if (state.timedOut()) return new OmniRouteError('timeout', 'OmniRoute request timed out');
  if (parent.aborted || state.signal.aborted) return new OmniRouteError('aborted', 'OmniRoute request aborted');
  if (error instanceof OmniRouteError) return error;
  return new OmniRouteError('upstream', 'OmniRoute request failed');
}

function makeRequestState(parent: AbortSignal, timeoutMs: number): RequestState {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = () => controller.abort();
  if (parent.aborted) controller.abort();
  else parent.addEventListener('abort', abort, { once: true });
  timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  let cleaned = false;
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      if (cleaned) return;
      cleaned = true;
      if (timer) clearTimeout(timer);
      parent.removeEventListener('abort', abort);
      controller.abort();
    },
  };
}

async function openRequest(
  config: OmniRouteConfig,
  request: { messages: OmniRouteMessage[]; model?: string; maxTokens?: number; stream: boolean },
  parent: AbortSignal,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  allowInsecureHttp: boolean,
): Promise<{ response: Response; state: RequestState }> {
  const state = makeRequestState(parent, timeoutMs);
  try {
    const response = await fetchImpl(completionURL(config.baseURL, allowInsecureHttp), {
      method: 'POST',
      redirect: 'error',
      headers: {
        accept: request.stream ? 'text/event-stream' : 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: request.model ?? config.model,
        messages: request.messages,
        stream: request.stream,
        max_tokens: request.maxTokens !== undefined && Number.isSafeInteger(request.maxTokens) && request.maxTokens > 0 ? Math.min(request.maxTokens, config.outputBound) : config.outputBound,
        ...(request.stream ? { stream_options: { include_usage: true } } : {}),
      }),
      signal: state.signal,
    });
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* best effort, never expose upstream content */ }
      throw new OmniRouteError('upstream', 'OmniRoute returned an error', response.status);
    }
    return { response, state };
  } catch (error) {
    const classified = requestError(error, state, parent);
    state.cleanup();
    throw classified;
  }
}

export function createOmniRouteAdapter(config: OmniRouteConfig, options: AdapterOptions = {}) {
  const allowInsecureHttp = options.allowInsecureHttp === true;
  validateConfig(config, allowInsecureHttp);
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Invalid OmniRoute timeout');
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async complete(request: OmniRouteRequest | OmniRouteMessage[], signal: AbortSignal): Promise<OmniRouteCompletion> {
      const normalized = Array.isArray(request) ? { messages: request } : request;
      const { response, state } = await openRequest(config, { ...normalized, stream: false }, signal, timeoutMs, fetchImpl, allowInsecureHttp);
      try {
        let value: unknown;
        try { value = await response.json(); }
        catch { throw new OmniRouteError('invalid', 'Invalid upstream JSON response'); }
        return parseJSONCompletion(value, config);
      } catch (error) {
        throw requestError(error, state, signal);
      } finally {
        state.cleanup();
      }
    },

    async *stream(request: OmniRouteRequest | OmniRouteMessage[], signal: AbortSignal): AsyncGenerator<OmniRouteStreamEvent> {
      const normalized = Array.isArray(request) ? { messages: request } : request;
      const { response, state } = await openRequest(config, { ...normalized, stream: true }, signal, timeoutMs, fetchImpl, allowInsecureHttp);
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let finish: OmniRouteFinishReason | undefined;
      let usage: OmniRouteUsage | undefined;
      let sawDone = false;
      let buffer = '';
      const decoder = new TextDecoder('utf-8', { fatal: true });
      try {
        if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream') || !response.body) {
          throw new OmniRouteError('invalid', 'Invalid upstream SSE response');
        }
        reader = response.body.getReader();
        while (!sawDone) {
          let result: ReadableStreamReadResult<Uint8Array>;
          try { result = await reader.read(); }
          catch (error) { throw requestError(error, state, signal); }
          if (result.value) {
            try { buffer += decoder.decode(result.value, { stream: true }); }
            catch { throw new OmniRouteError('invalid', 'Invalid upstream SSE encoding'); }
            for (;;) {
              const separator = nextSeparator(buffer);
              if (!separator) break;
              const event = buffer.slice(0, separator.index);
              buffer = buffer.slice(separator.index + separator.length);
              const events = parseSSEEvent(event, config);
              for (const parsed of events) {
                if (parsed.type === 'done') {
                  if (sawDone) throw new OmniRouteError('invalid', 'Duplicate upstream SSE terminator');
                  sawDone = true;
                  break;
                }
                if (sawDone) throw new OmniRouteError('invalid', 'Upstream SSE data followed its terminator');
                if (parsed.type === 'usage') {
                  if (usage && JSON.stringify(usage) !== JSON.stringify(parsed.usage)) throw new OmniRouteError('invalid', 'Conflicting upstream usage');
                  usage = parsed.usage;
                } else if (parsed.type === 'finish') {
                  if (finish) throw new OmniRouteError('invalid', 'Duplicate upstream finish reason');
                  finish = parsed.finishReason;
                } else {
                  if (finish) throw new OmniRouteError('invalid', 'Upstream content followed its finish reason');
                  if (parsed.role !== undefined || parsed.content !== undefined) yield parsed;
                }
              }
              if (sawDone) break;
            }
          }
          if (result.done) {
            try { buffer += decoder.decode(); }
            catch { throw new OmniRouteError('invalid', 'Invalid upstream SSE encoding'); }
            if (buffer.trim() !== '') throw new OmniRouteError('invalid', 'Incomplete upstream SSE event');
            break;
          }
        }
        if (!sawDone || !finish || !usage || buffer.trim() !== '') throw new OmniRouteError('invalid', 'Incomplete upstream SSE response');
        yield { type: 'complete', finishReason: finish, usage };
      } catch (error) {
        throw requestError(error, state, signal);
      } finally {
        state.cleanup();
        if (reader) {
          try { void reader.cancel().catch(() => {}); } catch { /* best effort */ }
        }
      }
    },
  };
}

export type OmniRouteAdapter = ReturnType<typeof createOmniRouteAdapter>;
