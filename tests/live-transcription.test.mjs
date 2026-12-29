import assert from 'node:assert/strict';
import test from 'node:test';
import { assemblyAITranscript, deepgramTranscript, shihabTranscript } from '../packages/chat/src/binaryTranscription.ts';
import { chatTranscriptionTurns } from '../packages/chat/src/chatTranscriptionTurns.ts';
import { runMicrophone } from '../packages/chat/src/liveTranscription.ts';
import { chatVoiceTranscription } from '../packages/chat/src/chatVoiceModels.ts';
import { createGateway } from '../packages/gateway/src/index.ts';
import { isLiveTranscriptionModel, readLiveTranscriptionCredential, supportsFileTranscription, usesTranscriptionWebSocket } from '../packages/gateway/src/transcriptions.ts';

const deepgram = 'deepgram/nova-3';

test('Shihab accepts only fresh scoped grants on the exact native stream, never the generic ticket route', async () => {
  const model = 'shihab/shihab-asr-v1', url = 'wss://api.shihab.co.uk/v1/listen/stream';
  const expiresAt = Math.floor(Date.now() / 1000) + 60;
  const grant = { url, token: 'sht_fixture', expiresAt };
  let issued = 0;
  const gateway = createGateway(new URL('https://gateway.test/'), scope => {
    assert.deepEqual(scope, { kind: 'realtime', provider: 'shihab' });
    return { authorization: 'Bearer app-session' };
  }, async (target, init) => {
    assert.equal(target, `https://gateway.test/api/realtime/token/${model}`);
    assert.equal(init.cache, 'no-store');
    assert.deepEqual(JSON.parse(init.body), {});
    return Response.json({ ...grant, token: `sht_${++issued}` });
  });
  for (const secret of ['sht_1', 'sht_2']) {
    const lease = await gateway.liveTranscriptionCredential(model, { language: 'ar-PS', native: { token: 'ignored' } }, AbortSignal.timeout(1000));
    assert.equal(lease.secret, secret);
    assert.equal(lease.url, `${url}?model=shihab-asr-v1&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&language=ar-PS`);
  }
  for (const override of [{ token: 'shk_live_never' }, { token: 'sht_' }, { expiresAt: 1 }, { expiresAt: expiresAt + 500 },
    { url: url + '?token=bad' }, { url: 'wss://elsewhere.test/v1/listen/stream' }])
    assert.throws(() => readLiveTranscriptionCredential(model, { ...grant, ...override }));
  const capture = { socket: true, peer: false }, catalog = [{ id: model, type: 'transcription', tags: ['realtime'] }];
  assert.equal(chatVoiceTranscription(catalog, capture, { transcription: { id: model } }).id, model);
  for (const id of ['sm/sm-asr-v1', 'sm/sm-asr-v2', 'shihab/shihab-tts-v1']) {
    assert.equal(isLiveTranscriptionModel(id, true), false);
    await assert.rejects(gateway.liveTranscriptionCredential(id, { catalogRealtime: true }, AbortSignal.timeout(1000)));
  }
});

