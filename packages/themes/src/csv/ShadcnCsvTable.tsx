import type { ComponentPropsWithoutRef } from 'react';
import type { CsvTableData } from './types';

// The shadcn Table pattern uses semantic elements with an adapter-owned styling layer.
function Table(props: ComponentPropsWithoutRef<'table'>) {
  return <table {...props} className="ui-csv-table ui-csv-shadcn" />;
}

export default function ShadcnCsvTable({ label, headers, rows }: CsvTableData) {
  return <Table aria-label={label}>
    <thead><tr>{headers.map(header => <th key={header.id} scope="col" aria-sort={header.sort}>{header.content}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.id}>{row.cells.map(cell => <td key={cell.id}>{cell.value}</td>)}</tr>)}</tbody>
  </Table>;
}
