import type { Page } from '../api.js';

export type Boundary = { isCurrent(): boolean };
export type Ticket = { isLatest(): boolean };

export function createLatest(isMounted: () => boolean, getBoundary: () => Boundary) {
  let sequence = 0;
  return {
    begin(): Ticket {
      const version = ++sequence;
      const boundary = getBoundary();
      return { isLatest: () => version === sequence && isMounted() && boundary.isCurrent() };
    },
    invalidate() { sequence++; },
  };
}

export function createGuard(isMounted: () => boolean, getBoundary: () => Boundary, setPending: (value: boolean) => void, setError: (value: string) => void) {
  let busy = false;
  return async (fn: () => Promise<void>) => {
    const boundary = getBoundary();
    if (busy || !isMounted() || !boundary.isCurrent()) return;
    busy = true;
    setError('');
    setPending(true);
    try {
      await fn();
    } catch (error) {
      if (isMounted() && boundary.isCurrent()) setError(error instanceof Error ? error.message : 'Request failed.');
    } finally {
      busy = false;
      if (isMounted()) setPending(false);
    }
  };
}

export function createPaged<T>(isMounted: () => boolean, getBoundary: () => Boundary, fetchPage: (cursor?: string) => Promise<Page<T>>, apply: (page: Page<T>, append: boolean) => void, setLoading: (value: boolean) => void, setError: (value: string) => void, clearOnReloadError = false, onFailure?: (append: boolean) => void) {
  const latest = createLatest(isMounted, getBoundary);
  let reloadBusy: object | null = null;
  let moreBusy: object | null = null;
  let generation = 0;
  let cursor: string | null = null;
  async function load(append: boolean) {
    if (!isMounted() || !getBoundary().isCurrent() || (append ? moreBusy || reloadBusy || cursor === null : reloadBusy)) return;
    const flight = {};
    if (append) moreBusy = flight;
    else { reloadBusy = flight; moreBusy = null; }
    const run = ++generation;
    const ticket = latest.begin();
    setLoading(true);
    setError('');
    try {
      const result = await fetchPage(append ? cursor! : undefined);
      if (ticket.isLatest()) {
        cursor = result.nextCursor;
        apply(result, append);
      }
    } catch (error) {
      if (ticket.isLatest()) {
        setError(error instanceof Error ? error.message : 'Request failed.');
        onFailure?.(append);
        if (!append && clearOnReloadError) {
          cursor = null;
          apply({ items: [], nextCursor: null }, false);
        }
      }
    } finally {
      if (append && moreBusy === flight) moreBusy = null;
      if (!append && reloadBusy === flight) reloadBusy = null;
      if (run === generation && isMounted() && ticket.isLatest()) setLoading(false);
    }
  }
  return {
    reload: () => load(false),
    loadMore: () => load(true),
    invalidate() { latest.invalidate(); generation++; reloadBusy = null; moreBusy = null; cursor = null; },
  };
}