test('Shihab streams direct PCM, drains usage without committing a stopped draft and cleans up errors', async t => {
  const replace = (key, value) => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => saved ? Object.defineProperty(globalThis, key, saved) : delete globalThis[key]);
  };
  let socket, port, stopped = false;
  const model = 'shihab/shihab-asr-v1', url = 'wss://api.shihab.co.uk/v1/listen/stream';
  const gateway = { liveTranscriptionCredential: async () => readLiveTranscriptionCredential(model, {
    url, token: 'sht_fixture', expiresAt: Math.floor(Date.now() / 1000) + 60,
  }) };
  const node = () => ({ connect: next => next, disconnect() {} });
  replace('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { stopped = true; } }] }) } });
  replace('AudioContext', class {
    constructor({ sampleRate }) { this.sampleRate = sampleRate; assert.equal(sampleRate, 16000); }
    audioWorklet = { async addModule() {} }; createGain = () => ({ ...node(), gain: {} });
    createMediaStreamSource = node; async resume() {} async close() {}
  });
  replace('AudioWorkletNode', class {
    constructor() { this.port = port = { close() {}, postMessage() { this.onmessage({ data: 'flushed' }); } }; }
    connect = node().connect; disconnect() {}
  });
  replace('WebSocket', class extends EventTarget {
    static OPEN = 1; readyState = 1; bufferedAmount = 0; sent = [];
    constructor(target, protocols) { super(); socket = this; this.target = target; this.protocols = protocols; }
    close() { this.closed = true; }
    push(data) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
    send(data) {
      this.sent.push(data instanceof ArrayBuffer ? data.byteLength : JSON.parse(data).type);
      if (this.sent.at(-1) === 'CloseStream') {
        this.push({ type: 'Results', is_final: true, speech_final: true, transcript: 'discard' });
        this.push({ type: 'Finished', audio_seconds: 1, billed_seconds: 1, cost_usd: '0.0003' });
      }
    }
  });
  const stop = new AbortController(), samples = [], submitted = [];
  await runMicrophone(gateway, model, {}, { signal: AbortSignal.timeout(2000), stop: stop.signal, update: assert.fail,
    ready() { port.onmessage({ data: new ArrayBuffer(640) }); stop.abort(); }, usage: row => samples.push(row),
  }, { preview() {}, turn: text => submitted.push(text) });
  assert.deepEqual(socket.protocols, ['token', 'sht_fixture']);
  assert.ok(socket.target.startsWith(url + '?') && !socket.target.includes('sht_'));
  assert.equal(new URL(socket.target).searchParams.get('vad_events'), 'true');
  assert.deepEqual(socket.sent, [640, 'Finalize', 'CloseStream']);
  assert.deepEqual(submitted, []);
  assert.equal(samples[0].providerMetadata.gateway.cost, 0.0003);
  assert.ok(stopped && socket.closed);
  stopped = false;
  await assert.rejects(runMicrophone(gateway, model, {}, { signal: AbortSignal.timeout(2000), stop: new AbortController().signal,
    update: assert.fail, ready() { socket.push({ type: 'Error', code: 'insufficient_credits' }); },
  }), /disconnected or failed/);
  assert.ok(stopped && socket.closed);
});

test('Shihab separates partials, final fragments, native boundaries and terminal usage', () => {
  const turns = [], previews = [], samples = [], snapshots = [];
  let started = 0;
  const chat = shihabTranscript(assert.fail, chatTranscriptionTurns('shihab', {
    turn: text => turns.push(text), preview: text => previews.push(text), speechStarted: () => started++,
  }), usage => samples.push(usage));
  const file = shihabTranscript((result, partial) => snapshots.push({ result, partial }));
  const send = event => { chat(event); file(event); };
  send({ type: 'Metadata', request_id: 'req_1' });
  send({ type: 'SpeechStarted' });
  const first = { type: 'Results', start: 0, duration: 1, transcript: 'one', is_final: true };
  send({ ...first, is_final: false, transcript: 'draft' });
  assert.equal(snapshots.at(-1).partial, 'draft');
  send(first); send(first);
  assert.equal(started, 1);
  assert.deepEqual(turns, []);
  const second = { ...first, start: 1, transcript: 'two', speech_final: true };
  send(second); send(second); send({ type: 'UtteranceEnd', last_word_end: 2 });
  send({ ...first, start: 3 }); send({ type: 'UtteranceEnd', last_word_end: 3.9 });
  assert.deepEqual(turns, ['one two', 'one']);
  const terminal = { type: 'Finished', request_id: 'req_1', audio_seconds: 4.1, billed_seconds: 5, cost_usd: '0.0015' };
  send(terminal); send(terminal);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].providerMetadata.gateway.cost, 0.0015);
  const { result } = snapshots.at(-1);
  assert.equal(result.text, 'one two one');
  assert.equal(result.durationInSeconds, 4.1);
  assert.equal(result.realtimeUsage.billedAudioMs, 5000);
  assert.deepEqual(result.providerMetadata.shihab.usage, terminal);
});
const assemblyAI = 'assemblyai/assemblyai-stt-3-7-realtime';
const deepgramUrl = 'wss://api.deepgram.com/v1/listen?model=nova-3';
const assemblyAIUrl = 'wss://streaming.assemblyai.com/v3/ws?sample_rate=16000&speech_model=assemblyai-stt-3-7-realtime';

