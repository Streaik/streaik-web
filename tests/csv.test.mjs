import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { test } from 'node:test';
import { maxCsvPreviewRows, parseCsv, readCsvBlob } from '../packages/themes/src/csv/parseCsv.ts';

test('CSV preview parses semicolon separators, multiline and escaped cells, and keeps IDs as strings', () => {
  const parsed = parseCsv('\uFEFFCode;Notes;Code\r\n001;"first\r\nsecond; ""quoted""";0004\r\n');
  assert.equal(parsed.kind, 'table');
  assert.deepEqual(parsed.header, ['Code', 'Notes', 'Code']);
  assert.deepEqual(parsed.rows, [['001', 'first\r\nsecond; "quoted"', '0004']]);
  assert.equal(parsed.truncated, false);
});

test('the shared CSV engine reads File bytes, including BOM, without modifying the download source', async () => {
  const bytes = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('City,ID\r\nZürich,0003', 'utf16le')]);
  const source = new File([bytes], 'upload.csv', { type: 'text/csv' });
  const parsed = parseCsv(await readCsvBlob(source));
  assert.equal(parsed.kind, 'table');
  assert.deepEqual(parsed.rows, [['Zürich', '0003']]);
  assert.deepEqual(Buffer.from(await source.arrayBuffer()), bytes);
});

test('CSV caps preview rows and distinguishes empty and malformed input', () => {
  assert.equal(parseCsv('').kind, 'empty');
  assert.equal(parseCsv('name,city\n"unterminated,Utrecht').kind, 'invalid');
  const parsed = parseCsv('id,label\n' + 'x,y\n'.repeat(maxCsvPreviewRows + 5));
  assert.equal(parsed.kind, 'table');
  assert.equal(parsed.rows.length, maxCsvPreviewRows);
  assert.equal(parsed.truncated, true);
});
