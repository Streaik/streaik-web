import assert from 'node:assert/strict';
import test from 'node:test';
import { streamRealtimeSpeech } from '../packages/gateway/src/realtimeSpeech.ts';
import { readLiveTranscriptionCredential, readTranscript, transcriptionBody } from '../packages/gateway/src/transcriptions.ts';
import { giggyTranscription } from '../packages/chat/src/giggyTranscription.ts';

const id = '11111111-2222-4333-8444-555555555555';
const secret = 'giggy_ephemeral_fixture';
const tts = `wss://api.giggy.ai/v1/text-to-speech/${id}/stream-input`;
const stt = 'wss://api.giggy.ai/v1/audio/transcriptions';
const lease = (url, token = secret) => ({ url, token, expiresAt: Math.floor(Date.now() / 1000) + 60 });

test('Giggy speech connects directly with the ephemeral subprotocol and requires a final event', async () => {
  const saved = globalThis.WebSocket;
  const sent = [];
  let closed = 0, connect = 0, mode = 'finish';
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    constructor(url, protocols) {
      connect++;
      assert.equal(url.href, `${tts}?output_format=pcm_16000`);
      assert.deepEqual(protocols, ['giggy-auth', `giggy-token.${secret}`]);
      queueMicrotask(() => this.onopen());
    }
    send(value) {
      const event = JSON.parse(value);
      sent.push(event);
      if (event.text !== '') return;
      queueMicrotask(() => {
        if (mode === 'close') this.onclose();
        else if (mode === 'cancel') controller.abort();
        else {
          this.onmessage({ data: JSON.stringify({ audio: 'AQI=', segment: 0, generation_uuid: id }) });
          this.onmessage({ data: '{"isFinal":true}' });
        }
      });
    }
    close() { closed++; }
  };
  let controller = new AbortController();
  const input = { model: `giggy/giggyspeech/${id}`, text: 'Speak this fixture, please.', outputSampleRate: 16000, speed: 1.2 };
  const broker = async (_signal, session, options) => {
    assert.equal(session, undefined);
    assert.deepEqual(options, { voice_id: id });
    return lease(tts);
  };
  try {
    const result = await streamRealtimeSpeech(input, broker, controller.signal);
    assert.equal(result.audio.size, 46);
    assert.equal(result.realtimeUsage.outputAudioMs, 0.0625);
    assert.deepEqual(sent, [{ text: input.text, voice_settings: { speed: 1.2 } }, { text: '' }]);
    await assert.rejects(() => streamRealtimeSpeech(input, async () => lease('wss://other.invalid'), controller.signal), /invalid or expired/);
    await assert.rejects(() => streamRealtimeSpeech(input, async () => lease(tts, 'giggy_sk_not_ephemeral'), controller.signal), /invalid or expired/);
    assert.equal(connect, 1);
    mode = 'close';
    await assert.rejects(() => streamRealtimeSpeech(input, broker, controller.signal), /closed before completion/);
    mode = 'cancel';
    controller = new AbortController();
    await assert.rejects(() => streamRealtimeSpeech(input, broker, controller.signal), { name: 'AbortError' });
    assert.deepEqual(sent.at(-1), { type: 'cancel' });
    assert.equal(closed, 3);
  } finally { globalThis.WebSocket = saved; }
});

test('Giggy transcription replaces previews and commits only after input acknowledgement and completion', () => {
  assert.throws(() => readLiveTranscriptionCredential('giggy/giggy-stt', lease(`${stt}?unexpected=true`)));
  const { url, secret: token } = readLiveTranscriptionCredential('giggy/giggy-stt', lease(stt));
  const frames = [], updates = [];
  const send = frame => frames.push(frame);
  const wire = giggyTranscription(url, token, 'nl', { privacy: { content_retention_12h: false } }, (result, partial) => updates.push({ result, partial }));
  assert.deepEqual(wire.subprotocols, ['giggy-auth', `giggy-token.${secret}`]);
  wire.open(send);
  assert.equal(frames[0].sampleRateHz, 16000);
  assert.equal(frames[0].privacy.content_retention_12h, false);
  assert.throws(() => wire.audio(new ArrayBuffer(640), send));
  const server = (type, options = {}, stopping = false) => wire.receive({ type, generation_uuid: id, ...options }, send, stopping);
  server('generation_created');
  assert.equal(server('ready', { attempt: 2, sampleRateHz: 16000 }), 'ready');
  wire.audio(new ArrayBuffer(640), send);
  const transcript = (sequence, text, is_final = false) => ({ sequence, attempt: 2, replace: true, is_final, alternatives: [{ transcript: text }] });
  server('transcription', transcript(1, 'draft'));
  server('transcription', transcript(2, 'revision'));
  wire.end(send);
  assert.deepEqual(frames.at(-1), { type: 'stop' });
  assert.throws(() => server('input_complete', { sequence: 0 }, true));
  server('input_complete', { sequence: 1 }, true);
  server('transcription', transcript(3, '', true), true);
  assert.deepEqual(updates.map(update => update.partial), ['draft', 'revision']);
  assert.equal(server('generation_updated', { status: 'completed', generation: { credits_deducted: 1 } }, true), 'done');
  assert.equal(updates.at(-1).result.text, '');
  assert.equal(updates.at(-1).result.durationInSeconds, 0.02);
});

test('Modulate batch client preserves nested config, explicit false and native utterance details', async () => {
  const model = 'modulate/velma-2-stt-batch';
  const config = { custom_terms: ['Velma', { term: 'Modulate', pronunciations: ['MOD-you-late'] }] };
  const request = await transcriptionBody('/v1/audio/transcriptions', model, new File([new Uint8Array([0])], 'record.wav'),
    { providerOptions: { modulate: { speaker_diarization: false, config } } });
  assert.equal(request.body.get('speaker_diarization'), 'false');
  assert.deepEqual(JSON.parse(request.body.get('config')), config);
  const transcript = readTranscript({ text: 'test', duration: 1.5, providerMetadata: { modulate: {
    utterances: [{ start_ms: 100, duration_ms: 900, speaker: 1, text: 'test', accent: null }],
  } } }, true, model);
  assert.deepEqual(transcript.segments, [{ text: 'test', startSecond: 0.1, endSecond: 1, speaker: '1' }]);
  assert.equal(transcript.providerMetadata.modulate.utterances[0].accent, null);
});
