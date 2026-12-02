import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../lib/cn.js';

export type DataTableColumn<T> = { key: string; header: ReactNode; label?: ReactNode; cell: (row: T) => ReactNode };

export function DataTable<T>({ columns, rows, getRowKey, rowProps }: {
  columns: DataTableColumn<T>[];
  rows: T[];
  getRowKey: (row: T) => string;
  rowProps?: (row: T, index: number) => HTMLAttributes<HTMLTableRowElement> & Record<`data-${string}`, string | undefined>;
}) {
  return (
    <div data-slot="data-table" className="min-w-0">
      <table className="hidden w-full table-fixed md:table">
        <thead><tr>{columns.map(column => <th key={column.key} scope="col" className="text-left">{column.header}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, index) => (
            <tr {...rowProps?.(row, index)} key={getRowKey(row)}>
              {columns.map(column => <td key={column.key} className="break-words">{column.cell(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="space-y-4 md:hidden">
        {rows.map((row, index) => {
          const props = rowProps?.(row, index);
          return (
            <div {...props} key={getRowKey(row)} className={cn('min-w-0 rounded-md border border-border p-4', props?.className)}>
              {columns.map(column => (
                <div key={column.key} className="min-w-0 break-words">
                  <span className="text-muted-foreground">{column.label ?? column.header}: </span>{column.cell(row)}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
