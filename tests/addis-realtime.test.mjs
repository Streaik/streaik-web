import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectAddisScribe, createGateway, liveTranscriptionProvider, supportsRealtimeSpeech } from '../packages/gateway/src/index.ts';
import { addisScribeSocket, addisVoiceSocket } from '../packages/gateway/src/addis.ts';

const expiresAt = () => Math.floor(Date.now() / 1000) + 60;
const ticket = url => ({ token: 'one-use-fixture', url, expiresAt: expiresAt() });
const wait = () => new Promise(resolve => setImmediate(resolve));

test('AddisAI exposes only supported direct speech and transcription models', () => {
  for (const language of ['am', 'om', 'ti', 'ha', 'sid', 'wal', 'sw', 'en', 'fr']) {
    assert.equal(liveTranscriptionProvider(`addisai/stt/${language}`), 'addisai');
    assert.equal(supportsRealtimeSpeech({ id: `addisai/tts/${language}`, type: 'speech', tags: ['realtime'] }), !['en', 'fr'].includes(language));
  }
  assert.equal(liveTranscriptionProvider('addisai/addis-1-alef'), undefined);
  assert.equal(supportsRealtimeSpeech({ id: 'addisai/tts/am', type: 'speech', tags: [] }), false);
});

test('browser AddisAI connections authenticate in the first frame and wait for provider settlement', async t => {
  const sockets = [];
  const rest = [];
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class extends EventTarget {
    constructor(url) { super(); this.url = url; this.frames = []; sockets.push(this); queueMicrotask(() => this.dispatchEvent(new Event('open'))); }
    send(value) {
      const event = typeof value === 'string' ? JSON.parse(value) : value;
      this.frames.push(event);
      if (event.type === 'session.authenticate') this.emit(this.url === addisVoiceSocket
        ? { type: 'session.created', voice_id: 'wal-tona', language: 'wal', audio_format: 'mp3' }
        : { type: 'session.created', request_id: 'scribe-turn', sample_rate: 16000, format: 'pcm_s16le', max_audio_seconds: 900 });
      if (event.type === 'speech.create') this.emit({ type: 'audio.delta', request_id: event.request_id, format: 'mp3', audio: 'AQID' });
      if (event.type === 'audio.finish') this.emit({ type: 'transcript.completed', data: { request_id: 'scribe-turn', text: 'bonjour', usage: { settled: true } } });
    }
    emit(value) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
    close() { this.dispatchEvent(Object.assign(new Event('close'), { code: 1000 })); }
  };
  const gateway = createGateway(new URL('https://gateway.test/'), async () => ({ 'x-addisai-key': 'fixture-api-key' }), async (url, init) => {
    rest.push({ url, init });
    return Response.json(ticket(url.endsWith('/wal') ? addisVoiceSocket : addisScribeSocket));
  });
  const signal = AbortSignal.timeout(2000);
  const voice = { model: 'addisai/tts/wal', text: 'A complete utterance.', providerOptions: { addisai: { client_request_id: 'voice-turn' } } };
  let settled = false;
  const pending = gateway.generateRealtimeSpeech(voice, signal).then(result => { settled = true; return result; });
  while (!sockets[0]?.frames.some(f => f.type === 'speech.create')) { signal.throwIfAborted(); await wait(); }
  assert.equal(settled, false);
  sockets[0].emit({ type: 'speech.completed', request_id: 'voice-turn', data: { id: 'clip-1', usage: { currency: 'ETB' } } });
  const speech = await pending;
  assert.deepEqual(new Uint8Array(await speech.audio.arrayBuffer()), Uint8Array.of(1, 2, 3));
  assert.equal(speech.speechResponse.providerMetadata.addisai.usage.currency, 'ETB');
  assert.deepEqual(sockets[0].frames[0], { type: 'session.authenticate', token: 'one-use-fixture' });
  assert.equal(sockets[0].url, addisVoiceSocket);
  assert.equal(rest[0].init.cache, 'no-store');
  assert.equal(JSON.parse(rest[0].init.body).sessionConfig.providerOptions.addisai.voice_id, 'wal-tona');

  const credential = await gateway.liveTranscriptionCredential('addisai/stt/fr', { native: { request_id: 'scribe-turn' } }, signal);
  const wire = await connectAddisScribe(credential.session, signal);
  wire.sendAudio(new Uint8Array(3200));
  wire.finish();
  const received = [];
  for await (const event of wire) received.push(event);
  wire.close();
  assert.deepEqual(sockets[1].frames[0], { type: 'session.authenticate', token: 'one-use-fixture' });
  assert.ok(sockets[1].frames[1] instanceof Uint8Array && sockets[1].frames[1].length === 3200);
  assert.deepEqual(sockets[1].frames[2], { type: 'audio.finish' });
  assert.equal(received.at(-1).data.text, 'bonjour');
  assert.equal(received.at(-1).data.usage.settled, true);
});

test('AddisAI rejects a token URL with query credentials and rejects overlong leases', async () => {
  for (const response of [ticket(`${addisScribeSocket}?token=one-use-fixture`), { ...ticket(addisScribeSocket), expiresAt: expiresAt() + 120 }]) {
    const gateway = createGateway(new URL('https://gateway.test/'), async () => ({}), async () => Response.json(response));
    await assert.rejects(() => gateway.liveTranscriptionCredential('addisai/stt/fr', undefined, AbortSignal.timeout(2000)), /invalid or expired/);
  }
});
