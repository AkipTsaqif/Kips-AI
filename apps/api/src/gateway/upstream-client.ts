import { normalizeBaseURL } from './omniroute.js';

export type UpstreamClientConfig = {
  baseURL: string;
  apiKey: string;
  allowInsecureHttp?: boolean;
  trustedPrivateHttp?: boolean;
  timeoutFirstTokenMs?: number;
  timeoutIdleMs?: number;
  timeoutTotalMs?: number;
  fetchImpl?: typeof fetch;
};

export type UpstreamHeaders = {
  upstreamRequestId: string | null;
  upstreamProvider: string | null;
  upstreamCostUsd: string | null;
  upstreamLatencyMs: string | null;
};

export class UpstreamClientError extends Error {
  constructor(readonly kind: 'timeout' | 'aborted' | 'upstream', message: string) {
    super(message);
    this.name = 'UpstreamClientError';
  }
}

/** A response and byte iterator with lifetime, first-byte and idle deadlines.
 * Call close() after reading or rejecting the response. */
export type UpstreamResponse = {
  response: Response;
  headers: UpstreamHeaders;
  bytes(): AsyncGenerator<Uint8Array>;
  close(): void;
};

export function createUpstreamClient(config: UpstreamClientConfig) {
  const url = `${normalizeBaseURL(config.baseURL, config.allowInsecureHttp || config.trustedPrivateHttp)}/chat/completions`;
  if (!config.apiKey) throw new Error('Invalid upstream API key');
  const first = config.timeoutFirstTokenMs ?? 120_000;
  const idle = config.timeoutIdleMs ?? 90_000;
  const total = config.timeoutTotalMs ?? 900_000;
  if (![first, idle, total].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Invalid upstream timeout');
  const fetchImpl = config.fetchImpl ?? fetch;

  return {
    async open(body: unknown, parent: AbortSignal, attribution?: string): Promise<UpstreamResponse> {
      const controller = new AbortController();
      let timedOut = false;
      let closed = false;
      let receivedByte = false;
      let phaseTimer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => controller.abort();
      if (parent.aborted) controller.abort();
      else parent.addEventListener('abort', onAbort, { once: true });
      const expire = () => { timedOut = true; controller.abort(); };
      const totalTimer = setTimeout(expire, total);
      const armPhase = (delay: number) => {
        if (phaseTimer) clearTimeout(phaseTimer);
        phaseTimer = setTimeout(expire, delay);
      };
      armPhase(first);
      const close = () => {
        if (closed) return;
        closed = true;
        clearTimeout(totalTimer);
        if (phaseTimer) clearTimeout(phaseTimer);
        parent.removeEventListener('abort', onAbort);
        controller.abort();
      };
      const classify = () => new UpstreamClientError(timedOut ? 'timeout' : parent.aborted ? 'aborted' : 'upstream', timedOut ? 'Upstream request timed out' : parent.aborted ? 'Upstream request aborted' : 'Upstream request failed');
      try {
        const response = await fetchImpl(url, {
          method: 'POST', redirect: 'error', signal: controller.signal,
          headers: {
            authorization: `Bearer ${config.apiKey}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            ...(attribution ? { 'X-OmniRoute-Session-Id': `kips:${attribution}` } : {}),
          },
          body: JSON.stringify(body),
        });
        const headers = {
          upstreamRequestId: response.headers.get('x-omniroute-request-id'),
          upstreamProvider: response.headers.get('x-omniroute-provider'),
          upstreamCostUsd: response.headers.get('x-omniroute-response-cost'),
          upstreamLatencyMs: response.headers.get('x-omniroute-latency-ms'),
        };
        return {
          response, headers, close,
          async *bytes() {
            if (!response.body) return;
            const reader = response.body.getReader();
            try {
              while (true) {
                const result = await reader.read();
                if (result.done) break;
                if (result.value.byteLength) {
                  receivedByte = true;
                  armPhase(idle);
                  yield result.value;
                }
              }
            } catch { throw classify(); }
            finally {
              try { void reader.cancel().catch(() => {}); } catch { /* best effort */ }
              reader.releaseLock();
            }
          },
        };
      } catch {
        const error = classify();
        close();
        throw error;
      }
    },
  };
}
