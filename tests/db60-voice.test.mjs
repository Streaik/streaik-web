import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { normalizeRealtimeSettings } from '../packages/chat/src/realtimeSettings.ts';
import { startDb60Voice } from '../packages/chat/src/db60Voice.ts';

const id = '9c2e1d7a-0b3f-4e6a-8f1d-5a7b9c0e2d44';
const model = `db60/agents/${id}`;
const endpoint = `wss://api.60db.ai/ws/agents/stream/${id}`;
const ticket = () => ({ url: endpoint, token: 'ephemeral', expiresAt: Math.floor(Date.now() / 1000) + 50 });

test('only agent calls use the 60dB broker, and only its exact origin gets an unexpired ticket', () => {
  const agent = { id: model, type: 'audio', tags: ['agent', 'realtime'] };
  assert.equal(realtimeProtocolForModel(agent), 'db60');
  assert.equal(realtimeProtocolForModel({ ...agent, id: 'db60/native-stt' }), undefined);
  for (const bad of [{ url: endpoint.replace('api.60db.ai', 'example.org') }, { url: endpoint + '?x' },
    { expiresAt: 1 }, { token: 'sk_durable' }, { token: 'ticket&bad' }])
    assert.throws(() => readProviderVoiceCredential('db60', { ...ticket(), ...bad }, model), /invalid or expired/);
});

function fixture(t, transport) {
  const replace = (key, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  };
  const track = { enabled: true, stop() { this.stopped = true; } };
  replace('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
  const requests = [], failures = [];
  const gateway = createGateway(new URL('https://gateway.example/'), access => {
    assert.deepEqual(access, { kind: 'realtime', provider: 'db60' });
    return { 'X-db60-Key': 'sk_server' };
  }, async (url, init) => {
    assert.equal(url, `https://gateway.example/api/realtime/${transport === 'webrtc' ? 'session' : 'token'}/${model}`);
    assert.equal(init.cache, 'no-store');
    requests.push(JSON.parse(init.body));
    return Response.json(transport === 'webrtc' ? { sessionId: id, sdp: 'v=0\r\nanswer' } : ticket());
  });
  const controller = new AbortController();
  t.after(() => controller.abort());
  const settings = normalizeRealtimeSettings({ db60: { transport } });
  return { replace, requests, track, failures, controller, start: () => startDb60Voice(gateway, model, controller.signal,
    { failure: e => failures.push(e), closed() {} }, settings.db60) };
}

test('default direct WebSocket starts once and sends paced PCM, silence, clear, transfer failure and stop', async t => {
  const { replace, track, requests, start, failures } = fixture(t);
  const arrived = Promise.withResolvers();
  let port, tick, interrupted = false;
  const node = () => ({ connect: destination => destination, disconnect() {} });
  replace('AudioContext', class {
    constructor(options) { this.sampleRate = options?.sampleRate; }
    state = 'running'; currentTime = 0; destination = {}; audioWorklet = { async addModule() {} };
    async resume() {} async close() { this.state = 'closed'; }
    createMediaStreamSource() { return node(); }
    createGain() { return { ...node(), gain: {} }; }
    createBuffer(channels, samples, rate) {
      assert.deepEqual([channels, samples, rate], [1, 160, 8000]);
      return { duration: .02, getChannelData: () => new Float32Array(samples) };
    }
    createBufferSource() { return { ...node(), start() {}, stop() { interrupted = true; } }; }
  });
  replace('AudioWorkletNode', class {
    constructor() { this.port = port = { close() {} }; }
    connect(destination) { return destination; } disconnect() {}
  });
  replace('WebSocket', class {
    static OPEN = 1; readyState = 1; bufferedAmount = 0; sent = [];
    constructor(url) { this.url = url; arrived.resolve(this); }
    send(data) { this.sent.push(typeof data === 'string' ? JSON.parse(data) : data); }
    close() { this.closed = true; }
  });
  const pending = start();
  const ws = await Promise.race([arrived.promise, pending]);
  assert.equal(ws.url, endpoint + '?token=ephemeral');
  assert.equal(ws.binaryType, 'arraybuffer');
  ws.onopen();
  assert.deepEqual(ws.sent, [{ event: 'start', format: 'pcm16' }]);
  t.mock.method(globalThis, 'setInterval', (fn, ms) => { assert.equal(ms, 20); tick = fn; return 123; });
  const event = event => ws.onmessage({ data: JSON.stringify({ event }) });
  event('started');
  const voice = await pending;
  const samples = new Uint8Array(320).fill(5);
  port.onmessage({ data: samples.buffer });
  tick(); assert.deepEqual(ws.sent.at(-1), samples);
  voice.setMuted(true); tick(); assert.deepEqual(ws.sent.at(-1), new Uint8Array(320));
  ws.onmessage({ data: samples.buffer }); event('clear'); assert.ok(interrupted);
  event('transfer'); assert.deepEqual(ws.sent.at(-1), { event: 'transfer_result', outcome: 'failed' });
  voice.stop(); assert.deepEqual(ws.sent.at(-1), { event: 'stop' });
  assert.ok(ws.closed && track.stopped); assert.deepEqual(failures, []); assert.equal(requests.length, 1);
});

test('WebRTC sends only completed SDP via the session broker, attaches remote audio and never mints a socket', async t => {
  const { replace, track, requests, start, failures } = fixture(t, 'webrtc');
  let pc, output;
  const gathered = Promise.withResolvers();
  replace('Audio', class { constructor() { output = this; } async play() {} pause() {} });
  replace('RTCPeerConnection', class {
    iceGatheringState = 'gathering';
    constructor() { pc = this; }
    addTrack(value) { assert.equal(value, track); }
    createDataChannel(name) { assert.equal(name, 'control'); return {}; }
    async createOffer() { return { type: 'offer', sdp: 'v=0 incomplete' }; }
    async setLocalDescription(value) { this.localDescription = value; setImmediate(gathered.resolve); }
    async setRemoteDescription(value) { this.remote = value; }
    close() { this.closed = true; }
  });
  const pending = start();
  await Promise.race([pending, gathered.promise]);
  assert.equal(requests.length, 0);
  pc.localDescription.sdp = 'v=0 complete'; pc.iceGatheringState = 'complete'; pc.onicegatheringstatechange();
  const voice = await pending;
  assert.deepEqual(requests, [{ sdp: 'v=0 complete' }]);
  assert.deepEqual(pc.remote, { type: 'answer', sdp: 'v=0\r\nanswer' });
  pc.ontrack({ streams: ['remote'] }); assert.equal(output.srcObject, 'remote');
  voice.setMuted(true); assert.equal(track.enabled, false);
  voice.stop(); assert.ok(pc.closed && track.stopped); assert.equal(output.srcObject, null); assert.deepEqual(failures, []);
});

test('cancelling while gathering ICE stops the microphone and never creates a paid call', async t => {
  const { replace, controller, requests, track, start, failures } = fixture(t, 'webrtc');
  const waiting = Promise.withResolvers();
  let closed = false;
  replace('Audio', class { pause() {} });
  replace('RTCPeerConnection', class {
    iceGatheringState = 'gathering';
    addTrack() {} createDataChannel() { return {}; }
    async createOffer() { return { type: 'offer', sdp: 'v=0 incomplete' }; }
    async setLocalDescription() { setImmediate(waiting.resolve); }
    close() { closed = true; }
  });
  const pending = start();
  await Promise.race([waiting.promise, pending]);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.ok(closed && track.stopped); assert.deepEqual(requests, []); assert.deepEqual(failures, []);
});
