import assert from 'node:assert/strict';
import test from 'node:test';
import { assemblyAITranscript, deepgramTranscript } from '../packages/chat/src/binaryTranscription.ts';
import { chatTranscriptionTurns } from '../packages/chat/src/chatTranscriptionTurns.ts';
import { chatVoiceTranscription } from '../packages/chat/src/chatVoiceModels.ts';
import { createGateway } from '../packages/gateway/src/index.ts';
import { isLiveTranscriptionModel, readLiveTranscriptionCredential, supportsFileTranscription, usesTranscriptionWebSocket } from '../packages/gateway/src/transcriptions.ts';

const deepgram = 'deepgram/nova-3';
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
