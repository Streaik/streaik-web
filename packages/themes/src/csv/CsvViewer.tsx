import {
  columnFilteringFeature, columnVisibilityFeature, createFilteredRowModel, createPaginatedRowModel, createSortedRowModel,
  filterFn_includesString, globalFilteringFeature, rowPaginationFeature, rowSortingFeature, sortFn_alphanumeric,
  tableFeatures, useTable,
} from '@tanstack/react-table';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Button } from '../index';
import type { ThemeAdapter, ThemeEnv } from '../contract';
import { maxCsvPreviewBytes, parseCsv, readCsvBlob } from './parseCsv';
import type { CsvViewerProps } from './types';
import './csv.css';

type Props = CsvViewerProps & { renderer: ThemeAdapter['CsvTable']; env: ThemeEnv };
const identity = (key: string) => key;
const empty: string[][] = [];
const features = tableFeatures({
  columnFilteringFeature, columnVisibilityFeature, globalFilteringFeature, rowPaginationFeature, rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  filterFns: { includesString: filterFn_includesString },
  sortFns: { alphanumeric: sortFn_alphanumeric },
});
type Loaded = { source: Blob; text: string | null };

function fileName(source: Props['source'], name?: string) {
  const original = typeof source !== 'string' && 'name' in source && typeof source.name === 'string' ? source.name : undefined;
  return (name ?? original)?.split(/[/\\]/).at(-1)?.replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, '').trim().replace(/\.+$/, '').slice(0, 180) || 'attachment.csv';
}

function download(source: Props['source'], name: string, mediaType: string) {
  const blob = typeof source === 'string' ? new Blob([source], { type: mediaType }) : source;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export default function CsvViewer({ source, previewText, filename, mediaType, showDownload = true, translate: t = identity, renderer: Table, env }: Props) {
  const name = fileName(source, filename);
  const [loaded, setLoaded] = useState<Loaded>();
  const tooLarge = typeof source !== 'string' && source.size > maxCsvPreviewBytes;
  useEffect(() => {
    if (typeof source === 'string' || previewText !== undefined || tooLarge) return;
    let current = true;
    void readCsvBlob(source).then(text => { if (current) setLoaded({ source, text }); },
      () => { if (current) setLoaded({ source, text: null }); });
    return () => { current = false; };
  }, [source, previewText, tooLarge]);
  const text = typeof source === 'string' ? source : previewText ?? (loaded?.source === source ? loaded.text : undefined);
  const parsed = useMemo(() => tooLarge ? { kind: 'limit' } as const
    : text === null ? { kind: 'invalid' } as const : text === undefined ? { kind: 'loading' } as const : parseCsv(text), [text, tooLarge]);

  const [sorting, setSorting] = useState<SortingState>([]);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  useEffect(() => { setSorting([]); setSearch(''); }, [source]);
  const columns = useMemo<ColumnDef<typeof features, string[]>[]>(() => parsed.kind === 'table' ? parsed.header.map((label, index) => ({
    id: String(index), header: label || `${t('Column')} ${index + 1}`, accessorFn: row => row[index] ?? '',
    sortFn: 'alphanumeric', sortDescFirst: false,
  })) : [], [parsed, t]);
  const table = useTable({
    features,
    data: parsed.kind === 'table' ? parsed.rows : empty, columns,
    state: { sorting, globalFilter: deferredSearch.trim() }, onSortingChange: setSorting, enableMultiSort: false,
    globalFilterFn: 'includesString',
    initialState: { pagination: { pageIndex: 0, pageSize: 25 } },
  });
  const { pageIndex, pageSize } = table.state.pagination;
  const count = table.getFilteredRowModel().rows.length;
  const pages = table.getPageCount();
  const headers = table.getFlatHeaders().map(({ column, id }) => {
    const order = column.getIsSorted();
    const sort = order === 'asc' ? 'ascending' as const : order === 'desc' ? 'descending' as const : undefined;
    return { id, sort, content: <Button className="ui-csv-sort" variant="subtle" onClick={column.getToggleSortingHandler()}>
      {String(column.columnDef.header)} <span aria-hidden="true">{order === 'asc' ? '↑' : order === 'desc' ? '↓' : '↕'}</span>
    </Button> };
  });
  const rows = table.getRowModel().rows.map(row => ({ id: row.id,
    cells: row.getVisibleCells().map(cell => ({ id: cell.id, value: cell.getValue<string>() })),
  }));

  return <section className="ui-csv-viewer" aria-label={name}>
    <div className="ui-csv-toolbar">
      <strong className="ui-csv-filename" title={name}>{name}</strong>
      {parsed.kind === 'table' && <input className="ui-csv-search" type="search" value={search}
        aria-label={t('Search CSV')} placeholder={t('Search CSV')} onChange={event => setSearch(event.currentTarget.value)} />}
      {showDownload && <Button onClick={() => download(source, name, mediaType ?? 'text/csv;charset=utf-8')}>{t('Download CSV')}</Button>}
    </div>
    {parsed.kind === 'table' ? <>
      {parsed.truncated && <p role="status">{t('This preview shows only the first rows or columns. Download the CSV for the full file.')}</p>}
      <div className="ui-csv-scroll" role="region" aria-label={t('CSV data')} tabIndex={0}>
        <Table {...env} label={name} headers={headers} rows={rows} />
      </div>
      {count === 0 && <p role="status">{deferredSearch.trim() ? t('No matching rows.') : t('This CSV has no data rows.')}</p>}
      <div className="ui-csv-pagination">
        <label>{t('Rows per page')}{' '}<select value={pageSize} onChange={event => table.setPageSize(Number(event.currentTarget.value))}>
          {[10, 25, 50, 100].map(size => <option key={size} value={size}>{size}</option>)}
        </select></label>
        <div className="ui-csv-pages">
          <Button variant="subtle" aria-label={t('Previous CSV page')} disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}><span aria-hidden="true">‹</span></Button>
          <span role="status" aria-label={t('CSV page')}>{pages ? `${pageIndex + 1} / ${pages}` : '0 / 0'}</span>
          <Button variant="subtle" aria-label={t('Next CSV page')} disabled={!table.getCanNextPage()}
            onClick={() => table.nextPage()}><span aria-hidden="true">›</span></Button>
        </div>
      </div>
    </> : <p role="status">{t(parsed.kind === 'loading' ? 'Loading CSV…' : parsed.kind === 'empty' ? 'This CSV is empty.'
      : parsed.kind === 'limit' ? 'This CSV is too large to preview. You can still download it.'
        : 'Could not read this CSV. You can still download it.')}</p>}
  </section>;
}
