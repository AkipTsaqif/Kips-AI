import { useEffect, useState } from 'react';
import { api, type Key } from '../api.js';
import { formatDate, formatDateTitle } from '../format.js';
import { useGuardedAction } from '../hooks/useGuardedAction.js';
import { useLatest } from '../hooks/useLatest.js';
import { useMounted } from '../hooks/useMounted.js';
import type { VerifiedPortal } from '../usePortalSession.js';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '../ui/alert-dialog.js';
import { Button, buttonVariants } from '../ui/button.js';
import { CopyButton } from '../ui/copy-button.js';
import { DataTable, type DataTableColumn } from '../ui/data-table.js';
import { EmptyState } from '../ui/empty-state.js';
import { Notice } from '../ui/notice.js';
import { PageHeader } from '../ui/page-header.js';
import { StatusBadge } from '../ui/status-badge.js';

export function Keys({ boundary, checking, error: sessionError }: VerifiedPortal) {
  const [keys, setKeys] = useState<Key[]>([]);
  const [secret, setSecret] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const latest = useLatest(boundary);
  const mounted = useMounted();
  const action = useGuardedAction(boundary);

  async function load() {
    const ticket = latest.begin();
    setLoading(true);
    setLoadError('');
    try {
      const result = await api.keys();
      if (ticket.isLatest()) setKeys(result);
    } catch (error) {
      if (ticket.isLatest()) setLoadError(error instanceof Error ? error.message : 'Request failed.');
    } finally {
      if (ticket.isLatest()) setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function create() {
    void action.run(async () => {
      setSecret('');
      const created = await api.createKey();
      if (!mounted() || !boundary.isCurrent()) return;
      setSecret(created.key);
      await load();
    });
  }

  function revoke(id: string) {
    void action.run(async () => {
      await api.revokeKey(id);
      if (mounted() && boundary.isCurrent()) await load();
    });
  }

  const columns: DataTableColumn<Key>[] = [
    { key: 'id', header: 'Key ID', cell: key => <code className="block truncate" title={key.id}>{key.id}</code> },
    { key: 'created', header: 'Created', cell: key => <time title={formatDateTitle(key.created_at)}>{formatDate(key.created_at)}</time> },
    { key: 'status', header: 'Status', cell: key => <StatusBadge status={key.revoked_at ? 'Revoked' : 'Active'} /> },
    { key: 'action', header: 'Action', cell: key => key.revoked_at ? null : (
      <AlertDialog>
        <AlertDialogTrigger asChild><Button variant="ghost" className="text-destructive md:-ml-4" disabled={action.pending}>Revoke</Button></AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke this key?</AlertDialogTitle>
            <AlertDialogDescription>This key will no longer work.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className={buttonVariants({ variant: 'destructive' })} onClick={() => revoke(key.id)}>Revoke key</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ) },
  ];

  return (
    <main inert={checking} aria-busy={checking} style={checking ? { visibility: 'hidden' } : undefined}>
      <section className="min-w-0 space-y-6">
        <PageHeader title="API keys" description="Use a key as a Bearer token. Each key is shown only once." actions={<Button disabled={action.pending} onClick={create}>Create key</Button>} />
        {secret && <Notice><p>New key (shown once)</p><code className="block break-all">{secret}</code><div className="mt-3 flex flex-wrap gap-2"><CopyButton value={secret} label="Copy key" /><Button variant="outline" onClick={() => setSecret('')}>Dismiss key</Button></div></Notice>}
        {(sessionError || loadError || action.error) && <Notice variant="error">{sessionError || action.error || loadError}</Notice>}
        {loading ? <p role="status">Loading keys...</p> : keys.length === 0 ? <EmptyState title="No API keys" description="Create a key to access the API." /> : <DataTable columns={columns} rows={keys} getRowKey={key => key.id} rowProps={key => ({ 'data-testid': `key-${key.id}` })} />}
      </section>
    </main>
  );
}
