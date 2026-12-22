import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createGateway, isVoiceCatalogModel, realtimeProtocolForModel, supportsRealtimeSpeech } from '../packages/gateway/src/index.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { readSpeech } from '../packages/gateway/src/speech.ts';
import { readTranscript, transcriptionBody } from '../packages/gateway/src/transcriptions.ts';

test('only discovered Whissle audio agents enter the voice route and use the Gateway credential endpoint', async () => {
  const model = { id: `whissle/agents/${randomUUID()}`, type: 'audio', tags: ['agent', 'realtime'] };
  const voice = { id: 'whissle/tts/fixture', type: 'speech', tags: ['voice'] };
  const transcription = { id: 'whissle/stt', type: 'transcription', tags: [] };
  assert.ok(isVoiceCatalogModel(model));
  assert.equal(realtimeProtocolForModel(model), 'whissle');
  assert.ok(!supportsRealtimeSpeech(voice));
  assert.equal(realtimeProtocolForModel(transcription), undefined);

  const payload = { value: 'ephemeral.fixture', expires_at: Math.floor(Date.now() / 1000) + 60,
    url: 'https://aws-gateway-backend.whissle.ai/bot' };
  const gateway = createGateway(new URL('https://gateway.example.test/'), async () => ({}), async (input, options) => {
    assert.equal(String(input), 'https://gateway.example.test/v1/realtime/client_secrets');
    assert.equal(options.cache, 'no-store');
    assert.equal(JSON.parse(options.body).session.model, model.id);
    return Response.json(payload);
  });
  assert.deepEqual(await gateway.providerVoiceCredential(model.id, {}, new AbortController().signal),
    { provider: 'whissle', token: payload.value, url: payload.url });
  for (const invalid of [{ value: 'wsk_long_lived' }, { value: 'wpk_long_lived' }, { url: payload.url + '?region=1' }, { expires_at: 1 }])
    assert.throws(() => readProviderVoiceCredential('whissle', { ...payload, ...invalid }, model.id), /invalid or expired/);
});

test('Whissle HTTP media uses the shared playback, upload and transcript contracts', async () => {
  const bytes = new Uint8Array([0x49, 0x44, 0x33]);
  const speech = await readSpeech('/v1/audio/speech', new Response(bytes, { headers: { 'content-type': 'audio/mpeg' } }),
    { model: 'whissle/tts/fixture', text: 'Hi' });
  assert.equal(speech.audio.type, 'audio/mpeg');
  assert.deepEqual(new Uint8Array(await speech.audio.arrayBuffer()), bytes);

  const model = 'whissle/stt';
  const request = await transcriptionBody('/v1/audio/transcriptions', model, new File([bytes], 'call.mp3', { type: 'audio/mpeg' }),
    { providerOptions: { whissle: { diarize: true } } });
  assert.equal(request.body.get('model'), model);
  assert.equal(request.body.get('diarize'), 'true');
  const raw = { text: 'Hi', duration_seconds: 2, diarized: true, segments: [{ text: 'Hi', start: 0, end: 2, speaker: 0 }],
    warnings: ['fixture'], metadata: { emotion: 'EMOTION_NEUTRAL' } };
  const native = readTranscript(raw, true, model);
  assert.equal(native.segments[0].speaker, '0');
  assert.equal(native.durationInSeconds, 2);
  assert.deepEqual(native.transcriptionResponse.response.body, raw);
  const batch = readTranscript({ text: raw.text, providerMetadata: { whissle: { ...raw, diarized: false } } }, false, model);
  assert.equal(batch.segments[0].speaker, undefined);
  assert.deepEqual(batch.providerMetadata.whissle.metadata, raw.metadata);
});
