import { useRef, useState } from 'react';
import { createGuard, type Boundary } from './core.js';
import { useMounted } from './useMounted.js';

export function useGuardedAction(boundary: Boundary) {
  const mounted = useMounted();
  const current = useRef(boundary);
  current.current = boundary;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const run = useRef<ReturnType<typeof createGuard> | null>(null);
  if (!run.current) run.current = createGuard(mounted, () => current.current, setPending, setError);
  return { run: run.current, pending, error, setError };
}
