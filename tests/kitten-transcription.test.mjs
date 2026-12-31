import assert from 'node:assert/strict';
import test from 'node:test';
import { kittenTranscript, runKittenTranscription } from '../packages/chat/src/kittenTranscription.ts';
import { isLiveTranscriptionModel, usesTranscriptionWebSocket, readLiveTranscriptionCredential, readTranscriptStream, readTranscript, transcriptionBody } from '../packages/gateway/src/transcriptions.ts';

const model = 'kittenml/kitten-asr-pro-enhanced';
const url = 'https://api.kittenml.com/v1/realtime/calls';
const delta = clean_text => ({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'a', delta: '', clean_text, request_id: 'req-a' });
const final = transcript => ({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript, enriched_text: 'Final!', tags: ['en'] });

test('HTTP uploads preserve native ASR metadata and require the KittenML sentinel', async () => {
  const audio = new File([new Uint8Array([1, 2])], 'test.wav', { type: 'audio/wav' });
  const init = await transcriptionBody('/v1/audio/transcriptions', 'aiand/asr', audio, {});
  assert.equal(init.body.get('response_format'), 'json');
  for (const id of [model, 'qevron/asr', 'aiand/asr'])
    assert.equal(readTranscript({ text: 'ok', cost: 9 }, true, id).providerMetadata?.gateway, undefined);
  const body = 'data: {"type":"transcript.text.done","clean_text":"hi","enriched_text":"Hi!","segments":[{"text":"hi","start":0.25,"end":1}]}\n\n';
  const read = suffix => readTranscriptStream(new Response(body + suffix, { headers: { 'content-type': 'text/event-stream' } }), () => {}, undefined, model);
  await assert.rejects(read(''), /before a final/);
  const result = await read('data: [DONE]\n\n');
  assert.equal(result.text, 'hi');
  assert.equal(result.providerMetadata.kittenml.enriched_text, 'Hi!');
  assert.equal(result.segments[0].startSecond, 0.25);
});

test('only enhanced ASR uses the KittenML broker and never WebSockets', () => {
  assert.equal(isLiveTranscriptionModel(model), true);
  assert.equal(isLiveTranscriptionModel('kittenml/kitten-tts-2-latest', true), false);
  assert.equal(usesTranscriptionWebSocket(model, true), false);
  const body = { url, token: 'ek_new', expiresAt: Math.floor(Date.now() / 1000) + 300 };
  assert.deepEqual(readLiveTranscriptionCredential(model, body), { provider: 'kittenml', secret: 'ek_new' });
  for (const invalid of [{ url: 'https://other.invalid' }, { token: 'permanent' }, { expiresAt: 1 }])
    assert.throws(() => readLiveTranscriptionCredential(model, { ...body, ...invalid }));
});

test('revisions replace cumulative text and a close acknowledgement cannot finalize partials', () => {
  const updates = [];
  const session = kittenTranscript((t, p) => updates.push([t, p]));
  assert.throws(() => session.finish(), /No speech/);
  session.receive(delta('old'));
  session.receive(delta('revised'));
  assert.equal(updates.at(-1)[1], 'revised');
  session.receive({ type: 'session.closed' });
  assert.throws(() => session.finish(), /incomplete.*req-a/);
  session.receive(final('final'));
  session.receive(delta('late'));
  session.finish();
  assert.equal(updates.at(-1)[0].text, 'final');
  assert.equal(updates.at(-1)[0].providerMetadata.kittenml.turns[0].enriched_text, 'Final!');
  const empty = kittenTranscript(() => {});
  empty.receive(final(''));
  assert.throws(() => empty.finish(), /No speech/);
});

test('WebRTC waits for ICE, posts only a fresh secret and drains the authoritative final on stop', async t => {
  const old = globalThis.RTCPeerConnection;
  t.after(() => { globalThis.RTCPeerConnection = old; });
  let issued = 0, peerClosed = 0, channelClosed = 0;
  const track = { enabled: true };
  class Peer extends EventTarget {
    iceGatheringState = 'gathering';
    addTrack(t) { assert.equal(t, track); }
    createDataChannel(name) {
      assert.equal(name, 'oai-events');
      const channel = Object.assign(new EventTarget(), { readyState: 'open', close() { channelClosed++; }, send(data) {
        assert.equal(track.enabled, false);
        assert.deepEqual(JSON.parse(data), { type: 'session.close' });
        channel.onmessage({ data: JSON.stringify({ type: 'session.closed' }) });
        channel.onmessage({ data: JSON.stringify(final('authoritative')) });
      } });
      return channel;
    }
    async createOffer() { return { type: 'offer', sdp: 'early' }; }
    async setLocalDescription() {
      setImmediate(() => {
        this.localDescription = { sdp: 'complete' };
        this.iceGatheringState = 'complete';
        this.dispatchEvent(new Event('icegatheringstatechange'));
      });
    }
    async setRemoteDescription(answer) { assert.deepEqual(answer, { type: 'answer', sdp: 'v=0' }); }
    close() { peerClosed++; }
  }
  globalThis.RTCPeerConnection = Peer;
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    assert.equal(target, url);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.body, 'complete');
    assert.deepEqual(init.headers, { authorization: `Bearer ek_${issued}`, 'content-type': 'application/sdp' });
    return new Response('v=0');
  });
  for (let i = 0; i < 2; i++) {
    const stop = new AbortController();
    let result;
    await runKittenTranscription({ getAudioTracks: () => [track] }, async () => `ek_${++issued}`, {
      signal: new AbortController().signal, stop: stop.signal, ready: () => stop.abort(), update: t => { result = t; },
    });
    assert.equal(result.text, 'authoritative');
  }
  assert.deepEqual([issued, peerClosed, channelClosed], [2, 2, 2]);
});
