import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.js';
export const badgeVariants = cva('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', { variants: { variant: { neutral: 'bg-muted text-muted-foreground', amber: 'bg-amber-100 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200', blue: 'bg-blue-100 text-blue-900 dark:bg-blue-950/40 dark:text-blue-200', green: 'bg-green-100 text-green-900 dark:bg-green-950/40 dark:text-green-200', red: 'bg-red-100 text-red-900 dark:bg-red-950/40 dark:text-red-200' } }, defaultVariants: { variant: 'neutral' } });
export function Badge({ className, variant, ...props }: ComponentProps<'span'> & VariantProps<typeof badgeVariants>) { return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />; }
