import assert from 'node:assert/strict';
import test from 'node:test';
import { streamRealtimeSpeech, supportsRealtimeSpeech } from '../packages/gateway/src/realtimeSpeech.ts';
import { readLiveTranscriptionCredential, isLiveTranscriptionModel } from '../packages/gateway/src/transcriptions.ts';
import { nativeTranscriptionProtocol } from '../packages/chat/src/nativeSocketTranscription.ts';

const base = 'wss://api.myvoicemaker.ai/dev/v1/';
const lease = module => ({ url: `${base}${module}/stream`, token: 'vmst_fixture', expiresAt: Math.floor(Date.now() / 1000) + 60 });
const speech = { model: 'voicemaker/tts', text: 'Sannu da zuwa.', voice: 'okoro', language: 'ha' };

test('VoiceMaker TTS waits for session.begin and drains framed PCM before finishing', async t => {
  const sent = [], output = [];
  let socket;
  const previous = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = previous; });
  globalThis.WebSocket = class {
    bufferedAmount = 0;
    constructor(url, protocols) {
      assert.equal(String(url), `${base}tts/stream?voice_id=okoro&language=ha`);
      assert.deepEqual(protocols, ['vmk.v1', 'vmk.key.vmst_fixture']);
      socket = this;
    }
    send(frame) { sent.push(JSON.parse(frame)); }
    close() { this.closed = true; }
    push(data) { this.onmessage({ data: data instanceof ArrayBuffer ? data : JSON.stringify(data) }); }
  };
  assert.ok(supportsRealtimeSpeech({ id: speech.model, type: 'speech', tags: ['realtime'] }));
  const result = streamRealtimeSpeech(speech, async () => lease('tts'), new AbortController().signal,
    (bytes, rate) => output.push([bytes.length, rate]));
  await Promise.resolve();
  socket.onopen();
  assert.deepEqual(sent, []);
  socket.push({ type: 'session.begin', sample_rate: 24000, encoding: 'pcm_s16le' });
  assert.deepEqual(sent, [{ type: 'Text', text: speech.text }, { type: 'CloseStream' }]);
  socket.push({ type: 'chunk.start', index: 0 });
  socket.push(new Uint8Array([0, 0, 1, 0]).buffer);
  socket.push({ type: 'chunk.end', index: 0 });
  socket.push({ type: 'session.end', reason: 'client_close' });
  assert.deepEqual(output, [[4, 24000]]);
  assert.equal((await result).audio.size, 48);
  assert.ok(socket.closed);
});

test('VoiceMaker TTS rejects a permanent key, a wrong kind, and an expired or overlong lease', async t => {
  let connected = 0;
  const previous = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = previous; });
  globalThis.WebSocket = class { constructor() { connected++; } };
  const valid = lease('tts');
  for (const bad of [{ token: 'vmk_live_fixture' }, { url: lease('transcribe').url }, { expiresAt: 1 }, { expiresAt: valid.expiresAt + 600 }]) {
    await assert.rejects(streamRealtimeSpeech(speech, async () => ({ ...valid, ...bad }), new AbortController().signal), /invalid or expired/);
  }
  assert.equal(connected, 0);
});

test('VoiceMaker ASR forwards binary PCM, replaces interim text and drains final transcript', () => {
  const model = 'voicemaker/transcribe', issued = lease('transcribe');
  assert.ok(isLiveTranscriptionModel(model));
  assert.throws(() => readLiveTranscriptionCredential(model, { ...issued, url: lease('tts').url }));
  assert.throws(() => readLiveTranscriptionCredential(model, { ...issued, token: 'vmk_live_fixture' }));
  const updates = [], frames = [];
  const protocol = nativeTranscriptionProtocol(readLiveTranscriptionCredential(model, issued), model, 'yo',
    { update: (result, partial) => updates.push([result, partial]) });
  assert.equal(protocol.url, `${base}transcribe/stream?language=yo&sample_rate=16000`);
  assert.deepEqual(protocol.subprotocols, ['vmk.v1', 'vmk.key.vmst_fixture']);
  const send = frame => frames.push(frame);
  assert.equal(protocol.receive({ type: 'session.begin', language: 'yo', sample_rate: 16000, encoding: 'linear16' }, send, false), 'ready');
  const audio = new ArrayBuffer(16);
  protocol.audio(audio, send);
  protocol.receive({ type: 'transcript', text: 'draft', is_final: false }, send, false);
  protocol.end(send);
  protocol.receive({ type: 'transcript', text: 'Báwo.', is_final: true, start: 0, end: 1 }, send, true);
  assert.equal(protocol.receive({ type: 'session.end', reason: 'client_close' }, send, true), 'done');
  assert.deepEqual(frames, [audio, { type: 'CloseStream' }]);
  assert.deepEqual(updates, [[{ text: '', segments: [], language: 'yo' }, 'draft'],
    [{ text: 'Báwo.', segments: [{ text: 'Báwo.', startSecond: 0, endSecond: 1 }], language: 'yo' }, '']]);
});
