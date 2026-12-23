import assert from 'node:assert/strict';
import test from 'node:test';
import { readSpeech, restoreSpeechAudio, speechRequestBody } from '../packages/gateway/src/speech.ts';
import { transcriptionBody } from '../packages/gateway/src/transcriptions.ts';
import { normalizeSpeechPreferences, speechOptionsForModel } from '../packages/chat/src/speechPreferences.ts';

test('Maya native PCM playback uses the response sample rate and keeps the samples intact', async () => {
  const chunks = [];
  const result = await readSpeech('/v1/audio/speech', new Response(new Uint8Array([1, 2, 3, 4]), {
    headers: { 'content-type': 'audio/L16; rate=16000; channels=1' },
  }), { model: 'mayaresearch/maya-calyx/Aarav', text: 'Hi' }, undefined, (bytes, _, rate) => chunks.push([Array.from(bytes), rate]));
  const bytes = await result.audio.arrayBuffer();
  assert.equal(result.audio.type, 'audio/wav');
  assert.equal(new DataView(bytes).getUint32(24, true), 16000);
  assert.deepEqual(Array.from(new Uint8Array(bytes, 44)), [1, 2, 3, 4]);
  assert.deepEqual(chunks, [[[1, 2, 3, 4], 16000]]);
});

test('Navana sends hotwords as one JSON form field and restores headerless float audio losslessly', async () => {
  const hotwords = [{ phrase: 'Bodhi', score: 2.5 }];
  const init = await transcriptionBody('/v1/audio/transcriptions', 'navana/hi-banking-v2-8khz', new File([new Uint8Array([1])], 'test.wav'), {
    providerOptions: { navana: { hotwords, aux: true } },
  });
  assert.deepEqual(init.body.getAll('hotwords'), [JSON.stringify(hotwords)]);
  assert.equal(init.body.get('aux'), 'true');
  const clip = restoreSpeechAudio({ audio: { base64: 'AQIDBA==', format: 'float32', mediaType: 'audio/pcm-f32le' },
    providerMetadata: { navana: { sampleRate: 8000, audioFormat: 'float32' } } }, 'navana/tts');
  const bytes = await clip.arrayBuffer(), wave = new DataView(bytes);
  assert.equal(clip.type, 'audio/wav');
  assert.equal(wave.getUint16(20, true), 3);
  assert.equal(wave.getUint32(24, true), 8000);
  assert.deepEqual(Array.from(new Uint8Array(bytes, 58)), [1, 2, 3, 4]);
});

test('Tabbly clone requests preserve native settings through both existing speech file routes', () => {
  const model = 'tabbly/tabbly-tts-1/My clone', provider = 'tabbly';
  const settings = normalizeSpeechPreferences({
    providers: { tabbly: { language: 'hi', normalize: false, seed: 0 } } });
  const batch = '/api/speech', native = '/v1/audio/speech';
  const request = route => ({ ...speechOptionsForModel(route, model, settings), model, text: '[whispers] Hello' });
  const file = speechRequestBody(batch, request(batch), provider);
  assert.equal(file.model, model);
  assert.deepEqual(file.providerOptions, { tabbly: { language: 'hi', normalize: false, seed: 0 } });
  const raw = speechRequestBody(native, request(native), provider);
  assert.equal(raw.model, model);
  assert.equal(raw.input, '[whispers] Hello');
  assert.equal(raw.language, 'hi');
  assert.equal(raw.normalize, false);
  assert.equal(raw.seed, 0);
  assert.equal(raw.stream_format, undefined);
});

test('encoded provider speech plays and replays through the existing audio contract', async () => {
  const model = 'everlit/speech/669';
  const fixture = { audio: { base64: 'AQIDBA==', format: 'mp3', mediaType: 'audio/mpeg' },
    providerMetadata: { everlit: { audioFormat: 'mp3', job: { id: 'spch_fixture', status: 'succeeded' } } } };
  const raw = await readSpeech('/v1/audio/speech', new Response(new Uint8Array([1, 2, 3, 4]), {
    headers: { 'content-type': 'audio/mpeg' },
  }), { model, text: 'Hello', outputFormat: 'mp3' });
  const sdk = await readSpeech('/api/speech', Response.json(fixture), { model, text: 'Hello' });
  assert.deepEqual(sdk.speechResponse, fixture);
  for (const clip of [raw.audio, sdk.audio, restoreSpeechAudio(fixture, model)]) {
    assert.equal(clip.type, 'audio/mpeg');
    assert.deepEqual(Array.from(new Uint8Array(await clip.arrayBuffer())), [1, 2, 3, 4]);
  }
});
