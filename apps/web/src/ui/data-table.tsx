import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../lib/cn.js';

export type DataTableColumn<T> = { key: string; header: ReactNode; label?: ReactNode; align?: 'left' | 'right'; mobileHeader?: boolean; cell: (row: T) => ReactNode };

export function DataTable<T>({ columns, rows, getRowKey, rowProps }: {
  columns: DataTableColumn<T>[];
  rows: T[];
  getRowKey: (row: T) => string;
  rowProps?: (row: T, index: number) => HTMLAttributes<HTMLTableRowElement> & Record<`data-${string}`, string | undefined>;
}) {
  return (
    <div data-slot="data-table" className="min-w-0">
      <div className="hidden overflow-hidden rounded-lg border md:block">
      <table className="w-full table-fixed text-sm">
        <thead className="bg-muted/50"><tr>{columns.map(column => <th key={column.key} scope="col" className={cn("px-3 py-2 text-xs font-medium text-muted-foreground", column.align === "right" ? "text-right" : "text-left")}>{column.header}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, index) => {
            const props = rowProps?.(row, index);
            return <tr {...props} key={getRowKey(row)} className={cn('border-t hover:bg-muted/50', props?.className)}>
              {columns.map(column => <td key={column.key} data-cell={column.key} data-label={column.key} className={cn('break-words px-3 py-2', column.align === 'right' ? 'text-right' : 'text-left')}>{column.cell(row)}</td>)}
            </tr>;
          })}
        </tbody>
      </table>
      </div>
      <div className="space-y-3 md:hidden">
        {rows.map((row, index) => {
          const props = rowProps?.(row, index);
          const headers = columns.filter(column => column.mobileHeader);
          return (
            <div {...props} key={getRowKey(row)} className={cn('min-w-0 space-y-1 rounded-md border border-border p-3 text-sm', props?.className)}>
              {headers.length > 0 && <div className="mb-2 flex min-w-0 items-center justify-between gap-2">
                {headers.map(column => <div key={column.key} data-cell={column.key} data-label={column.key} className="min-w-0">{column.cell(row)}</div>)}
              </div>}
              {columns.filter(column => !column.mobileHeader).map(column => {
                const value = column.cell(row);
                if (value == null || typeof value === 'boolean' || value === '') return null;
                return <div key={column.key} className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-2">
                  <span className="text-muted-foreground">{column.label ?? column.header}</span><div data-cell={column.key} data-label={column.key} className="min-w-0 break-words text-right">{value}</div>
                </div>;
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
