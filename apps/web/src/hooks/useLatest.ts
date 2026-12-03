import { useEffect, useRef } from 'react';
import { createLatest, type Boundary } from './core.js';
import { useMounted } from './useMounted.js';

export function useLatest(boundary: Boundary) {
  const mounted = useMounted();
  const current = useRef(boundary);
  current.current = boundary;
  const latest = useRef<ReturnType<typeof createLatest> | null>(null);
  if (!latest.current) latest.current = createLatest(mounted, () => current.current);
  useEffect(() => () => latest.current?.invalidate(), []);
  return latest.current;
}
