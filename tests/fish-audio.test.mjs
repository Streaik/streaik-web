import assert from 'node:assert/strict';
import test from 'node:test';
import { decode, encode } from '@msgpack/msgpack';
import { streamRealtimeSpeech } from '../packages/gateway/src/realtimeSpeech.ts';
import { supportsFileTranscription, liveTranscriptionProvider } from '../packages/gateway/src/transcriptions.ts';
import { isVoiceCatalogModel, realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { nativeTranscriptionProtocol } from '../packages/chat/src/nativeSocketTranscription.ts';

const tts = 'fishaudio/s3-pro';
const stt = 'fishaudio/transcribe-stream-2';
const token = 'ek-fish-fixture';
const lease = { url: 'wss://api.fish.audio/v1/tts/live?model=s3-pro', token, expiresAt: Math.floor(Date.now() / 1000) + 60 };

test('Fish Audio separates file transcription and live transcription', () => {
  assert.ok(supportsFileTranscription('/api/transcriptions', { type: 'transcription', tags: [] }));
  assert.ok(!supportsFileTranscription('/api/transcriptions', { type: 'transcription', tags: ['realtime'] }));
  assert.ok(!supportsFileTranscription('/api/transcriptions', { type: 'audio', tags: [] }));
  assert.equal(liveTranscriptionProvider(stt), 'fishaudio');
});

test('Fish Audio offers published agents but not Realtime1-Mini as a browser voice model', () => {
  const mini = { id: 'fishaudio/realtime-1-mini', type: 'audio', tags: ['realtime', 'realtime-token', 'realtime-native', 'tools'] };
  const agent = { id: 'fishaudio/agents/demo', type: 'audio', tags: ['realtime', 'livekit'] };
  assert.equal(isVoiceCatalogModel(mini), false);
  assert.equal(realtimeProtocolForModel(mini), undefined);
  assert.equal(isVoiceCatalogModel(agent), true);
  assert.equal(realtimeProtocolForModel(agent), 'fishaudio');
});

test('Fish live speech uses MessagePack events, binary audio, and only a disposable token', async t => {
  const sent = [], original = globalThis.WebSocket;
  let socket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    bufferedAmount = 0;
    constructor(url, protocols) { assert.equal(String(url), lease.url); assert.deepEqual(protocols, ['bearer', token]); socket = this; }
    send(bytes) { sent.push(decode(bytes)); }
    close() { this.closed = true; }
  };
  const request = { model: tts, text: 'Speak this.' };
  await assert.rejects(streamRealtimeSpeech(request, async () => ({ ...lease, token: 'sk-fish-fixture' }), new AbortController().signal), /invalid or expired/);
  assert.equal(socket, undefined);
  const audio = streamRealtimeSpeech(request, async () => lease, new AbortController().signal);
  await Promise.resolve();
  socket.onopen();
  assert.deepEqual(sent.map(frame => frame.event), ['start', 'text', 'stop']);
  assert.equal(sent[0].request.format, 'pcm');
  assert.equal(sent[1].text, request.text);
  socket.onmessage({ data: Uint8Array.from(encode({ event: 'audio', audio: new Uint8Array([0, 0]) })).buffer });
  socket.onmessage({ data: Uint8Array.from(encode({ event: 'finish', reason: 'stop' })).buffer });
  assert.equal((await audio).audio.size, 46);
  assert.ok(socket.closed);
});

test('Fish live transcription sends binary audio, replaces drafts and drains through session_done', () => {
  const updates = [], sent = [];
  const protocol = nativeTranscriptionProtocol({ provider: 'fishaudio', url: 'wss://api.fish.audio/v1/asr/realtime?model=transcribe-stream-2', secret: token },
    stt, 'pt-BR', { update: (transcript, partial) => updates.push({ transcript, partial }) });
  const send = bytes => sent.push(decode(bytes));
  const receive = (event, stopping = false) => protocol.receive(protocol.decode(Uint8Array.from(encode(event)).buffer), send, stopping);
  protocol.open(send);
  assert.deepEqual(sent[0].language_hints, ['pt-br']);
  assert.equal(receive({ type: 'session_started', config: { model: 'transcribe-stream-2' } }), 'ready');
  protocol.audio(new ArrayBuffer(640), send);
  assert.ok(sent[1].data instanceof Uint8Array);
  receive({ type: 'draft', text: 'Bon' });
  receive({ type: 'draft', text: 'Bom' });
  protocol.end(send);
  assert.equal(sent[2].type, 'audio_done');
  receive({ type: 'committed', text: 'Bom dia', language_code: 'pt', words: [{ text: 'Bom', start_ms: 20, end_ms: 80 }] }, true);
  assert.equal(receive({ type: 'session_done' }, true), 'done');
  assert.deepEqual(updates.map(update => update.partial), ['Bon', 'Bom', '']);
  assert.deepEqual(updates.at(-1).transcript, { text: 'Bom dia', language: 'pt', segments: [{ text: 'Bom', startSecond: 0.02, endSecond: 0.08 }] });
});
