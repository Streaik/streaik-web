import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { test } from 'node:test';
import { maxCsvPreviewRows, parseCsv, readCsvBlob } from '../packages/themes/src/csv/parseCsv.ts';
import { defaultChatPreferences, normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { activeChatTools, filterLocalToolReplay, runLocalTool } from '../packages/chat/src/localPlugins.ts';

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

test('CSV opts in to one instructions tool without history and the example parses', async () => {
  const route = { mode: 'gateway', endpoint: '/api/chat' };
  assert.deepEqual(activeChatTools(route, defaultChatPreferences.plugins, false, []), []);
  const { plugins } = normalizeChatPreferences({ plugins: ['local-csv'] });
  const tools = activeChatTools(route, plugins, false, []);
  assert.equal(tools.length, 1);
  const [tool] = tools;
  assert.equal(tool.source, 'local');
  assert.equal(tool.definition.name, 'local_csv_instructions');
  assert.deepEqual(tool.definition.inputSchema, { type: 'object', properties: {}, additionalProperties: false, required: [] });
  const result = await runLocalTool(tool, {}, { catalog: [], history: [] });
  assert.deepEqual(Object.keys(result.structuredContent), ['instructions', 'example']);
  const { example } = result.structuredContent;
  const [opening, ...rows] = example.split('\n');
  assert.equal(opening, '```csv');
  assert.equal(rows.pop(), '```');
  assert.deepEqual(parseCsv(rows.join('\n')), {
    kind: 'table', header: ['Name', 'City', 'Note'],
    rows: [['Mila', 'Zwolle', 'Prefers tea, not coffee'], ['Yusuf', 'Leiden', 'Said "hello"']], truncated: false,
  });

  const reply = { type: 'text', text: example };
  const message = { id: 'reply', role: 'assistant', parts: [
    { type: 'dynamic-tool', toolName: tool.definition.name, toolCallId: 'tool', state: 'output-available', output: result }, reply,
  ] };
  assert.deepEqual(filterLocalToolReplay([message], [], false), [{ ...message, parts: [reply] }]);
});
