import { Table } from 'antd';
import type { CsvTableRendererProps } from '../contract';
import { AntDesignScope } from '../antdesignTheme';

type CsvRow = { key: string } & Record<string, string>;

export default function AntDesignCsvTable({ scheme, label, headers, rows }: CsvTableRendererProps) {
  const columns = headers.map(header => ({
    title: header.content,
    dataIndex: header.id,
    key: header.id,
    onHeaderCell: () => ({ scope: 'col', 'aria-sort': header.sort }),
  }));
  const data = rows.map(row => Object.assign({ key: row.id }, Object.fromEntries(row.cells.map(cell => [cell.id, cell.value]))) as CsvRow);
  return <AntDesignScope scheme={scheme}>
    <Table size="small" className="ui-csv-table ui-csv-ant" aria-label={label} columns={columns} dataSource={data}
      pagination={false} scroll={{ x: 'max-content' }} />
  </AntDesignScope>;
}
