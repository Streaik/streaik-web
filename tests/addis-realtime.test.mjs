import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectAddisScribe, createGateway, liveTranscriptionProvider, supportsRealtimeSpeech } from '../packages/gateway/src/index.ts';
import { addisScribeSocket, addisVoiceSocket } from '../packages/gateway/src/addis.ts';
import { runMicrophone } from '../packages/chat/src/liveTranscription.ts';

const expiresAt = () => Math.floor(Date.now() / 1000) + 60;
const ticket = url => ({ token: 'one-use-fixture', url, expiresAt: expiresAt() });
const authenticate = { type: 'session.authenticate', token: 'one-use-fixture' };
const voice = { model: 'addisai/tts/wal', text: 'A complete utterance.', providerOptions: { addisai: { client_request_id: 'voice-turn' } } };
const scribe = 'addisai/stt/fr';
const scribeOptions = { native: { request_id: 'scribe-turn' } };
const voiceReady = { type: 'session.created', voice_id: 'wal-tona', language: 'wal', audio_format: 'mp3' };
const scribeReady = { type: 'session.created', request_id: 'scribe-turn', sample_rate: 16000, format: 'pcm_s16le', max_audio_seconds: 900 };
const transcript = { request_id: 'scribe-turn', text: 'bonjour', seconds: 1.2, usage: { settled: true, audio_seconds: 1.2 } };
const gateway = (fetch = url => Response.json(ticket(url.endsWith('/wal') ? addisVoiceSocket : addisScribeSocket))) =>
  createGateway(new URL('https://gateway.test/'), async () => ({ 'x-addisai-key': 'fixture-api-key' }), async (url, init) => fetch(url, init));

async function until(check, signal) {
  while (!check()) { signal.throwIfAborted(); await new Promise(resolve => setImmediate(resolve)); }
}

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
}

function mockSockets(t, onSend = () => {}) {
  const sockets = [];
  replaceGlobal(t, 'WebSocket', class extends EventTarget {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = 0;
    bufferedAmount = 0;
    frames = [];
    constructor(url) {
      super(); this.url = url; sockets.push(this);
      queueMicrotask(() => { if (!this.readyState) { this.readyState = 1; this.dispatchEvent(new Event('open')); } });
    }
    send(value) {
      assert.equal(this.readyState, 1);
      const event = typeof value === 'string' ? JSON.parse(value) : value;
      this.frames.push(event);
      onSend(this, event);
    }
    emit(value) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  });
  return sockets;
}

