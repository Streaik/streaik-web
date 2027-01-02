import assert from 'node:assert/strict';
import test from 'node:test';
import { completeSpeechResult, readSpeech, restoreSpeechAudio, speechRequestBody } from '../packages/gateway/src/speech.ts';
import { transcriptionBody } from '../packages/gateway/src/transcriptions.ts';
import { defaultSpeechPreferences, normalizeSpeechPreferences, resolveSpeechRoute, speechOptionsForModel } from '../packages/chat/src/speechPreferences.ts';

test('Sawtak preserves the effective PCM rate and finalizes streamed WAV only after finish', async () => {
  const model = 'sawtakarabi/arabic-tts-1/amal';
  const request = { model, text: 'مرحبا' };
  const response = frames => new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
  const pcm = { type: 'audio', audio: 'AQIDBA==', audioFormat: { type: 'pcm', rate: 44100 } };
  const result = await readSpeech('/api/speech/stream', response([pcm, { type: 'finish' }]), request);
  assert.equal(new DataView(await result.audio.arrayBuffer()).getUint32(24, true), 44100);
  assert.equal(result.gatewayCost, undefined);
  const bytes = new Uint8Array(await result.audio.arrayBuffer());
  bytes.fill(255, 4, 8); bytes.fill(255, 40, 44);
  const split = [bytes.slice(0, 3), bytes.slice(3)].map(chunk => ({ type: 'audio', audio: Buffer.from(chunk).toString('base64'),
    audioFormat: { type: 'wav', rate: 44100 } }));
  await assert.rejects(readSpeech('/api/speech/stream', response(split), request));
  const wav = await readSpeech('/api/speech/stream', response([...split, { type: 'finish' }]), request);
  assert.deepEqual(await wav.audio.arrayBuffer(), await result.audio.arrayBuffer());
});

test('Raya emits playable PCM before completion and preserves a 22.05 kHz download', async () => {
  const model = 'raya/bakbak-tts/m1/mr/voice_001';
  const route = resolveSpeechRoute('/api/speech/stream', { id: model, provider: 'raya' });
  assert.equal(route, '/api/speech/stream');
  const request = { ...speechOptionsForModel(route, model, defaultSpeechPreferences), model, text: 'नमस्कार' };
  assert.equal(request.outputFormat, undefined);
  const bytes = new TextEncoder();
  let controller;
  const stream = new ReadableStream({ start(value) { controller = value; } });
  const send = frame => controller.enqueue(bytes.encode(`data: ${JSON.stringify(frame)}\n\n`));
  send({ type: 'audio', audio: 'AQIDBA==', audioFormat: { type: 'pcm', rate: 22050 } });
  const chunks = [];
  const result = await readSpeech(route, new Response(stream, { headers: { 'content-type': 'text/event-stream' } }),
    request, AbortSignal.timeout(2000), (part, mime, rate) => {
      chunks.push([Array.from(part), mime, rate]);
      send({ type: 'finish' });
      controller.close();
    });
  assert.deepEqual(chunks, [[[1, 2, 3, 4], 'audio/pcm', 22050]]);
  assert.equal(result.audio.type, 'audio/wav');
  assert.equal(new DataView(await result.audio.arrayBuffer()).getUint32(24, true), 22050);
});

test('Generic binary and saved speech metadata agree for mono 22.05 kHz audio', async () => {
  const model = 'fixture/voice';
  const data = { audio: { base64: 'AQIDBA==', mediaType: 'audio/pcm', format: 'pcm' },
    providerMetadata: { fixture: { audioFormat: 'pcm', sampleRate: 22050 } } };
  const batch = await readSpeech('/api/speech', Response.json(data), { model, text: 'test' });
  const binary = await readSpeech('/v1/audio/speech', new Response(new Uint8Array([1, 2, 3, 4]), {
    headers: { 'Content-Type': 'audio/pcm;rate=22050' }
  }), { model, text: 'test' });
  const wav = await binary.audio.arrayBuffer();
  assert.equal(binary.audio.type, 'audio/wav');
  assert.equal(new DataView(wav).getUint32(24, true), 22050);
  assert.deepEqual(await batch.audio.arrayBuffer(), wav);
  assert.deepEqual(await restoreSpeechAudio(data, model).arrayBuffer(), wav);
});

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

