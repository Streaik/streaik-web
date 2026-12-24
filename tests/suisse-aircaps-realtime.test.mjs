import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, liveTranscriptionProvider, realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { readLiveTranscriptionCredential } from '../packages/gateway/src/transcriptions.ts';
import { nativeTranscriptionProtocol } from '../packages/chat/src/nativeSocketTranscription.ts';
import { startSuisseSpeechVoice } from '../packages/chat/src/suisseSpeechVoice.ts';
import { hasRealtimeUsage } from '../packages/chat/src/messageMetadata.ts';

const suisse = 'suissespeech/voice-agent-realtime', suisseUrl = 'wss://api.suisse-speech.ch/v1/agent/stream';
const air = 'aircapsai/aircaps-live-1', stream = 'aircapsai/a5s-streaming-v1', airUrl = 'wss://api.aircaps.com/v1/realtime';
const sat = 'sat_0123456789_abcdefghijklmnopqrstu', rt = 'aircaps_rt_fixture';
const expiry = () => Math.floor(Date.now() / 1000) + 55;

test('direct speech protocols accept only the documented socket and a fresh ephemeral credential', async () => {
  assert.equal(realtimeProtocolForModel({ id: suisse, type: 'audio', tags: ['agent', 'realtime'] }), 'suissespeech');
  assert.equal(realtimeProtocolForModel({ id: suisse, type: 'speech', tags: ['realtime'] }), undefined);
  assert.equal(liveTranscriptionProvider('aircapsai/a5s-async-v1'), undefined);
  assert.equal(liveTranscriptionProvider('suissespeech/speech-to-text-realtime'), undefined);
  for (const [model, url, token, read] of [
    [suisse, suisseUrl, sat, payload => readProviderVoiceCredential('suissespeech', payload, suisse)],
    [air, airUrl, rt, payload => readLiveTranscriptionCredential(air, payload)],
  ]) {
    assert.equal(read({ url, token, expiresAt: expiry() }).url, url);
    for (const invalid of [{ url: url + '?token=unexpected' }, { token: 'aircaps_sk_permanent' }, { expiresAt: 1 }, { expiresAt: expiry() + 200 }])
      assert.throws(() => read({ url, token, expiresAt: expiry(), ...invalid }));
    const gateway = createGateway(new URL('https://gateway.example.test/'), () => ({ authorization: 'Bearer gateway-credential' }), async (target, init) => {
      assert.equal(target, `https://gateway.example.test/api/realtime/token/${model}`);
      assert.equal(init.cache, 'no-store');
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer gateway-credential');
      return Response.json({ url, token, expiresAt: expiry() });
    });
    const signal = new AbortController().signal;
    if (model === suisse) await gateway.providerVoiceCredential(model, {}, signal);
    else await gateway.liveTranscriptionCredential(model, undefined, signal);
  }
});

test('AirCaps waits for ready, applies Unicode edits, emits a turn once and retains provider billing', () => {
  const sent = [], results = [], turns = [], send = frame => sent.push(frame);
  const credential = readLiveTranscriptionCredential(air, { url: airUrl, token: rt, expiresAt: expiry() });
  const protocol = nativeTranscriptionProtocol(credential, air, 'auto', { update: (...result) => results.push(result),
    turns: { preview() {}, turn: value => turns.push(value) } }, { word_timestamps: true, end_of_turn_mode: 'balanced' });
  assert.equal(new URL(protocol.url).searchParams.get('token'), rt);
  protocol.open(send);
  protocol.audio(new ArrayBuffer(640), send);
  assert.deepEqual(sent[0], { type: 'start', client: 'direct', model: 'aircaps-live-1', encoding: 'pcm_s16le', sample_rate: 16000,
    channels: 1, language: 'auto', end_of_turn: true, end_of_turn_mode: 'balanced', transcript_text: 'incremental', word_timestamps: true });
  assert.equal(sent.length, 1);
  const receive = (type, packet) => protocol.receive({ type, ...packet }, send, false);
  assert.equal(receive('ready', { model: 'aircaps-live-1', sample_rate: 16000, encoding: 'pcm_s16le', language: 'auto' }), 'ready');
  protocol.audio(new ArrayBuffer(1280), send);
  assert.deepEqual(sent.slice(1).map(frame => frame.byteLength), [640, 640]);
  receive('transcript', { text_append: 'A 🦆', is_final: false, final_chars: 1 });
  assert.equal(results.at(-1)[1], '🦆');
  receive('transcript', { text_delete: 1, text_append: 'duck.', is_final: true, word_offset: 0,
    words: [{ word: 'duck', start: 0.1, end: 0.4 }], token_languages: [['duck', 'en', 0.98]], end_of_turn: true });
  receive('transcript', { text_append: '', is_final: true });
  assert.deepEqual(turns, ['A duck.']);
  protocol.end(send);
  assert.deepEqual(sent.at(-1), { type: 'finish' });
  assert.equal(receive('finished', { audio_ms: 750, billed_ms: 800, quota_ms: 10000 }), 'done');
  receive('finished', { audio_ms: 1, billed_ms: 1 });
  assert.equal(results.at(-1)[0].text, 'A duck.');
  assert.equal(results.at(-1)[0].durationInSeconds, .75);
  assert.equal(results.at(-1)[0].realtimeUsage.billedAudioMs, 800);
  assert.equal(results.at(-1)[0].providerMetadata.aircapsai.token_languages[0][1], 'en');
  assert.ok(!JSON.stringify(results).includes(rt));
});

