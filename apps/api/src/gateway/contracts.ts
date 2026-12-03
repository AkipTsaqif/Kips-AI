// Shared contracts between the gateway routes, the upstream client, billing and
// statistics. Every work package builds on these types; change them only in the
// foundation so parallel packages stay compatible.
import { createHmac } from 'node:crypto';
import type { Tier } from './upstream.js';

export type Endpoint = 'chat' | 'embeddings' | 'messages' | 'responses';
export type CallSource = 'api' | 'playground';

/** One metered upstream call, decided before any upstream byte is sent. */
export type MeteredCall = {
  id: string;
  accountId: string;
  apiKeyId?: string | null;
  tier: Tier;
  model: string;
  endpoint: Endpoint;
  source: CallSource;
  /** Estimated prompt tokens used for the hold (P2 `gateway/estimate.ts`). */
  holdInput: bigint;
  /** Output tokens held: min(requested max, tier output bound) or the tier default output hold. */
  holdOutput: bigint;
  /** Tier reservation ceilings (snapshot, informational). */
  inputBound: bigint;
  outputBound: bigint;
};

/** Token usage reported by the upstream for a finished call. */
export type UsageReport = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number | null;
  reasoningTokens?: number | null;
  /** True when the upstream estimated usage instead of the provider reporting it. */
  estimated?: boolean;
  upstreamCostUsd?: string | null;
  upstreamProvider?: string | null;
  upstreamRequestId?: string | null;
};

/** Timing and outcome facts recorded for the customer request log. */
export type RequestStats = {
  latencyMs?: number | null;
  ttftMs?: number | null;
  streamed?: boolean;
  cancelled?: boolean;
  finishReason?: string | null;
  nativeFinishReason?: string | null;
  errorCode?: string | null;
};

/**
 * OpenRouter/OpenAI-compatible error. `type` keeps the existing OpenAI-style
 * envelope (`{ error: { message, type, code } }`) that current clients rely on;
 * `metadata` carries optional extra detail (never prompts, keys or upstream bodies).
 */
export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    message: string,
    readonly code?: string,
    readonly metadata?: Record<string, unknown>,
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'GatewayError';
  }

  toBody() {
    return { error: { message: this.message, type: this.type, ...(this.code ? { code: this.code } : {}), ...(this.metadata ? { metadata: this.metadata } : {}) } };
  }
}

export function sendGatewayError(reply: import('fastify').FastifyReply, error: GatewayError) {
  if (error.retryAfter !== undefined) reply.header('Retry-After', String(error.retryAfter));
  return reply.code(error.status).send(error.toBody());
}

/** Stable, non-reversible customer identifier sent to OmniRoute for cost attribution. */
export function attributionId(accountId: string, secret: string) {
  return createHmac('sha256', secret).update(`kips-attribution:${accountId}`).digest('hex').slice(0, 32);
}
