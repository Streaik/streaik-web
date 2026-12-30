import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGateway } from '../packages/gateway/src/index.ts';
import { readLiveTranscriptionCredential } from '../packages/gateway/src/transcriptions.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { commitTranscription, duudlagaTranscription, sadoTranscript } from '../packages/chat/src/utteranceTranscription.ts';
import { lisonStart } from '../packages/chat/src/lisonVoice.ts';
import { chatVoiceTranscription } from '../packages/chat/src/chatVoiceModels.ts';
import { runMicrophone } from '../packages/chat/src/liveTranscription.ts';

const expiresAt = Math.floor(Date.now() / 1000) + 60;
const stt = { token: 'ticket+1', url: 'wss://api.voicelab.uz/v1/stt/stream', expiresAt };
const pcm = new Int16Array(640).fill(4000).buffer, silence = new ArrayBuffer(1280);
test('Custom Realtime selects the matching microphone transport', () => {
  for (const id of ['duudlaga/duudlaga-stt-1', 'voicelab/stt', 'voicelab/sado-v2-live']) {
    const model = { id, type: 'transcription', tags: ['realtime'] };
    const peer = id.endsWith('sado-v2-live');
    assert.equal(chatVoiceTranscription([model], { peer, socket: !peer }, { transcription: model })?.id, id);
    assert.equal(chatVoiceTranscription([model], { peer: !peer, socket: peer }, { transcription: model }), undefined);
  }
});
function chat() {
  const writes = [], messages = [], partial = [];
  let starts = 0;
  const turns = { turn: text => messages.push(text), preview: value => partial.push(value), speechStarted: () => starts++ };
  return { writes, messages, partial, turns, starts: () => starts, send: frame => writes.push(frame),
    speak(protocol) { for (let i = 0; i < 21; i++) protocol.audio(i < 5 ? pcm : silence, this.send); } };
}

test('Duudlaga sends continuous PCM and promotes only sequence ends, including repeated phrases', () => {
  const c = chat();
  const lease = readLiveTranscriptionCredential('duudlaga/duudlaga-stt-1', { url: 'wss://api.duudlaga.dev/v1/stt/stream', token: 'dst_one', expiresAt });
  const p = duudlagaTranscription(lease, ['mn-MN', 'en-US'], () => {}, c.turns);
  assert.deepEqual(p.subprotocols, ['duudlaga-bearer', 'dst_one']);
  assert.equal(new URL(p.url).searchParams.get('languages'), 'mn-MN,en-US');
  p.open(c.send); assert.deepEqual(c.writes, [{ type: 'hello' }]);
  assert.equal(p.receive({ type: 'hello', features: ['finalize'] }), 'ready');
  for (const seq of [1, 2]) {
    c.speak(p);
    for (const type of ['interim', 'final', 'utterance_end', 'utterance_end', 'final']) p.receive({ type, text: 'Hi', seq });
  }
  assert.equal(c.writes.filter(x => x instanceof ArrayBuffer).length, 42);
  assert.equal(c.writes.filter(x => x.type === 'finalize').length, 2);
  assert.equal(c.starts(), 2); assert.deepEqual(c.messages, ['Hi', 'Hi']);
  p.end(c.send); assert.deepEqual(c.writes.at(-1), { type: 'stop' });
  assert.equal(p.receive({ type: 'final', complete: true }), 'done');
});

test('commit STT waits for final, starts again, preserves timing and drains without a late chat turn', () => {
  const c = chat(), results = [];
  const p = commitTranscription(readLiveTranscriptionCredential('voicelab/stt', stt), undefined, result => results.push(result), c.turns);
  assert.equal(p.url, stt.url + '?ticket=ticket%2B1');
  assert.equal(p.receive({ event: 'ready', channels: 1, sample_rate: 16000, audio_format: 'pcm_s16le' }, c.send), 'ready');
  c.speak(p); c.speak(p);
  assert.equal(c.starts(), 2); assert.deepEqual(c.writes.filter(x => x.type).map(x => x.type), ['start', 'commit']);
  const answer = { event: 'final', text: 'Hi', language: 'en', duration_ms: 800, segments: [{ text: 'Hi', start_ms: 100, end_ms: 610 }] };
  p.receive(answer, c.send, false);
  assert.deepEqual(c.writes.filter(x => x.type).map(x => x.type), ['start', 'commit', 'start', 'commit']);
  assert.equal(p.end(), false);
  assert.equal(p.receive(answer, c.send, true), 'done');
  assert.deepEqual(c.messages, ['Hi']); assert.equal(results.at(-1).segments[1].startSecond, 0.9);
  assert.equal(c.writes[0].word_timestamps, true); assert.equal(c.writes[0].model, undefined);
});

test('Sado replaces partials, clears empty finals and ignores duplicate and stale events', () => {
  const c = chat();
  const receive = sadoTranscript(() => {}, c.turns);
  for (const [segment_id, type, text] of [[1,'partial','wrong'],[1,'final',''],[2,'partial','he'],[2,'partial','hello'],[2,'final','hello'],[2,'final','hello'],[2,'partial','late']])
    receive({ type, text, segment_id, start_ms: 10, end_ms: 200 });
  assert.equal(c.starts(), 2); assert.deepEqual(c.messages, ['hello']); assert.equal(c.partial.at(-1), '');
  const config = { iceTransportPolicy: 'relay', iceServers: [{ urls: ['turn:relay.example:3478'], username: 'ephemeral', credential: 'temporary' }] };
  assert.deepEqual(readLiveTranscriptionCredential('voicelab/sado-v2-live', { providerMetadata: { voicelab: config } }), { provider: 'sado', config });
  assert.throws(() => readLiveTranscriptionCredential('voicelab/sado-v2-live', stt));
});

