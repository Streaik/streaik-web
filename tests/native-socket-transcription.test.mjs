import assert from 'node:assert/strict';
import test from 'node:test';
import { canTranscribeLive } from '../packages/chat/src/composerDictation.ts';
import { chatVoiceTranscription } from '../packages/chat/src/chatVoiceModels.ts';
import { nativeTranscriptionProtocol } from '../packages/chat/src/nativeSocketTranscription.ts';
import { readLiveTranscriptionCredential, supportsFileTranscription } from '../packages/gateway/src/transcriptions.ts';

const fixtures = {
  elevenlabs: { model: 'elevenlabs/scribe_v2_realtime_turbo', url: 'wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v2_realtime_turbo', token: 'single-use-token' },
  soniox: { model: 'soniox/stt-rt-v6', url: 'wss://stt-rt.soniox.com/transcribe-websocket', token: 'snx_temp_fixture.key' },
  mistral: { model: 'mistral/voxtral-mini-transcribe-realtime-2602', url: 'wss://api.mistral.ai/v1/audio/transcriptions/realtime?model=voxtral-mini-transcribe-realtime-2602', token: 'rt_temporary' },
};
const expiry = () => Math.floor(Date.now() / 1000) + 60;
const protocol = ({ model, ...lease }, callbacks, language) => nativeTranscriptionProtocol(
  readLiveTranscriptionCredential(model, { ...lease, expiresAt: expiry() }), model, language, callbacks);

test('new live models require the realtime tag, accept only the fixed socket, and do not claim file transcription', () => {
  for (const [provider, { model, ...lease }] of Object.entries(fixtures)) {
    const catalogModel = { id: model, provider, type: 'transcription', tags: ['realtime'] };
    assert.ok(canTranscribeLive(catalogModel, { socket: true, peer: false }));
    assert.ok(!canTranscribeLive({ ...catalogModel, tags: [] }, { socket: true, peer: true }));
    assert.ok(supportsFileTranscription('/api/transcriptions', catalogModel));
    assert.equal(chatVoiceTranscription([catalogModel], { socket: true, peer: false }, { transcription: { id: model } })?.id,
      provider === 'mistral' ? undefined : model);
    assert.deepEqual(readLiveTranscriptionCredential(model, { ...lease, expiresAt: expiry() }), { provider, url: lease.url, secret: lease.token });
    for (const invalid of [{ url: 'wss://elsewhere.test' }, { url: `${lease.url}#wrong` }, { expiresAt: 1 }, { expiresAt: Infinity }, { token: 'token with spaces' }]) {
      assert.throws(() => readLiveTranscriptionCredential(model, { ...lease, expiresAt: expiry(), ...invalid }));
    }
  }
  const { model, url } = fixtures.mistral;
  assert.throws(() => readLiveTranscriptionCredential(model, { url, token: 'long-lived-key', expiresAt: expiry() }));
});

test('ElevenLabs manual dictation sends a padded commit only at stop and keeps interim text out of the result', () => {
  const sent = [], results = [], send = frame => sent.push(frame);
  const scribe = protocol(fixtures.elevenlabs, { update: (result, partial) => results.push([result, partial]) }, 'NL');
  assert.equal(new URL(scribe.url).searchParams.get('language_code'), 'nl');
  assert.equal(scribe.receive({ message_type: 'session_started' }, send, false), 'ready');
  scribe.audio(new ArrayBuffer(640), send);
  scribe.receive({ message_type: 'partial_transcript', text: 'Preview' }, send, false);
  assert.deepEqual(results.at(-1), [{ text: '', segments: [] }, 'Preview']);
  scribe.end(send);
  assert.deepEqual(sent.map(event => [event.commit, Buffer.from(event.audio_base_64, 'base64').length]), [[false, 640], [true, 10560]]);
  assert.equal(scribe.receive({ message_type: 'committed_transcript', text: 'Final.' }, send, true), 'done');
  assert.deepEqual(results.at(-1), [{ text: 'Final.', segments: [] }, '']);
});