test('Speechall uses a fresh Gateway lease for dictation, never a voice-chat transcriber', async () => {
  const model = 'speechall/assemblyai.universal-3-5-pro';
  const url = 'wss://api.speechall.com/v1/transcribe?model=assemblyai.universal-3-5-pro&language=nl&output_format=json';
  const expiresAt = Math.floor(Date.now() / 1000) + 60;
  let issued = 0;
  const gateway = createGateway(new URL('https://gateway.test/'), scope => {
    assert.deepEqual(scope, { kind: 'realtime', provider: 'speechall' });
    return { authorization: 'Bearer app-session' };
  }, async (target, init) => {
    assert.equal(target, `https://gateway.test/api/realtime/token/${model}`);
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers.get('x-speechall-key'), null);
    assert.deepEqual(JSON.parse(init.body), { sessionConfig: { providerOptions: { speechall: { language: 'nl' } } } });
    return Response.json({ url, token: `ephemeral-${++issued}`, expiresAt });
  });
  for (const secret of ['ephemeral-1', 'ephemeral-2']) {
    assert.deepEqual(await gateway.liveTranscriptionCredential(model, { language: 'nl' }, AbortSignal.timeout(1000)), { provider: 'speechall', url, secret });
  }
  for (const unsafe of [`${url}&api_key=leaked`, url.replace('api.speechall.com', 'other.test'), url.replace('language=nl', 'language=en')])
    assert.throws(() => readLiveTranscriptionCredential(model, { url: unsafe, token: 'ephemeral', expiresAt }, 'nl'), /valid microphone session credential/);
  const catalog = [{ id: model, type: 'transcription', tags: ['realtime'] }];
  const capture = { socket: true, peer: true };
  assert.equal(usesTranscriptionWebSocket(model), true);
  assert.equal(chatVoiceTranscription(catalog, capture, { transcription: { id: model } }), undefined);
});

test('Morph uses the same native broker in BYOK and Entra and only accepts a fresh ephemeral secret', async () => {
  const secret = 'ek_0123456789abcdef0123456789abcdef';
  const expires_at = Math.floor(Date.now() / 1000) + 60;
  const turn_detection = { type: 'server_vad', threshold: 0.6, prefix_padding_ms: 450, silence_duration_ms: 800 };
  const modes = [
    [new URL('https://gateway.test/hosted/'), 'x-morph-key', 'fixture'],
    [new URL('http://127.0.0.1:8080/'), 'x-morph-key', 'fixture'],
    [new URL('https://entra.test/gateway/'), 'authorization', 'Bearer entra-fixture'],
  ];
  for (const nativeModel of ['morph-transcribe', 'morph-transcribe-live']) {
    const model = `morph/${nativeModel}`;
    const transcription = nativeModel.endsWith('-live') ? { languages: ['nl-NL'], chunk_ms: 1120 } : { language: null, prompt: 'Names', keyterms: ['Morph'], style: 'clean' };
    assert.equal(isLiveTranscriptionModel(model), true);
    assert.equal(usesTranscriptionWebSocket(model), true);
    for (const [root, header, auth] of modes) {
      const gateway = createGateway(root, scope => {
        assert.deepEqual(scope, { kind: 'realtime', provider: 'morph' });
        return { [header]: auth };
      }, async (url, init) => {
        assert.equal(url, new URL('v1/realtime/client_secrets', root).href);
        assert.equal(init.headers.get(header), auth);
        assert.equal(init.cache, 'no-store');
        assert.deepEqual(JSON.parse(init.body), { expires_after: { anchor: 'created_at', seconds: 60 },
          session: { type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 16000 }, turn_detection,
            transcription: { ...transcription, model } } } } });
        return Response.json({ value: secret, expires_at, url: 'wss://untrusted.invalid/' });
      });
      const native = { audio: { input: { format: { rate: 16000 }, transcription, turn_detection } } };
      assert.deepEqual(await gateway.liveTranscriptionCredential(model, { native }, AbortSignal.timeout(2000)), {
        provider: 'morph', secret, url: `wss://api.morphllm.com/v1/realtime?intent=transcription&model=${nativeModel}`,
      });
    }
    assert.throws(() => readLiveTranscriptionCredential(model, { value: secret, expires_at: 1 }), /credential expired/);
    assert.throws(() => readLiveTranscriptionCredential(model, { value: 'sk-fixture', expires_at }), /valid microphone session credential/);
    assert.throws(() => readLiveTranscriptionCredential(model, { value: secret }), /valid microphone session credential/);
  }
  assert.equal(isLiveTranscriptionModel('morph/morph-transcribe/translate'), false);
});

