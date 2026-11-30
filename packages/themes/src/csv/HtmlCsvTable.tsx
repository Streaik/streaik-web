import type { CsvTableData } from './types';

export default function HtmlCsvTable({ label, headers, rows }: CsvTableData) {
  return <table className="ui-csv-table ui-csv-html" aria-label={label}>
    <thead><tr>{headers.map(header => <th key={header.id} scope="col" aria-sort={header.sort}>{header.content}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.id}>{row.cells.map(cell => <td key={cell.id}>{cell.value}</td>)}</tr>)}</tbody>
  </table>;
}
