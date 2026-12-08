import assert from 'node:assert/strict';
import test from 'node:test';
import { anthropicEditor, hasApplyPatch } from '../packages/gateway/src/nativeEditors.ts';
import { canvasTools } from '../packages/chat/src/canvasTools.ts';
import { editorMarkdown, withEditorMarkdown, withoutEditorMarkdown } from '../packages/chat/src/editorMarkdown.ts';
import { runAnthropicEditor, runApplyPatch } from '../packages/chat/src/fileEditor.ts';
import { testEditorFiles } from './fixtures/editor-files.mjs';

test('native editors require their own provider declarations', () => {
  assert.equal(hasApplyPatch({ tools: [{ type: 'function', name: 'apply_patch' }] }), false);
  assert.equal(hasApplyPatch({ tools: [{ type: 'apply_patch' }] }), true);
  assert.equal(anthropicEditor({ tools: [{ type: 'text_editor_20250124', name: 'str_replace_based_edit_tool' }] }), undefined);
  assert.equal(anthropicEditor({ tools: [{ type: 'text_editor_20250429', name: 'str_replace_based_edit_tool' }] })?.name, 'str_replace_based_edit_tool');
});

test('successful Markdown edits capture independent call snapshots without changing tool results', async () => {
  const files = testEditorFiles();
  const capture = index => preview => { snapshots[index] = preview; };
  const snapshots = [];
  const path = 'shared.md';
  const first = { command: 'create', path: '/shared.md', file_text: '# First\n\nBefore' };
  const second = { operation: { type: 'update_file', path, diff: '@@\n-Before\n+After' } };
  assert.deepEqual(await runAnthropicEditor(files, first, undefined, undefined, capture(0)), { text: 'Created shared.md.' });
  const patchResult = await runApplyPatch(files, second, undefined, capture(1));
  assert.deepEqual(patchResult, { status: 'completed', output: 'Updated shared.md.' });
  const read = canvasTools.find(tool => tool.definition.name === 'local_canvas_read');
  assert.deepEqual(await read.run({ path: 'shared', start_line: 3 }, { editorFiles: files, captureMarkdown: capture(2) }), { text: '3: After' });
  assert.equal((await runApplyPatch(files, { operation: { type: 'update_file', path, diff: '@@\n-Missing\n+No' } }, undefined, capture(3))).status, 'failed');
  assert.equal((await runApplyPatch(files, { operation: { type: 'delete_file', path } }, undefined, capture(3))).status, 'completed');
  assert.deepEqual(snapshots.map(({ name, text }) => [name, text]), [[path, '# First\n\nBefore'], [path, '# First\n\nAfter'], [path, 'After']]);

  const call = { type: 'dynamic-tool', toolCallId: 'patch', toolName: 'apply_patch', state: 'output-available',
    input: second, output: patchResult, toolMetadata: { retained: 'provider information' } };
  const messages = [{ id: 'reply', role: 'assistant', parts: [call] }];
  const saved = JSON.parse(JSON.stringify(withEditorMarkdown(messages, 'reply', 'patch', snapshots[1])));
  assert.deepEqual(editorMarkdown(saved[0].parts[0]), snapshots[1]);
  assert.equal(editorMarkdown(call), undefined, 'a historical update does not have a complete document');
  assert.deepEqual(withoutEditorMarkdown(saved), messages);
  assert.deepEqual(editorMarkdown(saved[0].parts[0]), snapshots[1]);
  assert.deepEqual(editorMarkdown({ ...call, toolName: 'str_replace_editor', input: first, output: 'Created shared.md.' }), snapshots[0]);
  assert.equal(editorMarkdown({ ...saved[0].parts[0], output: { status: 'failed', output: 'Not applied' } }), undefined);
});

test('Canvas and native editors use the same workspace and preserve exact replacements', async () => {
  const files = testEditorFiles();
  const canvas = name => (input) => canvasTools.find(tool => tool.definition.name === `local_canvas_${name}`).run(input, { editorFiles: files });
  await canvas('create')({ path: 'Draft', file_text: 'alpha\r\nbeta\r\n' });
  const file = (await files.list())[0];
  assert.equal(file.name, 'Draft.md');
  assert.equal(file.mediaType, 'text/markdown');
  await canvas('replace')({ path: 'Draft.md', old_str: 'alpha', new_str: '$&' });
  await canvas('insert')({ path: 'Draft', insert_line: 0, insert_text: '# Title' });
  assert.deepEqual(await canvas('read')({ path: 'Draft', start_line: 2, end_line: 3 }), { text: '2: $&\n3: beta' });
  assert.equal(await (await files.read(file.id)).blob.text(), '# Title\r\n$&\r\nbeta\r\n');
  assert.deepEqual(await runAnthropicEditor(files, { command: 'view', path: '/' }), { text: 'Draft.md' });
  assert.equal((await runApplyPatch(files, { operation: { type: 'delete_file', path: 'Draft.md' } })).status, 'completed');
  assert.deepEqual(await files.list(), []);
});

test('failed, duplicate, aborted and invalid edits do not mutate the workspace', async () => {
  const files = testEditorFiles();
  const create = { command: 'create', path: 'notes.md', file_text: 'twice twice' };
  await runAnthropicEditor(files, create);
  for (const path of ['../notes.md', '\\notes.md', 'https://example.test/notes.md', '//notes.md', 'wrong/notes.md'])
    assert.equal((await runAnthropicEditor(files, { ...create, path })).isError, true);
  assert.equal((await runAnthropicEditor(files, { ...create, file_text: 'overwritten' })).isError, true);
  assert.equal((await runAnthropicEditor(files, { command: 'str_replace', path: 'notes.md', old_str: 'twice', new_str: 'once' })).isError, true);
  assert.equal((await runApplyPatch(files, { operation: { type: 'delete_file', path: 'notes.md' } }, AbortSignal.abort())).status, 'failed');
  const binary = await files.create(new File([new Uint8Array([0xff])], 'binary.md', { type: 'text/markdown' }));
  assert.equal((await runApplyPatch(files, { operation: { type: 'delete_file', path: 'binary.md' } })).status, 'failed');
  assert.ok(await files.read(binary.id));
  assert.equal(await (await files.list()).find(file => file.name === 'notes.md').blob.text(), 'twice twice');
  assert.equal((await files.list()).length, 2);
});