test('live model gating preserves Deepgram uploads without exposing AssemblyAI as a file model', () => {
  for (const model of [deepgram, 'deepgram/nova-2', assemblyAI, 'assemblyai/assemblyai-stt-3-7-realtime-agent', 'assemblyai/universal-3-6-pro']) {
    assert.equal(isLiveTranscriptionModel(model), true);
    assert.equal(usesTranscriptionWebSocket(model), true);
  }
  assert.equal(isLiveTranscriptionModel('deepgram/flux-general-en'), false);
  assert.equal(isLiveTranscriptionModel('assemblyai/universal-streaming-english'), false);
  assert.equal(supportsFileTranscription('/api/transcriptions/stream', { type: 'transcription', tags: ['realtime'] }), true);
  assert.equal(supportsFileTranscription('/api/transcriptions', { type: 'transcription', tags: ['realtime'] }), true);
});

test('binary transcription credentials bind tokens to the expected provider socket and model', () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 30;
  const dg = readLiveTranscriptionCredential(deepgram, { url: deepgramUrl, token: 'ey.test.token', expiresAt }, 'en-GB');
  assert.equal(dg.secret, 'ey.test.token');
  assert.deepEqual(Object.fromEntries(new URL(dg.url).searchParams), {
    model: 'nova-3', encoding: 'linear16', sample_rate: '16000', channels: '1', interim_results: 'true', punctuate: 'true', language: 'en-GB',
  });
  const aai = readLiveTranscriptionCredential(assemblyAI, { url: assemblyAIUrl, token: 'temporary+token=', expiresAt }, 'nl');
  assert.equal(new URL(aai.url).searchParams.get('token'), 'temporary+token=');
  assert.equal(new URL(aai.url).searchParams.get('language_codes'), null);
  assert.equal(new URL(aai.url).searchParams.get('format_turns'), null);
  const universal = readLiveTranscriptionCredential('assemblyai/universal-3-6-pro', {
    url: 'wss://streaming.assemblyai.com/v3/ws?sample_rate=16000&speech_model=universal-3-6-pro', token: 'temporary', expiresAt,
  }, 'nl');
  assert.equal(new URL(universal.url).searchParams.get('language_codes'), '["nl"]');
  assert.equal(new URL(aai.url).searchParams.get('encoding'), 'pcm_s16le');
  for (const [model, url] of [[deepgram, deepgramUrl], [assemblyAI, assemblyAIUrl]]) {
    assert.throws(() => readLiveTranscriptionCredential(model, { url, token: 'temporary', expiresAt: 1 }), /credential expired/);
    assert.throws(() => readLiveTranscriptionCredential(model, { url, token: '', expiresAt }), /valid microphone session credential/);
    assert.throws(() => readLiveTranscriptionCredential(model, { url, token: 'temporary' }), /valid microphone session credential/);
    for (const wrong of [url.replace('wss:', 'ws:'), url.replace('://', '://elsewhere.example/'), url + '&token=unexpected', url + '-wrong']) {
      assert.throws(() => readLiveTranscriptionCredential(model, { url: wrong, token: 'temporary', expiresAt }), /valid microphone session credential/);
    }
  }
});

test('Gladia credential is the short-lived provider-issued URL, never the session id', () => {
  const model = 'gladia/solaria-3';
  const url = 'wss://eu.api.gladia.io/v2/live?token=short-lived';
  const expiresAt = Math.floor(Date.now() / 1000) + 60;
  assert.equal(usesTranscriptionWebSocket(model), true);
  assert.equal(usesTranscriptionWebSocket('gladia/solaria-1'), false);
  assert.throws(() => readLiveTranscriptionCredential('gladia/solaria-1', { url, token: 'session-id', expiresAt }));
  assert.deepEqual(readLiveTranscriptionCredential(model, { url, token: 'session-id', expiresAt }), { provider: 'gladia', url });
  const us = 'wss://us.api.gladia.io/v2/live?token=short%2blived&hint=raw';
  assert.deepEqual(readLiveTranscriptionCredential(model, { url: us, token: 'session-id', expiresAt }), { provider: 'gladia', url: us });
  for (const unsafe of ['wss://api.gladia.io/v2/live?token=legacy', 'wss://eu.api.gladia.io.example/v2/live?token=t',
    url + '&%74oken=second', url.replace('token=', 'id='), url.replace('short-lived', '%20')])
    assert.throws(() => readLiveTranscriptionCredential(model, { url: unsafe, token: 'session-id', expiresAt }));
  assert.throws(() => readLiveTranscriptionCredential(model, { url, expiresAt: 1 }), /credential expired/);
});

