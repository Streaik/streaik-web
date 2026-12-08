import assert from 'node:assert/strict';
import test from 'node:test';
import { anthropicEditor, hasApplyPatch } from '../packages/gateway/src/nativeEditors.ts';
import { canvasModelSupported, canvasTools } from '../packages/chat/src/canvasTools.ts';
import { runAnthropicEditor, runApplyPatch } from '../packages/chat/src/fileEditor.ts';
import { testEditorFiles } from './fixtures/editor-files.mjs';

test('native editors require their own provider declarations; Canvas is for other providers', () => {
  assert.equal(hasApplyPatch({ tools: [{ type: 'function', name: 'apply_patch' }] }), false);
  assert.equal(hasApplyPatch({ tools: [{ type: 'apply_patch' }] }), true);
  assert.equal(anthropicEditor({ tools: [{ type: 'text_editor_20250124', name: 'str_replace_based_edit_tool' }] }), undefined);
  assert.equal(anthropicEditor({ tools: [{ type: 'text_editor_20250429', name: 'str_replace_based_edit_tool' }] })?.name, 'str_replace_based_edit_tool');
  assert.deepEqual(['openai/gpt', 'anthropic/claude', 'google/gemini'].map(canvasModelSupported), [false, false, true]);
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
