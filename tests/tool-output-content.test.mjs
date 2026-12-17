import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeToolOutput, filterToolOutputContent } from '../packages/chat/src/toolOutputContent.ts';

const image = { type: 'image', mimeType: 'image/png', data: 'AQID' };
const src = 'data:image/png;base64,AQID';
const text = { type: 'text', text: 'A tool result' };

test('tailored MCP panels cover a mixed result without a redundant Output panel', () => {
  const structuredContent = { country: 'Poland', population: 38_000_000 };
  const payload = { content: [text, image, { type: 'text', text: 'More text' }], structuredContent, isError: false };
  const snapshot = structuredClone(payload);
  const display = describeToolOutput(payload);
  assert.deepEqual(display.structured, structuredContent);
  assert.deepEqual(display.images, [src]);
  assert.deepEqual(display.text, ['A tool result', 'More text']);
  assert.equal(display.output, undefined);
  assert.deepEqual(payload, snapshot);
});

test('residual Output contains only unhandled blocks and fields', () => {
  const link = { type: 'resource_link', uri: 'https://example.test/file.png', mimeType: 'image/png' };
  const audio = { type: 'audio', mimeType: 'audio/wav', data: 'AQID' };
  const extra = { notes: ['metadata'] };
  const display = describeToolOutput({ content: [{ ...text, ...extra }, image, audio, link], structuredContent: {}, trace: 42 });
  assert.deepEqual(display.output, { trace: 42, content: [{ type: 'text', ...extra }, audio, link] });
  assert.deepEqual(display.text, [text.text]);
  assert.deepEqual(display.images, [src]);
});

test('generic, empty, and unrecognized results remain inspectable', () => {
  for (const value of [undefined, null, false, 0, 'failure', [], { content: 'summary' },
    { content: [{ type: 'new-block', detail: true }] }, { content: [], isError: false }]) {
    assert.equal(describeToolOutput(value).output, value);
  }
  assert.deepEqual(describeToolOutput({ content: [], structuredContent: {} }).structured, {});
});

test('image previews are bounded and never convert unsupported or remote content', () => {
  const oversized = { ...image, data: 'A'.repeat(7_000_004) };
  const svg = { ...image, mimeType: 'image/svg+xml' };
  const remote = { ...image, data: 'https://example.test/image' };
  const display = describeToolOutput({ content: [oversized, svg, remote, ...Array(5).fill(image)] });
  assert.deepEqual(display.images, Array(4).fill(src));
  assert.deepEqual(display.output, { content: [oversized, svg, remote, image] });
});

test('MCP errors keep their text reviewable and do not preview images', () => {
  const display = describeToolOutput({ content: [text, image], isError: true });
  assert.equal(display.isError, true);
  assert.deepEqual(display.text, [text.text]);
  assert.deepEqual(display.images, []);
  assert.deepEqual(display.output, { content: [image] });
});

test('embedded resources and resource reads preserve URI metadata without repeating their payload', () => {
  const metadata = { uri: 'fixture://cover', mimeType: 'image/png' };
  const resource = { ...metadata, blob: image.data };
  const embedded = describeToolOutput({ content: [{ type: 'resource', resource }] });
  assert.deepEqual(embedded.images, [src]);
  assert.deepEqual(embedded.output, { content: [{ type: 'resource', resource: metadata }] });
  const standalone = describeToolOutput({ contents: [resource, { uri: 'fixture://description', text: 'A cover' }] });
  assert.deepEqual(standalone.images, [src]);
  assert.deepEqual(standalone.text, ['A cover']);
  assert.deepEqual(standalone.output, { contents: [metadata, { uri: 'fixture://description' }] });
});

test('projects CSV text, original bytes and filenames to one viewer entry instead of the Text tab', () => {
  const meta = { uri: 'urn:file:report', mimeType: 'text/csv' };
  const text = { type: 'resource', resource: { ...meta, text: '\uFEFFa;b\r\n1;2' } };
  const blob = { type: 'resource', resource: { ...meta, blob: '77u/YTtiDQoxOzI=' } };
  const result = describeToolOutput({ type: 'mcp_call', output: JSON.stringify({
    structuredContent: { uri: meta.uri, filename: 'report.csv' }, content: [text, blob, { type: 'text', text: 'summary' }],
  }) });
  assert.equal(result.csv.length, 1);
  assert.equal(result.csv[0].name, 'report.csv');
  assert.equal(result.csv[0].text, text.resource.text);
  assert.equal(result.csv[0].blob, blob.resource.blob);
  assert.deepEqual(result.text, ['summary']);
  assert.deepEqual(result.output.content, [meta, meta].map(resource => ({ type: 'resource', resource })));
  assert.equal(describeToolOutput({ contents: [blob.resource] }).csv.length, 1);
  assert.equal(describeToolOutput([text]).csv.length, 1);
});

test('the model-facing projection omits paired bytes and metadata without modifying the downloadable transcript', () => {
  const meta = { uri: 'urn:file:report', mimeType: 'text/csv' };
  const text = { type: 'resource', resource: { ...meta, text: 'a,b\r\n1,2' } };
  const paired = { type: 'resource', resource: { ...meta, blob: 'YSxiDQoxLDI=' } };
  const other = { type: 'resource', resource: { ...paired.resource, uri: 'urn:file:other' } };
  const output = { content: [text, paired, other], _meta: { keep: true } };
  const messages = [{ role: 'assistant', id: 'answer', parts: [
    { type: 'dynamic-tool', toolCallId: 'tool', state: 'output-available', output },
  ] }];
  const projected = filterToolOutputContent(messages, { text: true })[0].parts[0].output;
  assert.deepEqual(projected, { content: [text, other] });
  assert.deepEqual(messages[0].parts[0].output, { content: [text, paired, other], _meta: { keep: true } });
});
test('Markdown resource previews use the declared MIME and prefer text over equivalent bytes', () => {
  const uri = 'fixture://pages/Project%20notes.md';
  const result = { nextCursor: 'next', contents: [
    { uri, mimeType: 'TEXT/MARKDOWN; charset=utf-8', blob: Buffer.from('# Duplicate').toString('base64') },
    { uri, mimeType: 'text/markdown', text: '# Project notes' },
    { uri: 'urn:guide', name: 'guide.md', mimeType: 'text/x-markdown', blob: Buffer.from('## Café').toString('base64') },
    { uri: 'fixture://pages/plain.md', mimeType: 'text/plain', text: 'Plain text' },
    { uri: 'fixture://pages/bad.md', mimeType: 'text/markdown', blob: '/w==' },
  ] };
  const display = describeToolOutput(result);
  assert.deepEqual(display.markdown, [
    { name: 'Project notes.md', text: '# Project notes', truncated: false },
    { name: 'guide.md', text: '## Café', truncated: false },
  ]);
  assert.equal(display.output.nextCursor, 'next');
  assert.deepEqual(display.text, ['# Project notes', 'Plain text']);
  assert.equal(describeToolOutput({ ...result, isError: true }).markdown, undefined);
  assert.deepEqual(describeToolOutput({ type: 'mcp_call', output: JSON.stringify(result) }).markdown, display.markdown);
});