function mockMicrophone(t) {
  const tracks = [{ stop() {} }];
  replaceGlobal(t, 'navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => tracks, getAudioTracks: () => tracks }) } });
}

test('AddisAI exposes only supported direct speech and transcription models', () => {
  for (const language of ['am', 'om', 'ti', 'ha', 'sid', 'wal', 'sw', 'en', 'fr']) {
    assert.equal(liveTranscriptionProvider(`addisai/stt/${language}`), 'addisai');
    assert.equal(supportsRealtimeSpeech({ id: `addisai/tts/${language}`, type: 'speech', tags: ['realtime'] }), !['en', 'fr'].includes(language));
  }
  assert.equal(liveTranscriptionProvider('addisai/addis-1-alef'), undefined);
  assert.equal(supportsRealtimeSpeech({ id: 'addisai/tts/am', type: 'speech', tags: [] }), false);
});

test('browser AddisAI connections authenticate in the first frame and wait for provider settlement', async t => {
  const rest = [];
  const sockets = mockSockets(t, (socket, event) => {
    if (event.type === 'session.authenticate' && socket.url === addisScribeSocket) socket.emit({ ...scribeReady, max_audio_seconds: 1 });
    if (event.type === 'speech.create') {
      socket.emit({ type: 'audio.delta', request_id: 'different-turn', format: 'mp3', audio: 'AAAA' });
      socket.emit({ type: 'speech.completed', request_id: 'different-turn', data: {} });
      socket.emit({ type: 'audio.delta', request_id: event.request_id, format: 'mp3', audio: 'AQID' });
    }
  });
  const client = gateway((url, init) => {
    rest.push({ url, init });
    return Response.json(ticket(url.endsWith('/wal') ? addisVoiceSocket : addisScribeSocket));
  });
  t.mock.timers.enable({ apis: ['setInterval'] });
  replaceGlobal(t, 'AudioContext', class {
    async decodeAudioData(bytes) {
      assert.deepEqual(new Uint8Array(bytes), Uint8Array.of(1, 2, 3));
      return { sampleRate: 24000, getChannelData: () => Float32Array.of(0, 1, -1) };
    }
    async close() {}
  });
  const signal = AbortSignal.timeout(2000);
  let settled = false, preview;
  const pending = client.generateRealtimeSpeech(voice, signal, (bytes, rate) => { preview = [Array.from(new Int16Array(bytes.buffer)), rate]; })
    .then(result => { settled = true; return result; });
  await until(() => sockets[0]?.frames.length, signal);
  assert.deepEqual(sockets[0].frames, [authenticate]);
  sockets[0].emit(voiceReady);
  await until(() => preview, signal);
  assert.deepEqual(preview, [[0, 32767, -32767], 24000]);
  assert.equal(sockets[0].frames[1].type, 'speech.create');
  assert.equal(settled, false);
  t.mock.timers.tick(25_000);
  assert.deepEqual(sockets[0].frames[2], { type: 'ping' });
  sockets[0].emit({ type: 'speech.completed', request_id: 'voice-turn', data: { id: 'clip-1', usage: { currency: 'ETB' } } });
  const speech = await pending;
  assert.deepEqual(new Uint8Array(await speech.audio.arrayBuffer()), Uint8Array.of(1, 2, 3));
  assert.equal(speech.speechResponse.providerMetadata.addisai.usage.currency, 'ETB');
  assert.equal(sockets[0].url, addisVoiceSocket);
  assert.equal(rest[0].init.cache, 'no-store');
  assert.equal(JSON.parse(rest[0].init.body).sessionConfig.providerOptions.addisai.voice_id, 'wal-tona');

  const credential = await client.liveTranscriptionCredential(scribe, scribeOptions, signal);
  const wire = await connectAddisScribe(credential.session, signal);
  assert.throws(() => wire.sendAudio(new Uint8Array(3199)), /PCM16 audio limit/);
  sockets[1].bufferedAmount = 256_001;
  assert.throws(() => wire.sendAudio(new Uint8Array(3200)), /Recover with request ID scribe-turn/);
  sockets[1].bufferedAmount = 0;
  wire.sendAudio(new Uint8Array(32_000));
  assert.throws(() => wire.sendAudio(new Uint8Array(2)), /PCM16 audio limit/);
  sockets[1].emit({ type: 'transcript.partial', request_id: 'scribe-turn', text: 'bon' });
  wire.finish();
  wire.finish();
  assert.equal(wire.completion, null);
  sockets[1].emit({ type: 'transcript.completed', data: transcript });
  const received = await Array.fromAsync(wire);
  wire.close();
  assert.deepEqual(sockets[1].frames[0], authenticate);
  assert.ok(sockets[1].frames[1] instanceof Uint8Array && sockets[1].frames[1].length === 32_000);
  assert.deepEqual(sockets[1].frames[2], { type: 'audio.finish' });
  assert.equal(sockets[1].frames.length, 3);
  assert.equal(received[1].text, 'bon');
  assert.deepEqual(received.at(-1).data, transcript);
});

test('Addis Voices idempotent replay downloads the saved clip with the same request ID', async t => {
  const sockets = mockSockets(t, (socket, event) => {
    if (event.type === 'session.authenticate') socket.emit(voiceReady);
    if (event.type === 'speech.create') socket.emit({ type: 'speech.completed', request_id: event.request_id,
      idempotent_replay: true, data: { id: 'saved-clip' } });
  });
  const recovered = [];
  const speech = await gateway((url, init) => {
    if (!url.endsWith('/api/speech')) return Response.json(ticket(addisVoiceSocket));
    recovered.push(JSON.parse(init.body).providerOptions.addisai);
    return Response.json({ audio: { base64: 'BAUG', format: 'mp3', mediaType: 'audio/mpeg' } });
  }).generateRealtimeSpeech(voice, AbortSignal.timeout(2000));
  assert.deepEqual(new Uint8Array(await speech.audio.arrayBuffer()), Uint8Array.of(4, 5, 6));
  assert.deepEqual(recovered, [{ clip_id: 'saved-clip', client_request_id: 'voice-turn' }]);
  assert.deepEqual(sockets.map(socket => socket.frames.map(frame => frame.type)), [['session.authenticate', 'speech.create']]);
});

test('Addis Voices sends cancellation before closing and marks a submitted disconnect as potentially billed', async t => {
  const sockets = mockSockets(t, (socket, event) => { if (event.type === 'session.authenticate') socket.emit(voiceReady); });
  const signal = AbortSignal.timeout(2000);
  const cancel = new AbortController();
  const client = gateway();
  const cancelled = assert.rejects(client.generateRealtimeSpeech(voice, AbortSignal.any([signal, cancel.signal])), { name: 'AbortError' });
  await until(() => sockets[0]?.frames.length === 2, signal);
  cancel.abort();
  await cancelled;
  assert.deepEqual(sockets[0].frames.at(-1), { type: 'speech.cancel' });
  assert.equal(sockets[0].readyState, 3);

  const interrupted = assert.rejects(client.generateRealtimeSpeech(voice, signal), { billableSpeechAttempt: true, message: /Recover with request ID voice-turn/ });
  await until(() => sockets[1]?.frames.length === 2, signal);
  sockets[1].close();
  await interrupted;
});

test('Addis Scribe rejects an unsettled final transcript and closes on abort during authentication', async t => {
  const sockets = mockSockets(t);
  const signal = AbortSignal.timeout(2000);
  const { session } = await gateway().liveTranscriptionCredential(scribe, scribeOptions, signal);
  const cancel = new AbortController();
  const rejected = assert.rejects(connectAddisScribe(session, AbortSignal.any([signal, cancel.signal])), { name: 'AbortError' });
  await until(() => sockets[0]?.frames.length, signal);
  cancel.abort();
  await rejected;
  assert.equal(sockets[0].readyState, 3);

  const pending = connectAddisScribe(session, signal);
  sockets[1].addEventListener('open', () => sockets[1].emit(scribeReady), { once: true });
  const wire = await pending;
  wire.finish();
  const read = assert.rejects(Array.fromAsync(wire), /Recover with request ID scribe-turn/);
  sockets[1].emit({ type: 'transcript.completed', data: { ...transcript, usage: { settled: false } } });
  await read;
  assert.equal(wire.completion, null);
  assert.equal(sockets[1].readyState, 3);
});

test('Addis Scribe publishes an immediate replay without starting PCM capture', async t => {
  const sockets = mockSockets(t, (socket, event) => {
    if (event.type === 'session.authenticate') socket.emit({ type: 'transcript.completed', data: transcript });
  });
  mockMicrophone(t);
  replaceGlobal(t, 'AudioContext', class { constructor() { assert.fail('Replayed transcripts must not start PCM capture'); } });
  const updates = [];
  await runMicrophone(gateway(), scribe, scribeOptions, { signal: AbortSignal.timeout(2000), stop: new AbortController().signal,
    ready: () => assert.fail('Replayed transcripts must not enter recording'), update: (...update) => updates.push(update) });
  assert.deepEqual(sockets[0].frames, [authenticate]);
  assert.deepEqual(updates, [[{ text: 'bonjour', segments: [], language: 'fr', durationInSeconds: 1.2,
    providerMetadata: { addisai: { request_id: 'scribe-turn', response: transcript, usage: transcript.usage } } }, '']]);
});

test('Addis Scribe keeps native speaker previews and final speaker labels', async t => {
  const segment = { text: 'bonjour', start: 0, end: 1.2, speaker: 2 };
  const sockets = mockSockets(t, (socket, event) => {
    if (event.type === 'session.authenticate') socket.emit(scribeReady);
    if (event.type === 'audio.finish') socket.emit({ type: 'transcript.completed', data: { ...transcript, segments: [segment] } });
  });
  mockMicrophone(t);
  const node = { connect: next => next, disconnect() {} };
  replaceGlobal(t, 'AudioContext', class {
    audioWorklet = { addModule: async () => {} };
    destination = node;
    createMediaStreamSource() { return node; }
    createGain() { return { ...node, gain: {} }; }
    async resume() {}
    async close() {}
  });
  let port;
  replaceGlobal(t, 'AudioWorkletNode', class {
    constructor() {
      this.port = port = { close() {}, postMessage: () => port.onmessage({ data: 'flushed' }) };
      Object.assign(this, node);
    }
  });
  const stop = new AbortController();
  const updates = [];
  await runMicrophone(gateway(), scribe, { native: { ...scribeOptions.native, speakers: true } }, {
    signal: AbortSignal.timeout(2000), stop: stop.signal, update: (...update) => updates.push(update), ready: () => {
      port.onmessage({ data: new ArrayBuffer(3200) });
      sockets[0].emit({ type: 'transcript.segment', segments: [segment], uncommitted: ' tout le monde' });
      stop.abort();
    },
  });
  const labeled = { text: 'bonjour', startSecond: 0, endSecond: 1.2, speaker: '2' };
  assert.deepEqual(updates.map(([result, partial]) => [result.segments, partial]), [[[labeled], ' tout le monde'], [[labeled], '']]);
  assert.deepEqual(sockets[0].frames[0], authenticate);
  assert.equal(sockets[0].frames[1].byteLength, 3200);
  assert.deepEqual(sockets[0].frames[2], { type: 'audio.finish' });
});

test('AddisAI rejects a token URL with query credentials and rejects overlong leases', async () => {
  for (const response of [ticket(`${addisScribeSocket}?token=one-use-fixture`), { ...ticket(addisScribeSocket), expiresAt: expiresAt() + 120 }]) {
    const gateway = createGateway(new URL('https://gateway.test/'), async () => ({}), async () => Response.json(response));
    await assert.rejects(() => gateway.liveTranscriptionCredential('addisai/stt/fr', undefined, AbortSignal.timeout(2000)), /invalid or expired/);
  }
});