test('OpenSpeech uses the generic Gateway payload and plays the returned native format', async () => {
  const model = 'openspeech/kokoro-82m/bf_emma';
  const request = { model, text: 'Hello', outputFormat: 'mp3', providerOptions: { openspeech: { catalogVersion: '2026-09-20.1' } } };
  const body = speechRequestBody('/api/speech', request, 'openspeech');
  assert.equal(body.model, model);
  assert.equal(body.voice, undefined);
  assert.deepEqual(body.providerOptions, request.providerOptions);
  const fixture = { audio: { base64: 'AQIDBA==', format: 'wav', mediaType: 'audio/wav' } };
  const clip = await readSpeech('/api/speech', Response.json(fixture), request);
  assert.equal(clip.format, 'wav');
  assert.equal(clip.audio.type, 'audio/wav');
  assert.deepEqual(clip.speechResponse, fixture);
});

test('Voicely native PCM generates playback WAV while retaining original samples for replay', async () => {
  const model = 'voicely/voicely-tts-narration-v1/vly_f02';
  const request = { model, text: 'Hello', providerOptions: { voicely: { language_code: 'vly-lang:swedish', output_format: 'pcm_16000', webhook: false } } };
  assert.deepEqual(speechRequestBody('/api/speech/stream', request, 'voicely').providerOptions, request.providerOptions);
  const native = speechRequestBody('/v1/audio/speech', request, 'voicely');
  assert.equal(native.output_format, 'pcm_16000');
  assert.equal(native.language_code, 'vly-lang:swedish');
  assert.equal(native.webhook, false);

  const chunks = [];
  const result = await readSpeech('/v1/audio/speech', new Response(new Uint8Array([1, 2, 3, 4]), {
    headers: { 'content-type': 'audio/pcm; rate=16000' },
  }), request, undefined, (bytes, type, rate) => chunks.push([Array.from(bytes), type, rate]));
  const archived = await completeSpeechResult(result);
  assert.deepEqual(chunks, [[[1, 2, 3, 4], 'audio/pcm', 16000]]);
  assert.deepEqual(archived.audio, { base64: 'AQIDBA==', mediaType: 'audio/pcm', format: 'pcm' });
  for (const clip of [result.audio, restoreSpeechAudio(archived, model)]) {
    const bytes = await clip.arrayBuffer();
    assert.equal(clip.type, 'audio/wav');
    assert.equal(new DataView(bytes).getUint32(24, true), 16000);
    assert.deepEqual([...new Uint8Array(bytes, 44)], [1, 2, 3, 4]);
  }
});

test('Voicely streams μ-law and rejects partial audio without a finish event', async () => {
  const request = { model: 'voicely/voicely-flash-v1/vly_f02', text: 'Hello' };
  const audio = 'data: {"type":"audio","audio":"AQID","audioFormat":{"type":"mulaw","rate":8000}}\n\n';
  const finish = 'data: {"type":"finish","providerMetadata":{"voicely":{"audioFormat":"mulaw","sampleRate":8000}}}\n\n';
  const stream = (body) => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  const result = await readSpeech('/api/speech/stream', stream(audio + finish), request);
  const wave = new DataView(await result.audio.arrayBuffer());
  assert.equal(wave.getUint16(20, true), 7);
  assert.equal(wave.getUint32(24, true), 8000);
  assert.equal(wave.getUint32(54, true), 3);
  assert.equal(result.speechResponse.audio.base64, 'AQID');
  await assert.rejects(readSpeech('/api/speech/stream', stream(audio), request), /ended before it completed/);
});
