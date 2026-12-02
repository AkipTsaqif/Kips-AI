import { useEffect, useRef, useState } from 'react';
import type { Page } from '../api.js';
import { createPaged, type Boundary } from './core.js';
import { useMounted } from './useMounted.js';

export function usePaged<T>(boundary: Boundary, fetchPage: (cursor?: string) => Promise<Page<T>>, clearOnReloadError = false) {
  const mounted = useMounted();
  const current = useRef({ boundary, fetchPage });
  current.current = { boundary, fetchPage };
  const [items, setItems] = useState<T[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [failedAppend, setFailedAppend] = useState(false);
  const core = useRef<ReturnType<typeof createPaged<T>> | null>(null);
  if (!core.current) {
    core.current = createPaged(mounted, () => current.current.boundary, cursor => current.current.fetchPage(cursor), (page, append) => {
      setItems(previous => append ? [...previous, ...page.items] : page.items);
      setNextCursor(page.nextCursor);
    }, setLoading, value => { setError(value); if (!value) setFailedAppend(false); }, clearOnReloadError, setFailedAppend);
  }
  useEffect(() => {
    const pager = core.current!;
    void pager.reload();
    return () => pager.invalidate();
  }, []);
  function updateItems(update: (items: T[]) => T[]) {
    setItems(update);
  }
  return { items, nextCursor, loading, error, failedAppend, reload: core.current.reload, loadMore: core.current.loadMore, updateItems };
}
