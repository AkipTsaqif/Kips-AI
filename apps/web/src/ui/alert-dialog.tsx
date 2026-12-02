import { AlertDialog as Primitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.js';
import { buttonVariants } from './button.js';
export const AlertDialog = Primitive.Root;
export function AlertDialogTrigger(props: ComponentProps<typeof Primitive.Trigger>) { return <Primitive.Trigger data-slot="alert-dialog-trigger" {...props}/>; }
export const AlertDialogPortal = Primitive.Portal;
export function AlertDialogOverlay({className,...props}: ComponentProps<typeof Primitive.Overlay>) { return <Primitive.Overlay data-slot="alert-dialog-overlay" className={cn('fixed inset-0 z-50 bg-black/50',className)} {...props}/>; }
export function AlertDialogContent({className,...props}: ComponentProps<typeof Primitive.Content>) { return <AlertDialogPortal><AlertDialogOverlay/><Primitive.Content data-slot="alert-dialog-content" className={cn('fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-6',className)} {...props}/></AlertDialogPortal>; }
export function AlertDialogHeader({className,...props}: ComponentProps<'div'>) { return <div data-slot="alert-dialog-header" className={cn('space-y-2',className)} {...props}/>; }
export function AlertDialogFooter({className,...props}: ComponentProps<'div'>) { return <div data-slot="alert-dialog-footer" className={cn('flex flex-wrap justify-end gap-2',className)} {...props}/>; }
export function AlertDialogTitle(props: ComponentProps<typeof Primitive.Title>) { return <Primitive.Title data-slot="alert-dialog-title" {...props}/>; }
export function AlertDialogDescription({className,...props}: ComponentProps<typeof Primitive.Description>) { return <Primitive.Description data-slot="alert-dialog-description" className={cn('text-muted-foreground',className)} {...props}/>; }
export function AlertDialogAction({className,...props}: ComponentProps<typeof Primitive.Action>) { return <Primitive.Action data-slot="alert-dialog-action" className={cn(buttonVariants(),className)} {...props}/>; }
export function AlertDialogCancel({className,...props}: ComponentProps<typeof Primitive.Cancel>) { return <Primitive.Cancel data-slot="alert-dialog-cancel" className={cn(buttonVariants({variant:'outline'}),className)} {...props}/>; }
