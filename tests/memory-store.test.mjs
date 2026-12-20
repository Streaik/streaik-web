import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryOperation, memoryFileLimit } from '../packages/chat/src/memoryStore.ts';

test('memory operations use the same tree for native and generic commands', () => {
  const files = new Map();
  const run = (input, command) => memoryOperation(input, command).run(files);
  const path = '/memories/project/notes.txt';
  assert.match(run({ command: 'view', path: '/memories' }), /\n0B\t\/memories$/);
  run({ command: 'create', path, file_text: 'one\r\ntwo\r\n' });
  assert.match(run({ path, view_range: [2, -1] }, 'view'), /\n     2\ttwo$/);
  assert.throws(() => run({ path, file_text: 'overwrite' }, 'create'), /already exists/);
  run({ command: 'insert', path, insert_line: 0, insert_text: 'head' });
  assert.throws(() => run({ path, insert_line: 99, insert_text: 'bad' }, 'insert'), /insert_line/);
  run({ command: 'str_replace', path, old_str: 'two', new_str: '$&' });
  assert.equal(files.get(path), 'head\r\none\r\n$&\r\n');
  run({ command: 'str_replace', path, old_str: '$&' });
  assert.equal(files.get(path), 'head\r\none\r\n\r\n');
  const path2 = '/memories/project/section/deep.txt';
  run({ path: path2, file_text: 'find\nfind\n' }, 'create');
  assert.throws(() => run({ path: path2, old_str: 'find' }, 'str_replace'), /Multiple occurrences/);
  run({ path: '/memories/.hidden', file_text: 'hidden' }, 'create');
  run({ path: '/memories/node_modules/notes', file_text: 'hidden' }, 'create');
  const listing = run({ path: '/memories' }, 'view');
  assert.ok(listing.includes(path));
  assert.ok(!listing.includes(path2) && !listing.includes('.hidden') && !listing.includes('\t/memories/node_modules'));
  assert.throws(() => run({ old_path: '/memories/project', new_path: '/memories/project/sub' }, 'rename'), /into itself/);
  assert.throws(() => run({ old_path: '/memories/project', new_path: '/memories/node_modules' }, 'rename'), /already exists/);
  run({ old_path: '/memories/project', new_path: '/memories/archive' }, 'rename');
  assert.ok(files.has('/memories/archive/section/deep.txt'));
  run({ path: '/memories/archive' }, 'delete');
  assert.ok(![...files.keys()].some(path => path.startsWith('/memories/archive')));
});

test('memory rejects invalid paths, binary writes and out-of-bounds inputs', () => {
  for (const path of ['/memories-other/file', '/memories/../file', '/memories/%2e%2e/file', '/memories/NUL.txt', '/memories/file:stream']) {
    assert.throws(() => memoryOperation({ path }, 'view'), /Invalid memory path/);
    assert.throws(() => memoryOperation({ old_path: '/memories/notes', new_path: path }, 'rename'), /Invalid memory path/);
  }
  assert.throws(() => memoryOperation({ path: '/memories' }, 'delete'), /root cannot be changed/);
  assert.throws(() => memoryOperation({ path: '/memories/pixel.png', file_text: 'not an image' }, 'create').run(new Map()), /text files only/);
  const path = '/memories/test', files = new Map();
  assert.throws(() => memoryOperation({ path, file_text: 'a'.repeat(memoryFileLimit + 1) }, 'create').run(files), /size limit/);
  memoryOperation({ path, file_text: `${'a'.repeat(20_000)}\nlater` }, 'create').run(files);
  assert.match(memoryOperation({ path }, 'view').run(files), /View truncated/);
  assert.match(memoryOperation({ path, view_range: [2, -1] }, 'view').run(files), /\n     2\tlater$/);
});
