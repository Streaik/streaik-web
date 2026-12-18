import assert from 'node:assert/strict';
import test from 'node:test';
import { applyTogetherAnswer, runTogetherTranscription, togetherTranscript, waitForTogetherIce } from '../packages/chat/src/togetherTranscription.ts';
import { liveTranscriptionProvider, readLiveTranscriptionCredential, supportsFileTranscription, usesTranscriptionWebSocket } from '../packages/gateway/src/transcriptions.ts';

const models = ['openai/whisper-large-v3', 'nvidia/parakeet-tdt-0.6b-v3', 'nvidia/nemotron-3-asr-streaming-0.6b', 'nvidia/nemotron-3.5-asr-streaming-0.6b'];
const delta = (item_id, text) => ({ type: 'conversation.item.input_audio_transcription.delta', item_id, delta: text });
const completed = (item_id, transcript, language = 'en') => ({ type: 'conversation.item.input_audio_transcription.completed', item_id, transcript, language });

test('Together model routing distinguishes batch from live and uses only a valid ephemeral WebRTC secret', () => {
  for (const [index, native] of models.entries()) {
    const model = `together/${native}`;
    assert.equal(liveTranscriptionProvider(model), 'together');
    assert.equal(usesTranscriptionWebSocket(model), false);
    const catalog = { id: model, type: 'transcription', tags: index < 2 ? ['realtime', 'transcription-file'] : ['realtime'] };
    assert.equal(supportsFileTranscription('/api/transcriptions', catalog), index < 2);
    assert.equal(supportsFileTranscription('/v1/audio/transcriptions', catalog), index < 2);
    assert.equal(supportsFileTranscription('/api/transcriptions/stream', catalog), false);
    assert.deepEqual(readLiveTranscriptionCredential(model, { value: 'short-lived', expires_at: Math.floor(Date.now() / 1000) + 60 }),
      { provider: 'together', model: native, secret: 'short-lived' });
    assert.throws(() => readLiveTranscriptionCredential(model, { value: 'missing-expiry' }), /valid microphone session credential/);
    assert.throws(() => readLiveTranscriptionCredential(model, { value: 'short-lived', expires_at: 1 }), /expired/);
  }
  assert.equal(liveTranscriptionProvider('together/deepgram/flux'), undefined);
  assert.equal(liveTranscriptionProvider('together/facebook/cwm'), undefined);
});

test('revisions replace per item and the last unfinished text is kept without duplicating finals', () => {
  let state;
  const events = togetherTranscript((transcript, partial) => { state = { transcript, partial }; });
  events.receive(delta('a', 'Hel'));
  events.receive(delta('a', 'Hello'));
  assert.equal(state.partial, 'Hello');
  events.receive(completed('a', 'Hello.'));
  events.receive(completed('a', 'Hello.'));
  events.receive(delta('a', 'late')); // Ignore revisions after the completed event.
  events.receive({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'b' });
  events.receive(delta('c', 'Second'));
  assert.deepEqual(state, { transcript: { text: 'Hello.', segments: [], language: 'en' }, partial: 'Second' });
  events.finish();
  assert.deepEqual(state, { transcript: { text: 'Hello. Second', segments: [], language: 'en' }, partial: '' });
});

test('ICE readiness ignores host and IPv6 candidates', async () => {
  const pc = new EventTarget();
  let ready = false;
  const gathering = waitForTogetherIce(pc, AbortSignal.timeout(500)).then(() => { ready = true; });
  const send = (type, address) => pc.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { type, address } }));
  send('host', '192.0.2.5');
  send('srflx', '2001:db8::1');
  await Promise.resolve();
  assert.equal(ready, false);
  send('srflx', '198.51.100.2');
  await gathering;
  assert.equal(ready, true);
});

test('trickled SDP is applied before candidates, including split frames and a final line without a newline', async () => {
  const applied = [];
  const body = new ReadableStream({ start(controller) {
    for (const chunk of ['{"type":"ans', 'wer","sdp":"v=0"}\r\n{"type":"candidate","candidate":"candidate:123","sdpMLineIndex":0}\n', '{"type":"done"}'])
      controller.enqueue(new TextEncoder().encode(chunk));
    controller.close();
  } });
  await applyTogetherAnswer(new Response(body, { headers: { 'content-type': 'application/x-ndjson' } }), {
    async setRemoteDescription(answer) { applied.push(answer); },
    async addIceCandidate(candidate) { applied.push(candidate); },
  }, new AbortController().signal);
  assert.deepEqual(applied, [{ type: 'answer', sdp: 'v=0' }, { candidate: 'candidate:123', sdpMid: undefined, sdpMLineIndex: 0 }]);
  await assert.rejects(applyTogetherAnswer(new Response('{"type":"done"}', { headers: { 'content-type': 'application/x-ndjson' } }), {}, new AbortController().signal), /invalid/);
});

for (const terminal of ['stop', 'error']) {
  test(`browser uses a fresh client secret after one 401 and releases the mic on ${terminal}`, async t => {
    const stop = new AbortController();
    const track = { enabled: true, stop() { track.stopped = true; } };
    const stream = { getAudioTracks: () => [track] };
    const channel = Object.assign(new EventTarget(), { close() { channel.closed = true; } });
    let pc, credentials = 0, calls = 0, last;
    t.mock.method(globalThis, 'fetch', async (url, request) => {
      calls++;
      assert.equal(url, 'https://api.together.ai/v1/realtime/calls');
      assert.equal(request.headers.Authorization, `Bearer ephemeral-${calls}`);
      assert.equal(request.headers['X-Together-Model'], models[0]);
      assert.equal(request.headers['WebRTC-Trickle'], '1');
      assert.equal(request.body, 'v=0\r\na=candidate:example');
      return calls === 1 ? new Response(null, { status: 401 }) : new Response('v=0', { headers: { 'content-type': 'application/sdp' } });
    });
    const original = globalThis.RTCPeerConnection;
    t.after(() => { if (original) globalThis.RTCPeerConnection = original; else delete globalThis.RTCPeerConnection; });
    globalThis.RTCPeerConnection = class extends EventTarget {
      constructor(config) { super(); pc = this; assert.ok(config.iceServers[0].urls.some(url => url.startsWith('stun:'))); }
      addTrack(audio) { assert.equal(audio, track); }
      createDataChannel(name) { assert.equal(name, 'oai-events'); return channel; }
      async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
      async setLocalDescription() {
        this.localDescription = { sdp: 'v=0\r\na=candidate:example' };
        this.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { type: 'srflx', address: '198.51.100.2' } }));
      }
      async setRemoteDescription(answer) {
        this.remoteDescription = answer;
        channel.readyState = 'open';
        channel.dispatchEvent(new Event('open'));
      }
      close() { this.closed = true; }
    };
    const send = data => channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
    const capture = runTogetherTranscription(stream, async () => ({ provider: 'together', model: models[0], secret: `ephemeral-${++credentials}` }), {
      signal: new AbortController().signal, stop: stop.signal,
      ready(setMuted) {
        setMuted(true);
        assert.equal(track.enabled, false);
        send(delta('a', 'Keep this'));
        if (terminal === 'stop') stop.abort();
        else send({ type: 'error', error: { code: 'session_ended' } });
      },
      update(transcript, partial) { last = { text: transcript.text, partial }; },
    });
    if (terminal === 'stop') await capture;
    else await assert.rejects(capture, /disconnected or failed/);
    assert.deepEqual(last, { text: 'Keep this', partial: '' });
    assert.equal(credentials, 2);
    assert.equal(calls, 2);
    assert.ok(pc.closed && channel.closed && track.stopped);
  });
}
