import { useEffect, useRef, useState } from 'react';
import { shouldExpire } from './countdown-expiration.js';

export function Countdown({ until, onExpire }: { until: string; onExpire?: () => void }) {
  const [now, setNow] = useState(Date.now);
  const callback = useRef(onExpire);
  const expiration = useRef<{ deadline: string; fired: boolean }>({ deadline: until, fired: false });
  callback.current = onExpire;

  useEffect(() => {
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (shouldExpire(expiration.current, until, time)) {
        callback.current?.();
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [until]);

  const remaining = Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));
  return <span data-slot="countdown">{Number.isFinite(remaining) ? `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}` : 'Unavailable'}</span>;
}
