import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveProviderForm, soynadeSpeakers } from '../packages/chat/src/providerForms.ts';
import { readSpeech, speechRequestBody, wavHeader } from '../packages/gateway/src/speech.ts';
import { transcriptionBody } from '../packages/gateway/src/transcriptions.ts';
import { defaultSpeechPreferences, normalizeSpeechPreferences, speechOptionsForModel } from '../packages/chat/src/speechPreferences.ts';

test('Soynade voice groups, exact seeds and VOXO turn order survive the speech preferences and HTTP routes', () => {
  const route = '/api/speech/stream';
  const model = 'soynade/oolel-voices-v3';
  const { schema } = resolveProviderForm({ model, route, provider: 'soynade', type: 'speech' });
  for (const [language, voice] of [['fr', 'nadia'], ['en', 'clara'], ['bm', 'bintou'], ['wo', 'female-1']])
    assert.ok(soynadeSpeakers(schema, language).includes(voice));
  assert.ok(!soynadeSpeakers(schema, 'fr').includes('clara'));
  assert.equal(resolveProviderForm({ model, route: 'websocket', provider: 'soynade', type: 'speech' }), undefined);
  const soynade = { language: 'fr', reference_voice: 'nadia', seed: '9223372036854775807', cfg_weight: 0 };
  const voxo = { turns: [{ text: 'A', voice_id: 'a', controls: { emotion: 'awe' } }, { text: 'B', voice_id: 'b' }] };
  const settings = normalizeSpeechPreferences({ ...defaultSpeechPreferences, providers: { soynade, voxo } });
  const body = speechRequestBody(route, { model, text: 'Bonjour', ...speechOptionsForModel(route, model, settings) }, 'soynade');
  assert.deepEqual(body.providerOptions, { soynade });
  const native = '/v1/audio/speech', dialogue = 'voxo/higgs-tts-3-4b';
  const wire = speechRequestBody(native, { model: dialogue, text: '', ...speechOptionsForModel(native, dialogue, settings) }, 'voxo');
  assert.deepEqual(wire.turns, voxo.turns);
  assert.equal(wire.seed, undefined);
});

test('Soynade transcription uses JSON and speech playback finalizes an unknown-length WAV after the stream', async () => {
  const { body } = await transcriptionBody('/v1/audio/transcriptions', 'soynade/oolel-speech-v1', new File(['abc'], 'audio.wav', { type: 'audio/wav' }), {});
  assert.equal(body.get('response_format'), 'json');
  const bytes = Buffer.concat([Buffer.from(wavHeader(4, 24000)), Buffer.alloc(4)]);
  bytes.fill(255, 4, 8); bytes.fill(255, 40, 44);
  const frames = [bytes.subarray(0, 7), bytes.subarray(7)].map(chunk => ({ type: 'audio', audio: chunk.toString('base64'), audioFormat: { type: 'wav' } }));
  const response = new Response([...frames, { type: 'finish' }].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  const result = await readSpeech('/api/speech/stream', response, { model: 'soynade/oolel-voices-v3', text: 'A' });
  const view = new DataView(await result.audio.arrayBuffer());
  assert.equal(view.getUint32(4, true), 40);
  assert.equal(view.getUint32(40, true), 4);
});
