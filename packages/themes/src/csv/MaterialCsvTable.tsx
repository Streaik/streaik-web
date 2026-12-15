import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import type { CsvTableRendererProps } from '../contract';
import { MaterialScope } from '../materialTheme';

export default function MaterialCsvTable({ scheme, label, headers, rows }: CsvTableRendererProps) {
  return <MaterialScope scheme={scheme}>
    <Table size="small" className="ui-csv-table ui-csv-material" aria-label={label} sx={{ width: 'max-content' }}>
      <TableHead><TableRow>{headers.map(header => <TableCell key={header.id} scope="col" aria-sort={header.sort}>
        {header.content}
      </TableCell>)}</TableRow></TableHead>
      <TableBody>{rows.map(row => <TableRow key={row.id} hover>
        {row.cells.map(cell => <TableCell key={cell.id}>{cell.value}</TableCell>)}
      </TableRow>)}</TableBody>
    </Table>
  </MaterialScope>;
}
