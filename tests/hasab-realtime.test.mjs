import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGateway, supportsRealtimeSpeech } from '../packages/gateway/src/index.ts';
import { streamRealtimeSpeech } from '../packages/gateway/src/realtimeSpeech.ts';
import { resolveSpeechRoute } from '../packages/chat/src/speechPreferences.ts';

const model = { id: 'hasabai/tts/amh/Selam', type: 'speech', provider: 'hasabai', tags: ['voice', 'realtime'] };
const text = 'ሰላም!';
const url = 'wss://api.hasab.ai/ws/stream';
const lease = () => ({ url, token: 'single+use', expiresAt: Math.floor(Date.now() / 1000) + 60 });
const start = { type: 'start', sample_rate: 16000, channels: 1, bit_depth: 16 };
const pcm = Uint8Array.of(1, 2, 3, 4).buffer;
const tick = () => new Promise(resolve => setImmediate(resolve));

function mockSocket(t) {
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  const sockets = [];
  globalThis.WebSocket = class {
    constructor(url, protocols) { this.url = String(url); this.protocols = protocols; sockets.push(this); }
    send() { assert.fail('Hasab must not receive client frames'); }
    close() { this.closed = true; }
    frame(data) { this.onmessage({ data: data instanceof ArrayBuffer ? data : JSON.stringify(data) }); }
  };
  return sockets;
}

test('Hasab selects direct speech and plays the actual PCM format using a brokered ticket', async t => {
  assert.ok(supportsRealtimeSpeech(model));
  assert.equal(resolveSpeechRoute(undefined, model), 'websocket');
  assert.equal(resolveSpeechRoute('/api/speech', model), '/api/speech');
  assert.equal(supportsRealtimeSpeech({ ...model, id: 'hasabai/stt/amh', type: 'transcription' }), false);
  const sockets = mockSocket(t), played = [];
  const gateway = createGateway(new URL('https://gateway.test/'), async () => ({ 'x-hasabai-key': 'fixture-api-key' }), async (target, init) => {
    assert.equal(target, `https://gateway.test/api/realtime/token/${model.id}`);
    const request = new Request(target, init);
    assert.equal(request.headers.get('x-hasabai-key'), 'fixture-api-key');
    assert.equal(request.cache, 'no-store');
    assert.deepEqual(await request.json(), { sessionConfig: { providerOptions: { hasabai: { text, language: 'amh', speaker_name: 'Selam', sample_rate: 9000 } } } });
    return Response.json(lease());
  });
  const result = gateway.generateRealtimeSpeech({ model: model.id, text, voice: 'Yared', outputSampleRate: 9000 }, AbortSignal.timeout(2000),
    (bytes, rate) => played.push([[...bytes], rate]));
  await tick();
  const socket = sockets[0];
  assert.equal(socket.url, `${url}?ticket=single%2Buse`);
  assert.equal(socket.protocols, undefined);
  socket.onopen();
  socket.frame(start);
  socket.frame(pcm);
  socket.frame({ type: 'end', chunks_sent: 1 });
  const output = await result;
  const wave = new DataView(await output.audio.arrayBuffer());
  assert.equal(wave.getUint32(24, true), 16000);
  assert.equal(wave.byteLength, 48);
  assert.deepEqual(played, [[[1, 2, 3, 4], 16000]]);
  assert.ok(socket.closed);
});

test('Hasab rejects forged and expired leases, invalid PCM order, and closes on cancellation', async t => {
  const sockets = mockSocket(t);
  const speech = { model: model.id, text };
  for (const invalid of [{ ...lease(), url: `${url}?ticket=unexpected` }, { ...lease(), expiresAt: 1 }])
    await assert.rejects(streamRealtimeSpeech(speech, async () => invalid, AbortSignal.timeout(2000)), /invalid or expired/);
  assert.equal(sockets.length, 0);

  const invalid = streamRealtimeSpeech(speech, async () => lease(), AbortSignal.timeout(2000));
  const rejected = assert.rejects(invalid, /invalid or incomplete/);
  await tick();
  sockets[0].frame(pcm);
  await rejected;
  assert.ok(sockets[0].closed);

  const controller = new AbortController();
  const canceled = assert.rejects(streamRealtimeSpeech(speech, async () => lease(), controller.signal), { name: 'AbortError' });
  await tick();
  sockets[1].frame(start);
  controller.abort();
  await canceled;
  assert.ok(sockets[1].closed);
});
