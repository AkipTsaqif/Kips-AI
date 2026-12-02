import { useEffect, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { Button } from './button.js';

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);

  useEffect(() => {
    return () => {
      generation.current++;
      clearTimeout(timer.current);
    };
  }, []);

  async function copy() {
    const current = generation.current;
    try {
      await navigator.clipboard.writeText(value);
      if (generation.current !== current) return;
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      if (generation.current === current) setCopied(false);
    }
  }

  return (
    <Button data-slot="copy-button" type="button" variant="outline" aria-label={copied ? 'Copied' : label} onClick={copy}>
      <Copy aria-hidden="true" />
      {copied ? 'Copied' : label}
    </Button>
  );
}
