import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { readSpeech, restoreSpeechAudio } from '../packages/gateway/src/speech.ts';
import { readTranscript } from '../packages/gateway/src/transcriptions.ts';
import { createPyAIOmniProtocol } from '../packages/chat/src/pyaiOmniVoice.ts';

const model = 'pyai/omni/stock_fixture';
const url = 'wss://api.pyai.com/v1/omni?format=pcm16&rate=24000';
const token = 'pyai_live_sess_fixture';
const expiry = () => Math.floor(Date.now() / 1000) + 55;

test('PyAI HTTP speech and file transcripts retain native data on standard Gateway routes', async () => {
  const pcm = Uint8Array.from([1, 0, 3, 0]);
  const model = 'pyai/pyai-speak/stock_fixture';
  const result = await readSpeech('/v1/audio/speech', new Response(pcm, { headers: { 'content-type': 'audio/pcm' } }),
    { model, text: 'Hello', providerOptions: { pyai: { sample_rate: 22050 } } });
  assert.equal(result.audio.type, 'audio/wav');
  const bytes = await result.audio.arrayBuffer();
  assert.equal(new DataView(bytes).getUint32(24, true), 22050);
  assert.deepEqual(new Uint8Array(bytes).subarray(44), pcm);
  assert.equal(result.speechResponse.audio.mediaType, 'audio/pcm');
  assert.deepEqual(await restoreSpeechAudio(result.speechResponse, model).arrayBuffer(), bytes);

  const transcript = readTranscript({ text: 'Done.', providerMetadata: { pyai: { words: [{ word: 'Done.' }], duration_seconds: 1.25 } } });
  assert.equal(transcript.durationInSeconds, 1.25);
  assert.deepEqual(transcript.providerMetadata.pyai.words, [{ word: 'Done.' }]);
});

test('Omni broker isolates project auth and accepts only ephemeral credentials for the fixed socket', async () => {
  assert.equal(realtimeProtocolForModel({ id: model, type: 'audio', tags: ['realtime'] }), 'pyai');
  assert.equal(realtimeProtocolForModel({ id: 'pyai/pyai-speak/stock_fixture', type: 'speech', tags: ['voice'] }), undefined);
  assert.equal(realtimeProtocolForModel({ id: 'pyai/pyai-hear', type: 'transcription', tags: [] }), undefined);
  const project = 'pyai-project-key';
  const gateway = createGateway(new URL('https://gateway.example.test/'), access => {
    assert.deepEqual(access, { kind: 'realtime', provider: 'pyai' });
    return { 'x-pyai-key': project };
  }, async (target, init) => {
    assert.equal(target, `https://gateway.example.test/api/realtime/token/${model}`);
    assert.equal(init.cache, 'no-store');
    assert.equal(new Headers(init.headers).get('x-pyai-key'), project);
    assert.equal(JSON.stringify(init.body).includes(project), false);
    return Response.json({ url, token, expiresAt: expiry() });
  });
  const result = await gateway.providerVoiceCredential(model, {}, new AbortController().signal);
  assert.deepEqual(result, { provider: 'pyai', url, protocols: ['pyai.v1', `pyai-key.${token}`] });
  assert.ok(!JSON.stringify(result).includes(project));
  for (const fields of [{ url: url + '&token=' + token }, { url: 'wss://api.pyai.com.invalid/v1/omni' },
    { token: project }, { expiresAt: expiry() * 1000 }, { expiresAt: 1 }]) {
    assert.throws(() => readProviderVoiceCredential('pyai', { url, token, expiresAt: expiry(), ...fields }, model), /invalid or expired/);
  }
});

test('Omni frames gate capture, use negotiated playback and keep only authoritative caller finals', () => {
  const sent = [], output = [], rows = [], captions = [];
  let ready = 0, flush = 0, ended = 0;
  const protocol = createPyAIOmniProtocol(model, 'Persona', {
    send: frame => sent.push(frame), ready: () => ready++, flush: () => flush++, end: () => ended++,
    play: (pcm, rate) => output.push([Array.from(pcm), rate]), publish: row => rows.push(row), preview: value => captions.push(value),
  });
  function receive(tag, bytes) { protocol.receive(Uint8Array.from([tag, ...bytes]).buffer); }
  function control(event, fields = {}) { receive(3, new TextEncoder().encode(JSON.stringify({ event, ...fields }))); }
  const body = frame => JSON.parse(new TextDecoder().decode(frame.subarray(1)));
  const pcm = Uint8Array.from([1, 0, 3, 0]).buffer;
  control('hello', { audio_in: 'pcm16@24000', audio_out: 'pcm16@24000' });
  control('session_started');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 3);
  assert.deepEqual(body(sent[0]), { type: 'configure', voice_id: 'stock_fixture', persona: 'Persona' });
  protocol.audio(pcm);
  assert.deepEqual(Array.from(sent.at(-1)), [1, 0, 0, 0, 0]);
  assert.equal(ready, 0);
  control('configured', { audio_out: 'pcm16@8000' });
  assert.equal(ready, 1);
  protocol.audio(pcm);
  assert.deepEqual(Array.from(sent.at(-1)), [1, 1, 0, 3, 0]);
  protocol.mute(true);
  protocol.audio(pcm);
  assert.deepEqual(Array.from(sent.at(-1)), [1, 0, 0, 0, 0]);
  receive(1, [1, 0, 3, 0]);
  assert.deepEqual(output, [[[1, 0, 3, 0], 8000]]);
  control('flush');
  assert.equal(flush, 1);

  const caller = (turn, text, more = {}) => control('caller_transcript', { role: 'user', final: true, turn, text, ...more });
  receive(2, new TextEncoder().encode('partial'));
  assert.equal(captions.at(-1), 'partial');
  assert.equal(rows.length, 0);
  caller(1, 'draft', { final: false });
  caller(1, 'First');
  caller(1, 'duplicate');
  caller(2, 'Merged', { replaces_turn: 1 });
  assert.deepEqual(rows.map(row => [row.role, row.parts[0].text]), [['user', 'First'], ['user', 'Merged']]);
  assert.equal(rows[1].id, rows[0].id);
  protocol.stop();
  assert.deepEqual(body(sent.at(-1)), { type: 'session_ending' });
  control('session_end');
  assert.equal(ended, 1);
});
