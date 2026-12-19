import assert from 'node:assert/strict';
import test from 'node:test';
import { streamRealtimeSpeech, supportsRealtimeSpeech } from '../packages/gateway/src/realtimeSpeech.ts';
import { selectDictationTarget } from '../packages/chat/src/composerDictation.ts';
import { chatVoiceSpeech, chatVoiceTranscription } from '../packages/chat/src/chatVoiceModels.ts';
import { synthesizeSpeech } from '../packages/chat/src/speechSynthesis.ts';
import { defaultSpeechPreferences } from '../packages/chat/src/speechPreferences.ts';

const evom = { id: 'evomlabs/loly-3.5', type: 'speech', provider: 'evomlabs', tags: ['realtime'] };
const zeli = { id: 'zeligate/zeli-turbo', type: 'speech', provider: 'zeligate', tags: ['realtime'] };
const evomUrl = 'wss://studio.evomlabs.com/ws/tts/stream';
const zeliUrl = 'wss://voice.zeligate.com/v1/text-to-speech/custom-1/stream-input';
const signal = () => new AbortController().signal;
const fresh = () => Math.floor(Date.now() / 1000) + 60;

function mockSocket(t) {
  const original = globalThis.WebSocket;
  const sockets = [];
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    sent = [];
    bufferedAmount = 0;
    constructor(url) { this.url = String(url); sockets.push(this); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.closed = true; }
    frame(event) { this.onmessage({ data: JSON.stringify(event) }); }
  };
  return sockets;
}

test('Evom Labs budgets the actual text and plays binary audio without a full key', async t => {
  const sockets = mockSocket(t);
  const text = 'Olá 🎧! ';
  const played = [];
  let mints = 0;
  const result = streamRealtimeSpeech({ model: evom.id, text, voice: 'evom-1', language: 'pt', speed: 1.1 }, async (_signal, session, options) => {
    assert.equal(session, undefined);
    assert.deepEqual(options, { text_length: text.length, voice_id: 'evom-1' });
    mints++;
    return { token: 'short_fixture', url: evomUrl, expiresAt: fresh() };
  }, signal(), (bytes, rate) => played.push([[...bytes], rate]));
  await Promise.resolve();
  const socket = sockets[0];
  assert.equal(socket.url, `${evomUrl}?token=short_fixture`);
  socket.onopen();
  assert.deepEqual(socket.sent, [{ type: 'start', text, language: 'pt', speed: 1.1 }]);
  socket.frame({ type: 'start', sample_rate: 24000, format: 'pcm16', channels: 1 });
  socket.onmessage({ data: Uint8Array.of(1, 2).buffer });
  socket.frame({ type: 'done' });
  assert.equal((await result).audio.size, 46);
  assert.equal(mints, 1);
  assert.deepEqual(played, [[[1, 2], 24000]]);
  assert.ok(socket.closed);
});

test('Zeligate uses bearer only in BOS, sends exact text and plays aligned PCM through the final frame', async t => {
  const sockets = mockSocket(t);
  const text = `${'a'.repeat(999)}🎧 message `;
  const played = [];
  const result = streamRealtimeSpeech({ model: zeli.id, text, voice: 'custom-1', speed: 1.1,
    providerOptions: { zeligate: { voice_settings: { style: 0.3 } } } }, async (_signal, _session, options) => {
    assert.deepEqual(options, { voice_id: 'custom-1' });
    return { token: 'zsk_temp_fixture', url: zeliUrl, expiresAt: fresh() };
  }, signal(), (bytes, rate) => played.push([[...bytes], rate]));
  await Promise.resolve();
  const socket = sockets[0];
  assert.equal(socket.url, `${zeliUrl}?output_format=pcm_24000`);
  socket.onopen();
  assert.deepEqual(socket.sent[0], { text: ' ', authorization: 'Bearer zsk_temp_fixture', voice_settings: { speed: 1.1, style: 0.3 } });
  assert.equal(socket.sent.slice(1, -1).map(part => part.text).join(''), text);
  assert.ok(socket.sent[2].text.startsWith('🎧'));
  assert.deepEqual(socket.sent.at(-1), { text: '' });
  socket.frame({ audio: 'AQ==', isFinal: null });
  socket.frame({ audio: 'Ag==', isFinal: true });
  assert.equal((await result).audio.size, 46);
  assert.deepEqual(played, [[[1, 2], 24000]]);
});

test('Client rejects long-lived keys, mismatched origins and expired leases before opening a socket', async t => {
  const sockets = mockSocket(t);
  for (const [model, voice, token, url, expiresAt] of [
    [evom.id, undefined, 'vc_sk_live_never', evomUrl, fresh()],
    [evom.id, undefined, 'vc_ak_live_never', evomUrl, fresh()],
    [evom.id, undefined, 'short_fixture', 'wss://other.invalid/ws/tts/stream', fresh()],
    [zeli.id, 'custom-1', 'zsk_live_never', zeliUrl, fresh()],
    [zeli.id, 'custom-1', 'zsk_temp_fixture', zeliUrl, 1],
  ]) await assert.rejects(streamRealtimeSpeech({ model, voice, text: 'Test' }, async () => ({ token, url, expiresAt }), signal()), /invalid or expired/);
  assert.deepEqual(sockets, []);
});

test('Loli is recorded dictation only; both TTS models are available to Mimic', () => {
  const stt = { id: 'evomlabs/loli-2.0', type: 'transcription', tags: ['realtime'] };
  const capture = { socket: true, peer: true, recorder: true };
  assert.deepEqual(selectDictationTarget([stt], [stt.id], capture), { mode: 'recorded', model: stt.id });
  assert.equal(chatVoiceTranscription([stt], capture, { transcription: stt }), undefined);
  for (const model of [evom, zeli]) {
    assert.ok(supportsRealtimeSpeech(model));
    assert.equal(chatVoiceSpeech([model], { speech: { model } }).model.id, model.id);
  }
});

test('Automatic speech falls back for Zeligate without a lease, but never repeats a billable Evom Labs attempt', async () => {
  const fallback = { audio: new Blob(['audio']) };
  let http = 0;
  const gateway = {
    generateSpeech(path) { assert.equal(path, '/api/speech'); http++; return fallback; },
    generateRealtimeSpeech(request) { throw Object.assign(new Error('Cannot open socket'), request.model === evom.id ? { billableSpeechAttempt: true } : {}); },
  };
  assert.equal(await synthesizeSpeech(gateway, 'websocket', zeli, 'Hello', defaultSpeechPreferences, signal(), { automatic: true }), fallback);
  await assert.rejects(synthesizeSpeech(gateway, 'websocket', evom, 'Hello', defaultSpeechPreferences, signal(), { automatic: true }), /Cannot open socket/);
  assert.equal(http, 1);
});