test('ElevenLabs VAD and Soniox endpoint detection send only provider-confirmed turns to chat', () => {
  const sent = [], turns = [], previews = [], send = frame => sent.push(frame);
  const callbacks = { update: () => assert.fail('Unexpected full transcript'), turns: { turn: text => turns.push(text), preview: text => previews.push(text) } };
  const scribe = protocol(fixtures.elevenlabs, callbacks);
  assert.equal(new URL(scribe.url).searchParams.get('commit_strategy'), 'vad');
  scribe.receive({ message_type: 'partial_transcript', text: 'Unconfirmed' }, send, false);
  for (const message_type of ['warning', 'eager_end_of_turn', 'turn_resumed', 'committed_transcript_entities'])
    scribe.receive({ message_type, text: 'Advisory text' }, send, false);
  assert.deepEqual(turns, []);
  for (let i = 0; i < 2; i++) scribe.receive({ message_type: 'committed_transcript', text: 'Confirmed', segment_index: 0 }, send, false);
  const soniox = protocol(fixtures.soniox, callbacks);
  const token = (text, is_final = true) => ({ text, is_final });
  soniox.receive({ tokens: [token('First'), token(' draft', false)] }, send, false);
  assert.deepEqual(turns, ['Confirmed']);
  assert.equal(previews.at(-1), 'First draft');
  soniox.receive({ tokens: [token(' turn'), token('<end>'), token('Next', false)] }, send, false);
  assert.deepEqual(turns, ['Confirmed', 'First turn']);
  assert.equal(previews.at(-1), 'Next');
});

test('Soniox publishes provider durations as browser-observed data and waits for finished', () => {
  const sent = [], results = [], send = frame => sent.push(frame);
  const soniox = protocol(fixtures.soniox, { update: (result, partial) => results.push([result, partial]) }, 'en');
  soniox.open(send);
  assert.equal(soniox.url, fixtures.soniox.url);
  assert.deepEqual(soniox.subprotocols, ['soniox-api-key', fixtures.soniox.token]);
  assert.deepEqual(sent[0], { model: 'stt-rt-v6', audio_format: 'pcm_s16le', sample_rate: 16000,
    num_channels: 1, enable_endpoint_detection: true, language_hints: ['en'] });
  soniox.receive({ tokens: [{ text: 'Hello', is_final: true }, { text: ' draft', is_final: false }], final_audio_proc_ms: 420 }, send, false);
  assert.equal(results.at(-1)[1], 'draft');
  soniox.end(send);
  assert.equal(sent.at(-1), '');
  assert.equal(soniox.receive({ tokens: [{ text: ' world', is_final: true }, { text: '<fin>', is_final: true }], finished: true, total_audio_proc_ms: 900 }, send, true), 'done');
  assert.deepEqual(results.at(-1), [{ text: 'Hello world', segments: [], realtimeUsage: { source: 'browser', finalAudioMs: 420, totalAudioMs: 900 } }, '']);
});

test('Mistral requires negotiated PCM and a final transcript after end of input', () => {
  const sent = [], results = [], send = frame => sent.push(frame);
  const mistral = protocol(fixtures.mistral, { update: (result, partial) => results.push([result, partial]) });
  assert.deepEqual(mistral.subprotocols, ['realtime', 'rt_temporary']);
  mistral.receive({ type: 'session.created' }, send, false);
  const { session } = sent[0];
  assert.throws(() => mistral.receive({ type: 'session.updated', session: { ...session, audio_format: { ...session.audio_format, sample_rate: 8000 } } }, send, false));
  assert.equal(mistral.receive({ type: 'session.updated', session }, send, false), 'ready');
  mistral.receive({ type: 'transcription.text.delta', text: 'Interim' }, send, false);
  assert.deepEqual(results.at(-1), [{ text: '', segments: [] }, 'Interim']);
  assert.throws(() => mistral.receive({ type: 'transcription.done', text: 'Premature' }, send, false));
  mistral.end(send);
  assert.deepEqual(sent.at(-1), { type: 'input_audio.end' });
  assert.equal(mistral.receive({ type: 'transcription.done', text: 'Final.' }, send, true), 'done');
  assert.deepEqual(results.at(-1), [{ text: 'Final.', segments: [] }, '']);
});
