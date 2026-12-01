export type GatewayLimits = { requestsPerMinute: number; concurrency: number };
export type Admission = { accepted: true; release: () => void } | { accepted: false; code: 'rate_limit' | 'concurrency_limit'; retryAfter: number };

/** Per-process limits require exclusive gateway ownership. Starts count even when interrupted. */
export function createAdmissionLimiter(limits: GatewayLimits, now: () => number = Date.now) {
  if (!Number.isSafeInteger(limits.requestsPerMinute) || limits.requestsPerMinute < 1 || !Number.isSafeInteger(limits.concurrency) || limits.concurrency < 1) throw new Error('Invalid gateway limits');
  const accounts = new Map<string, { starts: number[]; active: number }>();
  return {
    admit(accountId: string): Admission {
      const time = now();
      const account = accounts.get(accountId) ?? { starts: [], active: 0 };
      account.starts = account.starts.filter(start => start > time - 60_000);
      if (account.starts.length >= limits.requestsPerMinute) return { accepted: false, code: 'rate_limit', retryAfter: Math.max(1, Math.ceil((account.starts[0] + 60_000 - time) / 1000)) };
      if (account.active >= limits.concurrency) return { accepted: false, code: 'concurrency_limit', retryAfter: 1 };
      account.starts.push(time);
      account.active++;
      accounts.set(accountId, account);
      let released = false;
      return { accepted: true, release() { if (!released) { released = true; account.active--; } } };
    },
  };
}
