import assert from 'node:assert/strict';
import test from 'node:test';
import { readSpeech, restoreSpeechAudio } from '../packages/gateway/src/speech.ts';
import { transcriptionBody } from '../packages/gateway/src/transcriptions.ts';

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
