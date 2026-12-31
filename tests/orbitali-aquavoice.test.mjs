import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { isLiveTranscriptionModel, readLiveTranscriptionCredential, readTranscript, transcriptionBody } from '../packages/gateway/src/transcriptions.ts';
import { nativeTranscriptionProtocol } from '../packages/chat/src/nativeSocketTranscription.ts';
import { startOrbitaliVoice } from '../packages/chat/src/orbitaliVoice.ts';

const agent = 'orbitali/agents/9dbf0d0b-2b55-45de-8c41-7a2d9b0ce8e9';
const url = `wss://us-west.orbitali.ai/ws/${agent.slice(9)}?token=short&region=a%2Bb`;
const expiresAt = Math.floor(Date.now() / 1000) + 60;
const dictation = 'aquavoice/dictation';
const ticket = { url: 'wss://api.aquavoice.com/v1/dictations/ws', expiresAt, token: 'aqcs_short' };

test('Aqua accepts only a fresh dictation credential and returns one final transcript, not concatenated previews', () => {
  assert.equal(isLiveTranscriptionModel('aquavoice/avalon-2', true), false);
  for (const bad of [{ url: ticket.url + '?token=oops' }, { token: 'aqk_live' }, { expiresAt: 1 }])
    assert.throws(() => readLiveTranscriptionCredential(dictation, { ...ticket, ...bad }));
  const updates = [], frames = [], send = frame => { frames.push(frame); };
  const context = { dictionary: ['Streaik'] };
  const protocol = nativeTranscriptionProtocol(readLiveTranscriptionCredential(dictation, ticket), dictation, 'nl',
    { update: (...args) => updates.push(args) }, { context });
  assert.deepEqual(protocol.subprotocols, ['aqua', ticket.token]);
  assert.equal(protocol.url, ticket.url + '?input_format=pcm_16000&partials=true&language=nl');
  assert.equal(protocol.receive({ type: 'dictation.started', request_id: 'r' }, send), 'ready');
  protocol.audio(new ArrayBuffer(262146), send);
  assert.deepEqual(frames[0], { type: 'input.context', context });
  assert.deepEqual(frames.slice(1).map(x => x.byteLength), [262144, 2]);
  protocol.receive({ type: 'dictation.speech_started', offset_ms: 20 }, send);
  for (const text of ['He', 'Hello']) protocol.receive({ type: 'dictation.partial', text }, send);
  assert.equal(updates.at(-1)[1], 'Hello');
  protocol.end(send);
  assert.deepEqual(frames.at(-1), { type: 'input.close' });
  assert.equal(protocol.receive({ type: 'dictation.done', request_id: 'r', text: 'Hello!', audio_duration_ms: 3200 }, send, true), 'done');
  const [final, preview] = updates.at(-1);
  assert.equal(preview, ''); assert.equal(final.text, 'Hello!'); assert.deepEqual(final.usage, { audio_duration_ms: 3200 });
  assert.equal(final.providerMetadata.gateway.cost, 10 * .49 / 3600);
  assert.equal(final.providerMetadata.aquavoice.boundaries[0].offset_ms, 20);
  assert.throws(() => protocol.receive({ type: 'dictation.error', status: 403 }, send));
});

test('Avalon native and compatibility transcripts preserve speakers and word metadata', async () => {
  const model = 'aquavoice/avalon-2';
  const { body } = await transcriptionBody('/v1/audio/transcriptions', model, new File(['abc'], 'audio.wav', { type: 'audio/wav' }),
    { diarization: true, providerOptions: { aquavoice: { job: true } } });
  assert.equal(body.get('response_format'), 'diarized_json'); assert.equal(body.get('job'), 'true');
  const raw = { text: 'Hi.', usage: { type: 'duration', seconds: 3.2 }, turns: [{ text: 'Hi.', speaker: 'spk_1', start: 1.8, end: 2.2,
    words: [{ text: 'Hi.', start: 1.8, end: 2.2, speaker_confidence: .99, overlap: false }] }] };
  for (const native of [true, false]) {
    const result = readTranscript(native ? raw : { text: raw.text, providerMetadata: { aquavoice: raw } }, native, model);
    assert.equal(result.segments[0].speaker, 'spk_1'); assert.equal(result.words[0].speaker_confidence, .99);
    assert.deepEqual(result.providerMetadata.aquavoice, raw);
  }
});

test('Orbitali uses the signed regional URL unchanged, starts capture on session.started and interrupts active playback', async t => {
  assert.equal(realtimeProtocolForModel({ id: agent, type: 'audio', tags: ['agent', 'realtime'] }), 'orbitali');
  for (const bad of [{ url: 'wss://orbitali.ai.invalid/?token=short' }, { token: 'orb_live_secret' }, { expiresAt: 1 }])
    assert.throws(() => readProviderVoiceCredential('orbitali', { url, token: 'short', expiresAt, ...bad }, agent));
  function replace(key, value) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  let capture, stopped = false;
  const outputs = [], sent = [], messages = [], node = { connect: x => x, disconnect() {} };
  const opened = Promise.withResolvers();
  replace('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { stopped = true; } }] }) } });
  replace('WebSocket', class {
    static OPEN = 1; readyState = 1; bufferedAmount = 0;
    constructor(address) { assert.equal(address, url); opened.resolve(this); }
    send(value) { sent.push(JSON.parse(value)); }
    receive(packet) { this.onmessage({ data: JSON.stringify(packet) }); }
    close() { this.closed = true; }
  });
  replace('AudioContext', class {
    currentTime = 0; destination = {}; state = 'running'; audioWorklet = { async addModule() {} };
    constructor(options) { this.options = options; }
    async resume() {} async close() {}
    createMediaStreamSource() { return node; } createGain() { return { ...node, gain: {} }; }
    createBuffer(channels, n, rate) { assert.equal(rate, 24000); return { duration: n / rate, getChannelData: () => new Float32Array(n) }; }
    createBufferSource() { const output = { ...node, start() {}, stop() { this.stopped = true; } }; outputs.push(output); return output; }
  });
  replace('AudioWorkletNode', class {
    port = { close() {} }; connect = node.connect; disconnect() {}
    constructor(context) { assert.equal(context.options.sampleRate, 16000); capture = this; }
  });
  const gateway = createGateway(new URL('https://gateway.test/'), () => ({}), async (path, init) => {
    assert.equal(path, 'https://gateway.test/api/realtime/token/' + agent); assert.equal(init.cache, 'no-store');
    return Response.json({ url, token: 'short', expiresAt });
  });
  const promise = startOrbitaliVoice(gateway, agent, new AbortController().signal,
    { failure: assert.fail, publish: entry => messages.push(entry), closed() {} });
  const socket = await opened.promise;
  assert.equal(capture, undefined);
  socket.receive({ type: 'session.started', callId: 'fixture' });
  const session = await promise;
  capture.port.onmessage({ data: new ArrayBuffer(640) });
  assert.equal(sent[0].type, 'input_audio'); assert.equal(atob(sent[0].audio).length, 640);
  for (let i = 0; i < 2; i++) socket.receive({ type: 'output_audio', encoding: 'pcm16', sampleRate: 24000, audio: 'AQI=' });
  socket.receive({ type: 'clear' });
  assert.equal(outputs.length, 2); assert.ok(outputs.every(x => x.stopped));
  for (const role of ['user', 'assistant']) socket.receive({ type: 'transcript', role, text: 'Hi' });
  assert.deepEqual(messages.map(x => x.role), ['user', 'assistant']);
  session.stop(); assert.deepEqual(sent.at(-1), { type: 'stop' }); assert.ok(socket.closed && stopped);
});
