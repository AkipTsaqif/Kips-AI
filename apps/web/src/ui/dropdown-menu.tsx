import { DropdownMenu as Primitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.js';
export const DropdownMenu = Primitive.Root;
export function DropdownMenuTrigger(props: ComponentProps<typeof Primitive.Trigger>) { return <Primitive.Trigger data-slot="dropdown-menu-trigger" {...props}/>; }
export function DropdownMenuGroup(props: ComponentProps<typeof Primitive.Group>) { return <Primitive.Group data-slot="dropdown-menu-group" {...props}/>; }
export const DropdownMenuPortal = Primitive.Portal;
export const DropdownMenuSub = Primitive.Sub;
export const DropdownMenuRadioGroup = Primitive.RadioGroup;
export function DropdownMenuContent({className,sideOffset=4,...props}: ComponentProps<typeof Primitive.Content>) { return <Primitive.Portal><Primitive.Content data-slot="dropdown-menu-content" sideOffset={sideOffset} className={cn('z-50 min-w-40 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md',className)} {...props}/></Primitive.Portal>; }
export function DropdownMenuItem({className,...props}: ComponentProps<typeof Primitive.Item>) { return <Primitive.Item data-slot="dropdown-menu-item" className={cn('cursor-default rounded-sm px-2 py-1.5 text-sm outline-none focus:bg-accent data-disabled:opacity-50',className)} {...props}/>; }
export function DropdownMenuLabel({className,...props}: ComponentProps<typeof Primitive.Label>) { return <Primitive.Label data-slot="dropdown-menu-label" className={cn('px-2 py-1.5 text-sm font-semibold',className)} {...props}/>; }
export function DropdownMenuSeparator({className,...props}: ComponentProps<typeof Primitive.Separator>) { return <Primitive.Separator data-slot="dropdown-menu-separator" className={cn('my-1 h-px bg-border',className)} {...props}/>; }
