import type { Tier } from './upstream.js';

export function sanitizeModels(value: unknown, upstream: string, publicModel: string, depth = 0): unknown {
  if (depth > 100) throw new Error('response nesting exceeds limit');
  if (typeof value === 'string') return new ModelTextRewriter(upstream, publicModel).push('', value, true);
  if (Array.isArray(value)) return value.map(item => sanitizeModels(item, upstream, publicModel, depth + 1));
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) result[key] = key === 'model' && typeof item === 'string' ? publicModel : sanitizeModels(item, upstream, publicModel, depth + 1);
    return result;
  }
  return value;
}

/** Holds only a possible prefix of the upstream identifier for each independent text stream. */
export class ModelTextRewriter {
  private carries = new Map<string, string>();
  constructor(private upstream: string, private publicModel: string) {}
  push(key: string, text: string, flush = false): string {
    const input = (this.carries.get(key) ?? '') + text;
    if (!this.upstream || this.upstream === this.publicModel) return input;
    let output = '', i = 0;
    while (i < input.length) {
      const remaining = input.slice(i);
      if (!flush && ((remaining.length < this.publicModel.length && this.publicModel.startsWith(remaining)) ||
        (remaining.length < this.upstream.length && this.upstream.startsWith(remaining)))) break;
      if (remaining.startsWith(this.publicModel)) {
        output += this.publicModel;
        i += this.publicModel.length;
      } else if (remaining.startsWith(this.upstream)) {
        output += this.publicModel;
        i += this.upstream.length;
      } else {
        output += input[i++];
      }
    }
    if (i < input.length) this.carries.set(key, input.slice(i));
    else this.carries.delete(key);
    return output;
  }
  /**
   * Ends a text stream. A held carry that is only the start of the upstream id is dropped,
   * normal or abnormal end: emitting it would expose part of the upstream id (owner rule: the
   * upstream id never reaches a customer). `abnormal` is kept for callers and logging.
   */
  flush(key: string, _abnormal = false): string {
    const carry = this.carries.get(key) ?? '';
    if (carry && this.upstream.startsWith(carry) && !this.publicModel.startsWith(carry)) {
      this.carries.delete(key);
      return '';
    }
    return this.push(key, '', true);
  }
  keys(): string[] { return [...this.carries].filter(([, value]) => value).map(([key]) => key); }
}

const abbreviations: Record<Tier, string> = {
  regular: 'reg',
  premium: 'pre',
  unrestricted: 'unc',
};

/** Return the customer-facing name for an upstream model in a connected tier. */
export function publicModelName(tier: Tier, upstreamId: string): string {
  return `kips/${abbreviations[tier]}/${upstreamId.slice(upstreamId.lastIndexOf('/') + 1)}`;
}
