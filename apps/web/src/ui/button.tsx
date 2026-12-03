import { Slot } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.js';
export const buttonVariants = cva('inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0', { variants: { variant: { primary: 'bg-primary text-primary-foreground', secondary: 'bg-secondary text-secondary-foreground', outline: 'border border-border bg-background', ghost: 'hover:bg-accent', destructive: 'bg-destructive text-white', link: 'text-primary underline' }, size: { sm: 'h-8 px-3', md: 'h-9 px-4', icon: 'size-9' } }, defaultVariants: { variant: 'primary', size: 'md' } });
export function Button({ className, variant, size, asChild, ...props }: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) { const Comp = asChild ? Slot.Root : 'button'; return <Comp data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />; }
