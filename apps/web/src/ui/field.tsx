import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn.js';

export function Label({ className, ...props }: ComponentProps<'label'>) {
  return <label data-slot="label" className={cn('text-sm font-medium', className)} {...props} />;
}

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input data-slot="input" className={cn('w-full rounded-md border border-border bg-background px-3 py-2', className)} {...props} />;
}

export function Field({ label, hint, error, id, ...props }: ComponentProps<'input'> & { label: ReactNode; hint?: ReactNode; error?: ReactNode }) {
  const generated = useId();
  const inputId = id ?? generated;
  const described = [props['aria-describedby'], hint && `${inputId}-hint`, error && `${inputId}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <div data-slot="field" className="space-y-1">
      <Label htmlFor={inputId}>{label}</Label>
      <Input {...props} id={inputId} aria-describedby={described} aria-invalid={error ? true : props['aria-invalid']} />
      {hint && <p id={`${inputId}-hint`} className="text-sm text-muted-foreground">{hint}</p>}
      {error && <p id={`${inputId}-error`} className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
