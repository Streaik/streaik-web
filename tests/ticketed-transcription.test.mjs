import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway } from '../packages/gateway/src/index.ts';
import { isLiveTranscriptionModel, readLiveTranscriptionCredential, usesTranscriptionWebSocket } from '../packages/gateway/src/transcriptions.ts';
import { encodeTranscriptionMuLaw, ticketedTranscript } from '../packages/chat/src/liveTranscription.ts';

const model = 'fixture/vendor/transcriber';
const socket = 'wss://transcription.example.test/v1/audio/realtime';

test('a tagged model uses the existing broker and sends only the one-use ticket to the socket', async () => {
  assert.equal(isLiveTranscriptionModel(model), false);
  assert.equal(isLiveTranscriptionModel(model, true), true);
  assert.equal(usesTranscriptionWebSocket(model, true), true);
  const expiresAt = Math.floor(Date.now() / 1000) + 60;
  const payload = { url: socket, token: 'ticket.one+use', expiresAt };
  let requests = 0;
  const gateway = createGateway(new URL('https://gateway.test/'), scope => {
    assert.deepEqual(scope, { kind: 'realtime', provider: 'fixture' });
    return { authorization: 'Bearer gateway-only' };
  }, async (url, init) => {
    requests++;
    assert.equal(url, `https://gateway.test/api/realtime/token/${model}`);
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers.get('authorization'), 'Bearer gateway-only');
    assert.deepEqual(JSON.parse(init.body), { sessionConfig: { providerOptions: { fixture: { encoding: 'mulaw' } } } });
    return Response.json(payload);
  });
  const credential = await gateway.liveTranscriptionCredential(model, { catalogRealtime: true, native: { encoding: 'mulaw' } }, AbortSignal.timeout(1000));
  assert.deepEqual(credential, { provider: 'ticketed-binary', url: `${socket}?ticket=ticket.one%2Buse` });
  assert.equal(requests, 1);
  const read = value => readLiveTranscriptionCredential(model, value, undefined, undefined, undefined, true);
  assert.throws(() => read({ ...payload, expiresAt: 1 }), /credential expired/);
  assert.throws(() => read({ ...payload, expiresAt: expiresAt + 600 }), /valid microphone session/);
  for (const url of [socket.replace('wss:', 'ws:'), socket + '?authorization=fixture', socket + '/wrong'])
    assert.throws(() => read({ ...payload, url }), /valid microphone session/);
});

test('ticketed binary transcripts replace interim text per item, keep native usage once, and encode μ-law', () => {
  const updates = [];
  const transcript = ticketedTranscript((result, pending) => updates.push({ result, pending }));
  transcript.apply({ type: 'session.created', session_id: 'as_fixture', sample_rate: 8000, channels: 1, encoding: 'mulaw' });
  transcript.apply({ type: 'transcript.delta', item_id: 'a', text: 'one' });
  transcript.apply({ type: 'transcript.delta', item_id: 'a', text: 'one two' });
  transcript.apply({ type: 'transcript.delta', item_id: 'b', text: 'another' });
  const finalized = { type: 'transcript.completed', item_id: 'a', text: 'One two.', start: 0.1, end: 0.9, speaker: '1' };
  transcript.apply(finalized);
  const usage = { type: 'usage', audio_seconds: 1, credits: 0.0125 };
  transcript.apply(usage);
  transcript.apply({ ...usage, credits: 100 });
  assert.deepEqual(updates.map(({ pending }) => pending), ['one', 'one two', 'one two another', 'another', '']);
  const { result } = updates.at(-1);
  assert.equal(result.text, 'One two.');
  assert.deepEqual(result.segments, [{ text: 'One two.', startSecond: 0.1, endSecond: 0.9, speaker: '1' }]);
  assert.deepEqual(result.transcriptionResponse.segments, [finalized]);
  assert.deepEqual(result.transcriptionResponse.usage, usage);
  const pcm = Uint8Array.from([0, 0, 255, 127, 0, 128]);
  assert.deepEqual([...new Uint8Array(encodeTranscriptionMuLaw(pcm.buffer))], [255, 128, 0]);
});
