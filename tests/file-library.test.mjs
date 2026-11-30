import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conversationFiles, pickLibraryFile } from '../packages/chat/src/fileLibrary.ts';
import { outputAttachmentsByReply } from '../packages/chat/src/outputAttachments.ts';

const file = (filename, url, mediaType = 'text/plain') => ({ type: 'file', filename, url, mediaType });
const resource = (uri, contents, mimeType) => ({ type: 'resource', resource: { uri, mimeType, ...contents } });
const tool = (toolCallId, output, preliminary) => ({ type: 'dynamic-tool', toolName: 'read', toolCallId, state: 'output-available', output, preliminary });

test('conversation files project UI parts and embedded MCP output without changing history', async () => {
  const messages = [
    { id: 'question', role: 'user', parts: [
      { type: 'text', text: 'Not an attachment' },
      file('in.txt', 'data:text/plain;base64,SGVsbG8='),
      file('unsafe.txt', 'javascript:void(0)'),
      { type: 'text', text: '\n\nFile: "notes.md"\nNotes', providerMetadata: { streaik: { attachmentName: 'notes.md' } } },
    ] },
    { id: 'tool', role: 'assistant', parts: [
      tool('partial', { content: [resource('file:///partial.txt', { text: 'partial' })] }, true),
      tool('failed', { isError: true, content: [resource('file:///failed.txt', { text: 'failed' })] }),
      tool('complete', { content: [
        resource('file:///empty.txt', { text: '' }),
        resource('file:///summary.md', { text: 'Résumé' }, 'text/markdown'),
        resource('file:///report.pdf', { blob: 'AAEC' }, 'application/pdf'),
        { type: 'resource_link', uri: 'https://example.test/open.pdf', name: 'open.pdf', mimeType: 'application/pdf' },
      ] }),
    ] },
    { id: 'answer', role: 'assistant', parts: [
      tool('wrapped', { type: 'mcp_call', output: JSON.stringify({ content: [resource('file:///report.pdf', { text: 'preview' })] }) }),
      file('out.txt', 'data:text/plain,Written%20by%20chat'),
      file('remote.txt', 'https://example.test/remote.txt'),
    ] },
  ];
  const history = [{ id: 'chat-1', messages }];
  const original = structuredClone(history);
  const entries = conversationFiles(history);
  const byName = new Map(entries.map(entry => [entry.name, entry]));
  assert.deepEqual([...byName.keys()].sort(), ['empty.txt', 'in.txt', 'notes.md', 'open.pdf', 'out.txt', 'remote.txt', 'report.pdf', 'summary.md']);
  assert.equal(entries.filter(file => file.name === 'report.pdf').length, 1);
  assert.equal(byName.get('notes.md').source, 'input');
  assert.equal(byName.get('summary.md').source, 'output');
  const pick = name => pickLibraryFile(byName.get(name), new AbortController().signal);
  assert.equal(await (await pick('notes.md')).text(), 'Notes');
  assert.equal(await (await pick('summary.md')).text(), 'Résumé');
  assert.equal(await (await pick('out.txt')).text(), 'Written by chat');
  assert.equal((await pick('empty.txt')).size, 0);
  assert.deepEqual([...new Uint8Array(await (await pick('report.pdf')).arrayBuffer())], [0, 1, 2]);
  assert.deepEqual(await pick('remote.txt'), { url: 'https://example.test/remote.txt', name: 'remote.txt', mediaType: 'text/plain' });
  await assert.rejects(pick('open.pdf'), /No local file content/);
  assert.equal(outputAttachmentsByReply(messages).get('answer').some(entry => entry.name === 'summary.md'), false);
  assert.deepEqual(history, original);
  assert.deepEqual(conversationFiles([]), []);
});
