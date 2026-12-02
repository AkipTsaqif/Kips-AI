import { ChevronDown } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.js';

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <div className="relative">
    <select data-slot="select" className={cn('w-full appearance-none rounded-md border border-border bg-background px-3 py-2 pr-10 text-foreground dark:[color-scheme:dark] [&>option]:bg-background [&>option]:text-foreground', className)} {...props} />
    <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
  </div>;
}
