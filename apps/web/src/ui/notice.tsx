import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.js';
const variants = cva('rounded-md border p-4', {variants:{variant:{info:'border-border bg-muted',warning:'border-amber-500 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200',error:'border-destructive bg-destructive text-white',success:'border-green-500 bg-green-50 text-green-900 dark:border-green-900/60 dark:bg-green-950/40 dark:text-green-200'}},defaultVariants:{variant:'info'}});
export function Notice({variant,className,...props}: ComponentProps<'div'> & VariantProps<typeof variants>) { return <div data-slot="notice" role={variant === 'error' ? 'alert' : 'status'} className={cn(variants({variant}),className)} {...props}/>; }
