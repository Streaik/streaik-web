import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outputAttachmentsByReply } from '../packages/chat/src/outputAttachments.ts';

const assistant = (id, ...parts) => ({ id, role: 'assistant', parts });
const file = (mediaType, url, filename) => ({ type: 'file', mediaType, url, filename });
const tool = (output, fields) => ({ type: 'dynamic-tool', toolCallId: 'tool-1', state: 'output-available', output, ...fields });
const image = { type: 'image', mimeType: 'image/png', data: 'cG5n' };

test('provider-executed audio receipts use the shared audio attachment projection', () => {
  const output = { content: [{ type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==' }],
    _meta: { openai: { audio: { id: 'audio_1', expires_at: 4102444800 } } } };
  const receipt = { type: 'mcp_call', name: 'audio_generation', server_label: 'openai', output };
  for (const result of [output, receipt]) {
    const messages = [assistant('audio', tool(result, { providerExecuted: true, toolName: 'audio_generation' }))];
    const [file] = outputAttachmentsByReply(messages).get('audio');
    assert.equal(file.url, 'data:audio/wav;base64,UklGRg==');
    assert.equal(file.preview, 'audio');
    assert.equal(output._meta.openai.audio.expires_at, 4102444800);
  }
});
test('collects streamed and MCP files across assistant steps, without changing the source messages', () => {
  const pdf = { type: 'resource', resource: { uri: 'artifact://files/quarterly%20report.pdf', mimeType: 'Application/PDF', blob: 'JVBERg==' } };
  const video = { type: 'resource', resource: { uri: 'video://files/clip.webm', mimeType: 'video/webm', blob: 'Y2xpcA==' } };
  const messages = [
    { id: 'user1', role: 'user', parts: [file('image/png', 'data:image/png;base64,dXNlcg==')] },
    assistant('tool', tool({ content: [image, pdf, video, { type: 'text', text: 'not a file' }] })),
    assistant('answer', file('image/jpeg', 'data:image/jpeg;base64,anBn', 'folder/house.jpg')),
    { id: 'user2', role: 'user', parts: [] },
    assistant('resource', tool({ contents: [{ uri: 'file:///notes.bin', blob: 'Ynl0ZXM=' }, { uri: 'test://note', text: 'text' }] })),
  ];
  const original = structuredClone(messages);
  const replies = outputAttachmentsByReply(messages);
  assert.deepEqual([...replies.keys()], ['answer', 'resource']);
  assert.deepEqual(replies.get('answer').map(({ name, url, preview }) => [name, url, preview]), [
    ['image-1.png', 'data:image/png;base64,cG5n', 'image'],
    ['quarterly report.pdf', 'data:application/pdf;base64,JVBERg==', undefined],
    ['clip.webm', 'data:video/webm;base64,Y2xpcA==', 'video'],
    ['house.jpg', 'data:image/jpeg;base64,anBn', 'image'],
  ]);
  assert.equal(replies.get('resource')[0].name, 'notes.bin');
  assert.equal(replies.get('resource')[0].mediaType, 'application/octet-stream');
  assert.deepEqual(messages, original);
});

test('only uses usable URLs and final tool results; preserves unsupported files for download', () => {
  const reply = assistant('reply',
    tool({ isError: true, content: [image] }),
    tool({ content: [image] }, { preliminary: true }),
    tool({ content: [image] }, { state: 'output-denied' }),
    tool({ content: [
      { type: 'resource_link', mimeType: 'image/png', name: 'cloud.png', uri: 'https://files.example.test/item?id=123' },
      { type: 'resource_link', name: 'MCP-only', uri: 'file:///temp/notes.txt' },
      { type: 'image', mimeType: 'image/png', data: 'https://files.example.test/hidden.png' },
    ] }),
    file('image/png', 'javascript:void(0)'),
    file('image/png', 'https://person:password@files.example.test/file.png'),
    file('image/png', 'data:image/png;base64,not base64'),
    file('image/png', 'data:text/html,<p>download only</p>'),
    file('image/svg+xml', 'data:image/svg+xml,%3Csvg%2F%3E'),
    file('video/mp4', 'https://files.example.test/My%20clip.mp4?sig=fixture'));
  assert.deepEqual(outputAttachmentsByReply([reply]).get('reply').map(({ name, preview, reference }) => [name, preview, reference]), [
    ['cloud.png', undefined, true],
    ['attachment-2.png', undefined, undefined],
    ['attachment-3.svg', undefined, undefined],
    ['My clip.mp4', 'video', false],
  ]);
});

test('pairs CSV by URI and prefers original bytes across tool results in the same reply', () => {
  const csv = '\uFEFFname,city\r\nZoë,Utrecht\r\n';
  const bytes = Buffer.from(csv);
  const blob = bytes.toString('base64');
  const uri = 'urn:openai:container-file:cntr_demo:cfile_demo';
  const metadata = { uri, mimeType: 'text/csv' };
  const messages = [
    assistant('first', tool({ structuredContent: { uri, filename: 'folder/quarterly report.csv' },
      content: [{ type: 'resource', resource: { ...metadata, text: csv.slice(1) } }] })),
    assistant('reply', tool({ type: 'call', serverLabel: 'streaik', output: JSON.stringify({ content: [
      { type: 'resource', resource: { ...metadata, blob } },
      { type: 'resource', resource: { ...metadata, uri: 'test://files/quarterly%20report.csv', text: 'a,b\n1,2' } },
      { type: 'resource', resource: { ...metadata, uri: 'urn:bare' } },
    ] }) })),
  ];
  const files = outputAttachmentsByReply(messages).get('reply');
  assert.equal(files.length, 2);
  assert.deepEqual(files.map(file => file.name), ['quarterly report.csv', 'quarterly report.csv']);
  assert.deepEqual(Buffer.from(files[0].url.split(',')[1], 'base64'), bytes);
  assert.equal(Buffer.from(files[1].url.split(',')[1], 'base64').toString('utf8'), 'a,b\n1,2');
});
