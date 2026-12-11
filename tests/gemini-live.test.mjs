import assert from 'node:assert/strict';
import test from 'node:test';
import { pickChatCatalogModels, realtimeProtocolForModel, roboticsModel } from '../packages/gateway/src/index.ts';
import { createSocketVoiceProtocol } from '../packages/chat/src/socketVoiceProtocol.ts';
import { socketVoiceSetup } from '../packages/chat/src/socketVoiceSettings.ts';
import { googleLiveVideo } from '../packages/chat/src/googleLiveVideo.ts';

test('Robotics is routed through the shared Gemini Live adapter as video-capable realtime language', () => {
  const catalog = { id: roboticsModel, type: 'language', tags: ['realtime', 'video'] };
  assert.equal(realtimeProtocolForModel(catalog), 'google');
  assert.deepEqual(pickChatCatalogModels([catalog]), []);
  const setup = socketVoiceSetup('google', roboticsModel, {}, [], undefined, [], false);
  const sent = [], messages = new Map();
  const protocol = createSocketVoiceProtocol(setup, { publish: row => messages.set(row.id, row) }, {
    send: frame => sent.push(frame), ready() {}, play: () => assert.fail('Robotics must not play audio'), interrupt() {},
  });
  protocol.open(); protocol.receive({ setupComplete: {} });
  assert.deepEqual(sent[0].setup.generationConfig.responseModalities, ['TEXT']);
  protocol.video('/9j/');
  assert.deepEqual(sent.at(-1), { realtimeInput: { video: { data: '/9j/', mimeType: 'image/jpeg' } } });
  for (const question of ['Describe the scene', 'What changed?']) {
    protocol.sendText(question);
    assert.equal(sent.at(-1).clientContent.turns[0].parts[0].text, question);
    assert.throws(() => protocol.sendText('Not yet'), /finish/);
    protocol.receive({ serverContent: { modelTurn: { parts: [{ text: 'A ' }, { text: 'fixture', thought: true }, { text: 'box' }] } } });
    protocol.receive({ serverContent: { turnComplete: true } });
  }
  assert.deepEqual([...messages.values()].map(message => message.parts[0].text), ['Describe the scene', 'A box', 'What changed?', 'A box']);
});

test('Google JPEG frames are scaled and dropped during backpressure or within one second', async () => {
  const previous = globalThis.document;
  let available = false;
  const sent = [];
  const canvas = { getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,/9j/' };
  globalThis.document = { createElement: () => canvas };
  try {
    const video = { videoWidth: 1280, videoHeight: 960 };
    const frame = googleLiveVideo(data => sent.push(data), () => available);
    await frame(video);
    assert.deepEqual(sent, []);
    available = true;
    await frame(video);
    await frame(video);
    assert.deepEqual(sent, ['/9j/']);
    assert.equal(canvas.width, 640);
    assert.equal(canvas.height, 480);
  } finally { globalThis.document = previous; }
});
