import assert from 'node:assert/strict';
import test from 'node:test';
import { realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { isLiveTranscriptionModel, readLiveTranscriptionCredential, readTranscript } from '../packages/gateway/src/transcriptions.ts';
import { nativeTranscriptionProtocol } from '../packages/chat/src/nativeSocketTranscription.ts';
import { startPhonicVoice, phonicResume } from '../packages/chat/src/phonicVoice.ts';

const model = 'reson8/rumble-2', url = 'wss://api.reson8.dev/v1/speech-to-text/realtime';
const ticket = { url, token: 'temporary', expiresAt: Math.floor(Date.now() / 1000) + 600 };
const credential = readLiveTranscriptionCredential(model, ticket);

test('batch speaker labels and native metadata survive both response formats without inferred usage', () => {
  for (const native of [true, false]) for (const providerMetadata of [
    { reson8: { segments: [{ text: 'Hi', start_ms: 100, duration_ms: 800, speaker_id: 0 }] } },
    { returnzero: { results: { utterances: [{ msg: 'Hi', start_at: 100, duration: 800, spk: 0 }] } } },
  ]) {
    const result = readTranscript({ text: 'Hi', providerMetadata }, native);
    assert.deepEqual(result.segments, [{ text: 'Hi', startSecond: .1, endSecond: .9, speaker: '0' }]);
    assert.deepEqual(result.providerMetadata, providerMetadata); assert.equal(result.usage, undefined);
  }
});

test('Reson8 uses a temporary subprotocol, no credential in query, retains speaker zero and waits for the matching flush', () => {
  for (const id of ['reson8/rumble-2-flash', 'returnzero/sommers', 'returnzero/whisper']) assert.equal(isLiveTranscriptionModel(id, true), false);
  for (const change of [{ url: url + '?token=oops' }, { expiresAt: 1 }, { expiresAt: ticket.expiresAt + 500 }])
    assert.throws(() => readLiveTranscriptionCredential(model, { ...ticket, ...change }));
  const updates = [], frames = [], send = frame => frames.push(frame);
  const protocol = nativeTranscriptionProtocol(credential, model, 'nl,en', { update: (...args) => updates.push(args) },
    { diarize: true, max_speakers: 3, api_key: 'secret', eager_turn_probability: 0.1 });
  assert.deepEqual(protocol.subprotocols, ['bearer', ticket.token]);
  assert.doesNotMatch(protocol.url, /secret|temporary|eager/);
  wsAudio(protocol, send, frames);
  protocol.receive({ type: 'transcript', text: 'partial', is_final: false }, send, false);
  assert.equal(updates.at(-1)[1], 'partial');
  protocol.end(send);
  protocol.receive({ type: 'transcript', text: 'hello', speaker_id: 0, start_ms: 100, duration_ms: 800, is_final: true }, send, true);
  assert.equal(protocol.receive({ type: 'flush_confirmation', id: 'other' }, send, true), undefined);
  assert.equal(protocol.receive({ type: 'flush_confirmation', id: frames.at(-1).id }, send, true), 'done');
  const [result, partial] = updates.at(-1);
  assert.equal(partial, ''); assert.equal(result.text, 'hello'); assert.equal(result.segments[0].endSecond, .9);
  assert.equal(result.providerMetadata.reson8.transcripts[0].speaker_id, 0); assert.equal(result.usage, undefined);
  assert.equal(result.segments[0].speaker, '0');
});

function wsAudio(protocol, send, frames) {
  const samples = new ArrayBuffer(640);
  protocol.audio(samples, send); assert.equal(frames[0], samples);
}

test('Reson8 turns commit only the last candidate and never forward realtime-only options', () => {
  const turns = [], frames = [], send = frame => frames.push(frame);
  const callbacks = { turns: { preview() {}, turn: t => turns.push(t) } };
  const protocol = nativeTranscriptionProtocol(credential, model, 'en', callbacks, { mode: 'turns', diarize: true, max_speakers: 4 });
  assert.equal(new URL(protocol.url).pathname, '/v1/speech-to-text/turns');
  assert.doesNotMatch(protocol.url, /diarize|speakers|interim/);
  assert.throws(() => nativeTranscriptionProtocol(credential, model, 'en', callbacks, { eager_turn_probability: .6 }));
  for (const packet of [{ type: 'turn_start' }, { type: 'turn_end_candidate', text: 'first' }, { type: 'turn_end_candidate', text: 'last' }])
    protocol.receive(packet, send, false);
  assert.deepEqual(turns, []);
  for (let i = 0; i < 2; i++) protocol.receive({ type: 'turn_end' }, send, false);
  assert.deepEqual(turns, ['last']); protocol.end(send); assert.deepEqual(frames, [{ type: 'flush_request' }]);
});

test('Phonic direct speech, fragmented input, approval handoff, interruption and native reconnect without another config', async t => {
  const id = 'phonic/agents/main/help', url = 'wss://api.phonic.ai/v1/sts/ws';
  assert.equal(realtimeProtocolForModel({ id, type: 'audio', tags: ['agent', 'realtime'] }), 'phonic');
  assert.equal(phonicResume(1001, 'restarting'), true); assert.equal(phonicResume(1001, ''), false);
  assert.equal(phonicResume(4800, ''), false); assert.equal(phonicResume(1000, ''), false);
  const lease = { url, token: 'ph_session_first', expiresAt: Math.floor(Date.now() / 1000) + 60 };
  assert.throws(() => readProviderVoiceCredential('phonic', { ...lease, token: 'upstream-key' }, id));
  assert.throws(() => readProviderVoiceCredential('phonic', { ...lease, url: url + '?stolen=1' }, id));
  const replace = (key, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  };
  let capture, arrived, tokens = 0;
  const rows = new Map(), approvals = [], cancelled = [], failures = [];
  const node = () => ({ connect: next => next, disconnect() {} });
  replace('navigator', { mediaDevices: { async getUserMedia() { return { getTracks: () => [{ stop() {} }] }; } } });
  replace('AudioContext', class {
    state = 'running'; currentTime = 0; destination = {}; audioWorklet = { async addModule() {} };
    async resume() {} async close() { this.state = 'closed'; }
    createMediaStreamSource() { return node(); } createGain() { return { ...node(), gain: {} }; }
    createBuffer(_, length, rate) { return { duration: length / rate, getChannelData: () => new Float32Array(length) }; }
    createBufferSource() { return { ...node(), start() {}, stop() {} }; }
  });
  replace('AudioWorkletNode', class { port = { close() {} }; connect = node().connect; disconnect() {} constructor() { capture = this; } });
  replace('WebSocket', class {
    static OPEN = 1; readyState = 1; bufferedAmount = 0; frames = [];
    constructor(url) { this.url = new URL(url); arrived(this); }
    receive(type, fields = {}) { this.onmessage({ data: JSON.stringify({ type, ...fields }) }); }
    send(data) { this.frames.push(JSON.parse(data)); } close() { this.readyState = 3; }
  });
  const connected = new Promise(resolve => { arrived = resolve; });
  const controller = new AbortController(); t.after(() => controller.abort());
  const start = startPhonicVoice({ async providerVoiceCredential() {
    return readProviderVoiceCredential('phonic', { ...lease, token: `ph_session_${++tokens}` }, id);
  } }, id, controller.signal, { publish: row => rows.set(row.id, row), failure: e => failures.push(e), closed() {},
    tools: (row, calls) => approvals.push([row.id, ...calls]), cancelTools: row => cancelled.push(row) },
  { preview() {}, notice() {}, tools: [{ name: 'lookup', parameters: { type: 'object' } }] });
  const socket = await connected; socket.onopen();
  const first = socket.frames[0]; assert.equal(first.type, 'config'); assert.equal(first.agent, 'help'); assert.equal(first.model, undefined);
  assert.equal(first.tools[0].tool_schema.function.strict, true); assert.equal(capture, undefined);
  socket.receive('conversation_created', { conversation_id: 'conv A' }); socket.receive('ready_to_start_conversation');
  const session = await start; capture.port.onmessage({ data: new ArrayBuffer(1920) });
  assert.equal(socket.frames.length, 4); assert.equal(Buffer.from(socket.frames[1].audio, 'base64').length, 640);
  socket.receive('user_started_speaking'); socket.receive('input_text', { language: 'en', text: 'one' });
  socket.receive('user_finished_speaking'); socket.receive('input_text', { language: 'en', text: ' more' });
  socket.receive('assistant_started_speaking'); socket.receive('audio_chunk', { audio: '/38AQA==', text: 'hello there' });
  socket.receive('user_started_speaking'); socket.receive('interrupted_response', { text: 'hello' });
  assert.deepEqual([...rows.values()].map(row => row.parts[0].text), ['one more', 'hello']);
  const call = { tool_name: 'lookup', tool_call_id: 'one', parameters: { number: 2 } };
  socket.receive('tool_call', call); socket.receive('tool_call', call);
  assert.equal(approvals.length, 1); assert.equal(socket.frames.length, 4);
  const resumed = new Promise(resolve => { arrived = resolve; });
  socket.onclose({ code: 1012, reason: '' });
  session.toolResult('one', { value: 3 }); session.continueTools('auto');
  const second = await resumed; second.onopen(); assert.equal(second.url.searchParams.get('reconnect_conv_id'), 'conv A');
  assert.equal(second.url.searchParams.get('session_token'), 'ph_session_2'); assert.deepEqual(second.frames, []);
  second.receive('conversation_reconnected'); second.receive('tool_call', call);
  assert.deepEqual(second.frames, [{ type: 'tool_call_output', tool_call_id: 'one', output: { value: 3 } }]);
  second.receive('tool_call', { ...call, tool_call_id: 'two' }); second.receive('tool_call_interrupted', { ...call, tool_call_id: 'two' });
  session.toolResult('two', 'late'); assert.deepEqual(cancelled, [approvals[1][0]]); assert.equal(second.frames.length, 1);
  assert.equal(approvals.length, 2); assert.deepEqual(failures, []); session.stop();
});
