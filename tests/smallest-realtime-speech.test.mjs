import assert from 'node:assert/strict';
import test from 'node:test';
import { streamRealtimeSpeech, supportsRealtimeSpeech } from '../packages/gateway/src/realtimeSpeech.ts';

const url = 'wss://api.smallest.ai/waves/v1/tts/live';
const lease = { url, token: 'wat_short_lived', expiresAt: Math.floor(Date.now() / 1000) + 60 };
const speech = { model: 'smallestai/lightning_v3.1_pro/fixture-voice', text: 'Speak this.', voice: 'unrelated preference' };

test('Lightning rejects untrusted or expired credentials before constructing a socket', async t => {
  const connect = t.mock.method(globalThis, 'WebSocket', () => assert.fail('Unexpected WebSocket connection'));
  assert.ok(supportsRealtimeSpeech({ ...speech, type: 'speech', tags: ['realtime'], id: speech.model }));
  for (const invalid of [{ url: `${url}?redirect=true` }, { token: 'long-lived-key' }, { expiresAt: 1 }]) {
    await assert.rejects(streamRealtimeSpeech(speech, async () => ({ ...lease, ...invalid }), new AbortController().signal), /invalid or expired/);
  }
  assert.equal(connect.mock.callCount(), 0);
});

test('Lightning drains acknowledged PCM segments and reports the measured output duration as browser data', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [], streamed = [];
  let socket;
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    bufferedAmount = 0;
    constructor(target) { assert.equal(String(target), `${url}?api_key=${lease.token}`); socket = this; }
    send(frame) { sent.push(JSON.parse(frame)); }
    close() { this.closed = true; }
  };
  const result = streamRealtimeSpeech(speech, async () => lease, new AbortController().signal,
    (bytes, rate) => streamed.push([bytes.length, rate]));
  await Promise.resolve();
  socket.onopen();
  assert.equal(sent.length, 2);
  const [input, end] = sent;
  assert.equal(input.text, speech.text);
  assert.equal(input.model, 'lightning_v3.1_pro');
  assert.equal(input.voice_id, 'fixture-voice');
  assert.equal(end.continue, false);
  const packet = (status, context_id, request_id) => socket.onmessage({ data: JSON.stringify({ status, context_id, request_id,
    data: status === 'chunk' ? { audio: Buffer.alloc(240).toString('base64') } : undefined }) });
  packet('chunk', 'wrong-context', 'ignored');
  packet('chunk', input.context_id, 'segment-1');
  packet('complete', input.context_id, 'segment-1');
  t.mock.timers.tick(4500);
  packet('chunk', input.context_id, 'segment-2');
  t.mock.timers.tick(1000);
  assert.ok(!socket.closed);
  packet('complete', input.context_id, 'segment-2');
  t.mock.timers.tick(5000);
  const audio = await result;
  assert.ok(socket.closed);
  assert.deepEqual(streamed, [[240, 24000], [240, 24000]]);
  assert.deepEqual(audio.realtimeUsage, { source: 'browser', outputAudioMs: 10 });
  assert.equal(audio.audio.size, 44 + 480);
});
