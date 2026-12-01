import Table from 'react-bootstrap/Table';
import type { CsvTableData } from './types';

export default function BootstrapCsvTable({ label, headers, rows }: CsvTableData) {
  return <Table striped hover size="sm" className="ui-csv-table ui-csv-bootstrap" aria-label={label}>
    <thead><tr>{headers.map(header => <th key={header.id} scope="col" aria-sort={header.sort}>{header.content}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.id}>{row.cells.map(cell => <td key={cell.id}>{cell.value}</td>)}</tr>)}</tbody>
  </Table>;
}