test('A5S replaces pending speaker turns and keeps each finalized speaker turn once', () => {
  const sent = [], results = [], send = frame => sent.push(frame);
  const protocol = nativeTranscriptionProtocol({ provider: 'aircapsai', url: airUrl, secret: rt }, stream, 'en', { update: result => results.push(result) });
  protocol.open(send);
  assert.equal(sent[0].diarization, true);
  assert.equal(sent[0].end_of_turn, undefined);
  const event = (type, packet) => protocol.receive({ type, ...packet }, send, false);
  event('ready', { model: 'a5s-streaming-v1', sample_rate: 16000, encoding: 'pcm_s16le' });
  const first = { speaker: 'speaker_0', start: 0, end: 1, text: 'Hello.', is_final: true };
  const second = { speaker: 'speaker_1', start: 1, end: null, text: 'Again?', is_final: false };
  event('transcript', { text: 'Hello. Again?', utterances: [first, second] });
  event('transcript', { text: 'Hello. Again.', is_final: true, utterances: [{ ...second, text: 'Again.', end: 2, is_final: true }] });
  event('finished', { audio_ms: 2000, billed_ms: 2000 });
  assert.deepEqual(results.at(-1).segments.map(item => [item.speaker, item.text]), [['speaker_0', 'Hello.'], ['speaker_1', 'Again.']]);
});

test('SuisseSpeech starts once, calls native tools once, clears playback and drains usage on stop', async t => {
  let arrived, capture, audio;
  const frames = [], nodes = [], messages = [], failures = [], previews = [];
  const replace = (key, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  };
  const node = () => ({ connect: next => next, disconnect() {} });
  replace('navigator', { mediaDevices: { async getUserMedia({ audio }) { assert.equal(audio.echoCancellation, true); return { getTracks: () => [{ stop() {} }] }; } } });
  replace('AudioContext', class {
    state = 'running'; currentTime = 0; destination = {}; audioWorklet = { async addModule() {} };
    constructor(config) { if (!config) audio = this; }
    async resume() {} async close() { this.state = 'closed'; }
    createMediaStreamSource() { return node(); } createGain() { return { ...node(), gain: {} }; }
    createBuffer(_, length, rate) { return { duration: length / rate, getChannelData: () => new Float32Array(length) }; }
    createBufferSource() { const source = { ...node(), start() {}, stop() { this.stopped = true; } }; nodes.push(source); return source; }
  });
  replace('AudioWorkletNode', class { port = { close() {} }; connect = node().connect; disconnect() {} constructor() { capture = this; } });
  replace('WebSocket', class {
    static OPEN = 1; readyState = 1; bufferedAmount = 0;
    constructor(url, protocols) { assert.equal(url, suisseUrl); assert.deepEqual(protocols, ['suisse.v1', `key.${sat}`]); arrived(this); }
    send(data) { frames.push(typeof data === 'string' ? JSON.parse(data) : data); }
    close() {} receive(type, fields) { this.onmessage({ data: JSON.stringify({ type, ...fields }) }); }
  });
  const controller = new AbortController(); t.after(() => controller.abort());
  let closed = 0, calls = 0;
  const connected = new Promise(resolve => { arrived = resolve; });
  const start = startSuisseSpeechVoice({ async providerVoiceCredential() {
    return readProviderVoiceCredential('suissespeech', { url: suisseUrl, token: sat, expiresAt: expiry() }, suisse);
  } }, suisse, { native: { dialect: 'bern' }, tools: [{ name: 'lookup' }], preview: value => previews.push(value), notice() {},
    async execute(call) { calls++; assert.deepEqual(call.input, { id: 2 }); return { result: 3 }; },
  }, controller.signal, { publish: message => messages.push(message), failure: error => failures.push(error), closed: () => closed++ });
  const socket = await connected;
  socket.onopen();
  assert.equal(frames[0].type, 'session.start');
  assert.equal(frames[0].dialect, 'bern');
  assert.equal(capture, undefined);
  socket.receive('session.ready', { input: { encoding: 'pcm16', sample_rate_hz: 16000 },
    output: { encoding: 'pcm16', sample_rate_hz: 24000, transport: 'json' }, turn_taking: { mode: 'manual' } });
  const session = await start;
  capture.port.onmessage({ data: new ArrayBuffer(1280) });
  assert.equal(frames.at(-1).byteLength, 1280);
  session.manualTurn();
  assert.equal(frames.at(-1).type, 'input.commit');
  socket.receive('user.transcript.partial', { text: 'Grüe' });
  assert.equal(previews.at(-1), 'Grüe');
  socket.receive('user.transcript.final', { text: 'Grüezi', language: 'de-CH' });
  socket.receive('reply.started', { reply_id: 'rp_1' });
  socket.receive('audio.chunk', { reply_id: 'rp_1', data: Buffer.alloc(1920).toString('base64') });
  const call = { reply_id: 'rp_1', call_id: 'tc_1', name: 'lookup', arguments: { id: 2 } };
  socket.receive('tool.call', call); socket.receive('tool.call', call);
  audio.currentTime = 0.02;
  socket.receive('audio.clear', { reply_id: 'rp_1' });
  assert.ok(nodes[0].stopped);
  assert.deepEqual(frames.at(-1), { type: 'playback.mark', reply_id: 'rp_1', played_ms: 20 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.deepEqual(frames.at(-1), { type: 'tool.result', call_id: 'tc_1', output: { result: 3 } });
  socket.receive('reply.done', { reply_id: 'rp_1', status: 'interrupted', transcript: 'Hi' });
  session.stop();
  assert.equal(frames.at(-1).type, 'session.end');
  socket.receive('session.complete', { duration_s: 2.25, billable_seconds: 2.25 });
  assert.equal(closed, 1);
  assert.equal(failures.length, 0);
  assert.equal(messages.filter(hasRealtimeUsage).length, 1);
  assert.equal(messages.at(-1).metadata.providerMetadata.suissespeech.billable_seconds, 2.25);
  assert.ok(!JSON.stringify(messages).includes(sat));
});
