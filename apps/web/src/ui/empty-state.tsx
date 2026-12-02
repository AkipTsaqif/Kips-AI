import type { ReactNode } from 'react';
export function EmptyState({title, description, actions}: {title: ReactNode; description?: ReactNode; actions?: ReactNode}) { return <div data-slot="empty-state" className="rounded-md border border-border p-8 text-center"><h2 className="font-semibold">{title}</h2>{description && <p className="text-muted-foreground">{description}</p>}{actions}</div>; }