test('Gladia Connect chat requests native turn finals and submits only confirmed text once', async () => {
  const model = 'gladia/solaria-3';
  const item = { id: model, type: 'transcription', tags: ['realtime'] };
  const capture = { socket: true, peer: false }, selected = { transcription: { id: model } };
  assert.equal(chatVoiceTranscription([item], capture, selected)?.id, model);
  assert.equal(chatVoiceTranscription([{ ...item, tags: [] }], capture, selected), undefined);
  const target = 'wss://eu.api.gladia.io/v2/live?token=short-lived';
  const gateway = createGateway(new URL('https://gateway.example/'), request => {
    assert.deepEqual(request, { kind: 'realtime', provider: 'gladia' });
    return { 'x-gladia-key': 'fixture' };
  }, async (url, init) => {
    assert.equal(url, `https://gateway.example/api/realtime/token/${model}`);
    assert.equal(init.cache, 'no-store');
    const config = JSON.parse(init.body).sessionConfig.providerOptions.gladia;
    assert.equal(config.end_of_turn, true);
    assert.equal(config.finals, 'end_of_turn');
    assert.equal(config.messages_config.receive_partial_transcripts, true);
    return Response.json({ url: target, expiresAt: Math.floor(Date.now() / 1000) + 60 });
  });
  assert.deepEqual(await gateway.liveTranscriptionCredential(model, { chatTurns: true }, new AbortController().signal), { provider: 'gladia', url: target });
  const turns = [], previews = [];
  const receive = chatTranscriptionTurns('gladia', { turn: text => turns.push(text), preview: text => previews.push(text) });
  receive({ type: 'transcript', data: { id: 'a', is_final: false, utterance: { text: 'Partial' } } });
  receive({ type: 'eager_end_of_turn', data: { text: 'Not final' } });
  receive({ type: 'end_of_turn', data: {} });
  assert.equal(previews.at(-1), 'Partial');
  assert.deepEqual(turns, []);
  for (const start of [0, 0.1]) receive({ type: 'transcript', data: { id: 'a', is_final: true, utterance: { start, text: 'Confirmed' } } });
  assert.deepEqual(turns, ['Confirmed']);
});

test('Deepgram persists only is_final results and reconciles timing and terminal metadata', () => {
  let last;
  const receive = deepgramTranscript((transcript, partial) => { last = { transcript, partial }; });
  const result = (transcript, extra = {}, alternative = {}) => receive({ type: 'Results', start: 0, duration: 1,
    channel: { alternatives: [{ transcript, ...alternative }] }, ...extra });
  result('Draft', { speech_final: true });
  assert.equal(last.partial, 'Draft');
  assert.equal(last.transcript.text, '');
  result('Repeat.', { is_final: true }, { words: [{ start: 0.2, end: 0.8 }] });
  result('Repeat.', { is_final: true }, { words: [{ start: 0.2, end: 0.8 }] });
  result('Repeat.', { is_final: true, start: 1 });
  result('Unsaved draft', { start: 2 });
  receive({ type: 'Metadata', duration: 3 });
  assert.deepEqual(last, { partial: '', transcript: { text: 'Repeat. Repeat.', durationInSeconds: 3, language: undefined, segments: [
    { text: 'Repeat.', startSecond: 0.2, endSecond: 0.8 }, { text: 'Repeat.', startSecond: 1, endSecond: 2 },
  ] } });
});

test('AssemblyAI replaces interim and finalized turn revisions instead of appending duplicates', () => {
  let last;
  const receive = assemblyAITranscript((transcript, partial) => { last = { transcript, partial }; });
  const turn = (turn_order, transcript, extra) => receive({ type: 'Turn', turn_order, transcript, ...extra });
  turn(0, 'one');
  turn(0, 'one two');
  assert.equal(last.partial, 'one two');
  turn(0, 'one two', { end_of_turn: true, words: [{ start: 100, end: 900 }], language_code: 'en' });
  turn(1, 'Three.', { end_of_turn: true });
  turn(0, 'One, two.', { end_of_turn: true, turn_is_formatted: true });
  turn(0, 'one two', { end_of_turn: true });
  turn(2, 'Discarded draft');
  receive({ type: 'Termination', audio_duration_seconds: 3 });
  assert.deepEqual(last, { partial: '', transcript: { text: 'One, two. Three.', durationInSeconds: 3, language: 'en',
    segments: [{ text: 'One, two.', startSecond: 0.1, endSecond: 0.9 }] } });
});