test('VoiceLab tickets are bound to service and Lison requires an exact agent selection', () => {
  for (const lease of [{ ...stt, token: 'vlk_secret' }, { ...stt, expiresAt: 1 }, { ...stt, url: 'wss://evil.example' }])
    assert.throws(() => readLiveTranscriptionCredential('voicelab/stt', lease));
  assert.throws(() => readProviderVoiceCredential('voicelab', stt, 'voicelab/lison-v2-live'));
  assert.equal(lisonStart().builtin_agent_id, 'voicelab-support');
  assert.throws(() => lisonStart({ agent_id: 'a' }));
  assert.deepEqual(lisonStart({ agent_id: 'a', version_id: 'v' }), { type: 'session.start', agent_id: 'a', version_id: 'v', language: 'auto' });
});

test('Sado brokers uncached ICE and the complete offer, then drains the ordered channel on Stop', async t => {
  const stop = new AbortController(), order = [], c = chat();
  const signal = AbortSignal.timeout(2000);
  const track = { stop() { this.stopped = true; } };
  const config = { iceTransportPolicy: 'relay', iceServers: [{ urls: ['turn:relay.example:3478'], username: 'ephemeral', credential: 'temporary' }] };
  const model = 'voicelab/sado-v2-live';
  const gateway = createGateway(new URL('https://gateway.test/'), async () => ({}), async (target, init) => {
    assert.equal(init.cache, 'no-store');
    if (target === `https://gateway.test/api/realtime/token/${model}`) {
      order.push('ice'); return Response.json({ providerMetadata: { voicelab: config } });
    }
    assert.equal(target, `https://gateway.test/api/realtime/session/${model}`);
    assert.deepEqual(JSON.parse(init.body), { sdp: 'v=0 complete', sessionConfig: { providerOptions: { voicelab: { language: 'en', diarization_ms: 320 } } } });
    order.push('offer'); return Response.json({ sdp: 'v=0 answer', sessionId: 'local' });
  });
  t.mock.getter(globalThis, 'navigator', () => ({ mediaDevices: { async getUserMedia() { return { getTracks: () => [track], getAudioTracks: () => [track] }; } } }));
  const oldPeer = globalThis.RTCPeerConnection, oldSender = globalThis.RTCRtpSender;
  t.after(() => { globalThis.RTCPeerConnection = oldPeer; globalThis.RTCRtpSender = oldSender; });
  const opus = { mimeType: 'audio/opus' };
  globalThis.RTCRtpSender = { getCapabilities: () => ({ codecs: [opus] }) };
  class Channel extends EventTarget {
    send(data) {
      assert.equal(track.stopped, true); assert.deepEqual(JSON.parse(data), { type: 'finish' }); order.push('finish');
      setImmediate(() => {
        order.push('done'); this.onmessage({ data: '{"type":"done","audio_ms":1000}' });
      });
    }
  }
  globalThis.RTCPeerConnection = class extends EventTarget {
    constructor(settings) { super(); assert.deepEqual(settings, config); }
    addTrack(input) { assert.equal(input, track); order.push('track'); return this; }
    getTransceivers() { return [{ sender: this, setCodecPreferences: codecs => assert.deepEqual(codecs, [opus]) }]; }
    createDataChannel(name, options) {
      assert.equal(name, 'transcript'); assert.equal(options.ordered, true); order.push('channel'); return this.channel = new Channel();
    }
    async createOffer() { return { type: 'offer', sdp: 'v=0 partial' }; }
    async setLocalDescription(offer) {
      this.iceGatheringState = 'gathering'; this.localDescription = offer;
      setImmediate(() => {
        this.localDescription = { type: 'offer', sdp: 'v=0 complete' }; this.iceGatheringState = 'complete';
        this.dispatchEvent(new Event('icegatheringstatechange'));
      });
    }
    async setRemoteDescription(answer) {
      assert.deepEqual(answer, { type: 'answer', sdp: 'v=0 answer' }); this.channel.readyState = 'open';
      this.channel.onmessage({ data: '{"type":"final","segment_id":1,"text":"Hello","start_ms":100,"end_ms":500}' });
    }
    close() { order.push('close'); }
  };
  await runMicrophone(gateway, model, { language: 'en', native: { diarization_ms: 320 } },
    { signal, stop: stop.signal, ready: () => stop.abort(), update() {} }, c.turns);
  assert.deepEqual(order, ['ice', 'track', 'channel', 'offer', 'finish', 'done', 'close']);
  assert.deepEqual(c.messages, ['Hello']);
});

test('ticketed TTS waits for ready and emits mono 24 kHz samples', async t => {
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  let socket;
  const frames = [], played = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = String(url); socket = this; }
    send(data) { frames.push(JSON.parse(data)); }
    close() {}
  };
  const gateway = createGateway(new URL('https://gateway.test/'), async () => ({}), async () => Response.json({ ...stt, url: stt.url.replace('stt','tts') }));
  const promise = gateway.generateRealtimeSpeech({ model: 'voicelab/lison-v2/en/voice_A', text: 'Hello' }, AbortSignal.timeout(2000), (_, rate) => played.push(rate));
  await new Promise(resolve => setImmediate(resolve));
  socket.onopen(); assert.equal(frames.length, 0);
  socket.onmessage({ data: JSON.stringify({ event: 'ready', format: 'pcm_s16le', sample_rate: 24000, channels: 1 }) });
  assert.deepEqual(frames, [{ text: 'Hello', language: 'en', model_id: 'lison-v2', voice_id: 'voice_A', speed: 1 }]);
  socket.onmessage({ data: pcm }); socket.onmessage({ data: '{"event":"done"}' });
  await promise; assert.deepEqual(played, [24000]);
});
