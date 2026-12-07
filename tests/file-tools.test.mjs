import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conversationFiles } from '../packages/chat/src/fileLibrary.ts';
import { canExtractFileText, extractFileText } from '../packages/chat/src/fileText.ts';
import { activeChatTools, filesPluginId, localPlugins, runLocalTool } from '../packages/chat/src/localPlugins.ts';

const route = { mode: 'gateway', endpoint: '/api/chat' };
const active = (enabled, history = true, files = true) => activeChatTools(route, enabled, history, [], false, undefined, true, { files });

test('file conversion keeps text support and only enables image OCR on request', async () => {
  assert.equal(canExtractFileText('image/png'), false);
  assert.equal(canExtractFileText('image/png', true), true);
  assert.equal(canExtractFileText('image/svg+xml', true), false);
  assert.equal(canExtractFileText('application/pdf'), true);
  const blob = new Blob(['Résumé'], { type: 'text/plain' });
  assert.deepEqual(await extractFileText(blob, blob.type), { text: 'Résumé', truncated: false });
  assert.deepEqual(await extractFileText(blob, blob.type, { maxChars: 3 }), { text: 'Rés', truncated: true });
  assert.equal(await extractFileText(blob, 'image/png'), undefined);
  await assert.rejects(extractFileText(blob, blob.type, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('Files is one optional plugin, with no active tools without local history and storage', () => {
  assert.equal(localPlugins.find(plugin => plugin.id === filesPluginId)?.label, 'Files');
  assert.deepEqual(active([filesPluginId]).map(tool => tool.definition.name), [
    'local_files_list', 'local_files_search', 'local_files_read', 'local_files_create', 'local_files_delete',
  ]);
  assert.deepEqual(active([]), []);
  assert.deepEqual(active([filesPluginId], false), []);
  assert.deepEqual(active([filesPluginId], true, false), []);
});

test('Files tools search local content, page text, write uploads and refuse to fetch or delete links and chat attachments', async () => {
  const chatFiles = conversationFiles([{ id: 'chat-1', messages: [
    { id: 'in', role: 'user', parts: [{ type: 'file', filename: 'incoming.txt', mediaType: 'text/plain', url: 'data:text/plain,Incoming%20detail' }] },
    { id: 'out', role: 'assistant', parts: [
      { type: 'file', filename: 'remote.txt', mediaType: 'text/plain', url: 'https://example.test/remote.txt' },
      { type: 'file', filename: 'outgoing.txt', mediaType: 'text/plain', url: 'data:text/plain,Outgoing%20detail' },
    ] },
  ] }]);
  const uploads = new Map();
  const fileLibrary = {
    async list() { return [...uploads.values(), ...chatFiles]; },
    async read(id) { return uploads.get(id) ?? chatFiles.find(file => file.id === id); },
    async create(file) {
      const row = { id: 'upload-id', name: file.name, mediaType: file.type, blob: file, source: 'upload', addedAt: Date.now() };
      uploads.set(row.id, row);
      return row;
    },
    async removeUpload(id) {
      if (chatFiles.some(file => file.id === id)) throw new Error('Conversation attachments are read-only.');
      return uploads.delete(id);
    },
  };
  const tools = active([filesPluginId]);
  const run = (tool, input) => runLocalTool(tools.find(({ definition }) => definition.name === `local_files_${tool}`),
    input, { catalog: [], history: [], fileLibrary });
  const create = await run('create', { name: 'notes.md', text: 'Résumé uniquezz' });
  assert.deepEqual(create.content, []);
  const id = create.structuredContent.file.id;
  assert.equal(create.structuredContent.file.mediaType, 'text/markdown');
  const list = (await run('list', { limit: 1 })).structuredContent;
  assert.equal(list.items[0].id, id);
  assert.equal(list.total, 4);
  assert.equal(list.nextOffset, 1);
  const search = (await run('search', { query: 'resume unique' })).structuredContent;
  assert.equal(search.items[0].id, id);
  assert.equal(search.items[0].snippet, 'Résumé uniquezz');
  const input = (await run('search', { query: 'detail', source: 'input' })).structuredContent;
  assert.equal(input.items[0].name, 'incoming.txt');
  const page = (await run('read', { id, offset: 2, limit: 4 })).structuredContent;
  assert.equal(page.text, 'sumé');
  assert.equal(page.nextOffset, 6);
  const remote = chatFiles.find(file => file.name === 'remote.txt');
  assert.deepEqual(await run('read', { id: remote.id }), {
    isError: true, content: [{ type: 'text', text: 'This file is a link and has no local content.' }],
  });
  assert.equal((await run('delete', { id: remote.id })).isError, true);
  assert.deepEqual(await run('delete', { id }), { content: [], structuredContent: { deletedId: id, status: 'deleted' } });
  assert.equal((await run('read', { id })).isError, true);
  assert.equal((await run('delete', { id: 'not-in-this-profile' })).isError, true);
});
