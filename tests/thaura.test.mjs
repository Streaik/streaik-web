import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeChatTransport } from '../packages/gateway/src/nativeChat.ts';

const doc = { type: 'file', filename: 'notes.txt', mediaType: 'text/plain', url: 'data:text/plain;base64,AQID' };
const image = { type: 'file', mediaType: 'image/png', url: 'https://example.test/image.png' };
const audio = { type: 'file', filename: 'voice.opus', mediaType: 'audio/opus', url: 'data:audio/opus;base64,AQID' };
const text = value => ({ type: 'text', text: value });
const cases = {
  '/v1/chat/completions': [
    { type: 'image_url', image_url: { url: image.url } },
    { type: 'file', file: { filename: doc.filename, file_data: doc.url } },
    { type: 'input_audio', input_audio: { format: 'opus', data: 'AQID' } },
  ],
  '/v1/responses': [
    { type: 'input_image', image_url: image.url, detail: 'auto' },
    { type: 'input_file', filename: doc.filename, file_data: doc.url },
    { type: 'input_file', filename: audio.filename, file_data: audio.url },
  ],
  '/v1/messages': [
    { type: 'image', source: { type: 'url', url: image.url } },
    { type: 'document', title: doc.filename, source: { type: 'base64', media_type: doc.mediaType, data: 'AQID' } },
    { type: 'document', title: audio.filename, source: { type: 'base64', media_type: audio.mediaType, data: 'AQID' } },
  ],
};

for (const [endpoint, attachments] of Object.entries(cases)) test(`Thaura keeps mixed attachments in the original turn on ${endpoint}`, async () => {
  const requests = [];
  const transport = nativeChatTransport(endpoint, () => ({ url: `https://example.test${endpoint}`, model: 'thaura/thaura', gateway: true,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    },
  }));
  const messages = [
    { id: 'first', role: 'user', parts: [text('Before'), image, doc, audio, text('After')] },
    { id: 'reply', role: 'assistant', parts: [text('Reply')] },
    { id: 'next', role: 'user', parts: [audio] },
  ];
  const original = JSON.stringify(messages);
  await Array.fromAsync(await transport.sendMessages({ messages, body: { model: 'thaura/thaura' }, headers: {} }));
  assert.equal(requests.length, 1);
  const history = requests[0].messages ?? requests[0].input;
  assert.deepEqual(history[0].content.slice(1, -1), attachments);
  assert.deepEqual(history.at(-1).content, [attachments[2]]);
  assert.doesNotMatch(JSON.stringify(requests[0]), /streaik-attachment:/);
  assert.equal(JSON.stringify(messages), original);
});
