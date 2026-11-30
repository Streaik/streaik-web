import { Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow } from '@fluentui/react-table';
import type { CsvTableData } from './types';

export default function FluentCsvTable({ label, headers, rows }: CsvTableData) {
  return <Table className="ui-csv-table ui-csv-fluent" aria-label={label} size="small">
    <TableHeader><TableRow>{headers.map(header => <TableHeaderCell key={header.id} aria-sort={header.sort}>{header.content}</TableHeaderCell>)}</TableRow></TableHeader>
    <TableBody>{rows.map(row => <TableRow key={row.id}>{row.cells.map(cell => <TableCell key={cell.id}>{cell.value}</TableCell>)}</TableRow>)}</TableBody>
  </Table>;
}
