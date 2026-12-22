import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, readModelCatalog, realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { startTelenowVoice } from '../packages/chat/src/telenowVoice.ts';

const model = 'telenow/agents/cce90897-5108-45bf-b849-693f0ec352b3';
const socketUrl = 'wss://api.telenow.ai/ws/web-agent';
const expires = () => Math.floor(Date.now() / 1000) + 45;

test('Telenow registers only realtime audio agents and rejects malformed or expired Gateway credentials', () => {
  const catalog = readModelCatalog({ data: [
    { id: model, type: 'audio', tags: ['realtime'] }, { id: model, type: 'language', tags: ['realtime'] },
    { id: model.replace('cc', '11'), type: 'audio' },
  ] });
  assert.equal(catalog.length, 3);
  assert.equal(realtimeProtocolForModel(catalog.find(item => item.id === model && item.type === 'audio')), 'telenow');
  assert.equal(realtimeProtocolForModel(catalog.find(item => item.type === 'language')), undefined);
  assert.equal(realtimeProtocolForModel(catalog.find(item => item.id !== model)), undefined);
  const ticket = { url: socketUrl, token: 'opaque-session', expiresAt: expires() };
  assert.deepEqual(readProviderVoiceCredential('telenow', ticket, model), {
    provider: 'telenow', url: socketUrl, sessionId: ticket.token, joinBy: ticket.expiresAt,
  });
  for (const bad of [{ url: `${socketUrl}?token=opaque-session` }, { token: 'vai_live_fixture' }, { expiresAt: 1 }])
    assert.throws(() => readProviderVoiceCredential('telenow', { ...ticket, ...bad }, model), /invalid or expired/);
});

test('Telenow binds once, streams full duplex, handles barge-in, and only restarts explicitly with a fresh session', async t => {
  const sockets = [], contexts = [], outputs = [], captures = [], tracks = [], credentialRequests = [];
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let arrived;
  const audioNode = () => ({ connect: node => node, disconnect() {} });
  function replace(key, value) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  replace('navigator', { mediaDevices: { async getUserMedia({ audio }) {
    assert.deepEqual(audio, { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    const track = { stop() { this.stopped = true; } }; tracks.push(track);
    return { getTracks: () => [track] };
  } } });
  replace('AudioContext', class {
    state = 'running'; currentTime = 0; destination = {};
    audioWorklet = { async addModule() {} };
    constructor(options) { this.options = options; contexts.push(this); }
    async resume() {}
    async close() { this.state = 'closed'; }
    createMediaStreamSource() { return audioNode(); }
    createGain() { return { ...audioNode(), gain: {} }; }
    createBuffer(channels, length, rate) {
      assert.equal(channels, 1); assert.equal(rate, 8000);
      const samples = new Float32Array(length);
      return { duration: length / rate, getChannelData: () => samples };
    }
    createBufferSource() {
      const source = { ...audioNode(), start() {}, stop() { this.stopped = true; } };
      outputs.push(source);
      return source;
    }
  });
  replace('AudioWorkletNode', class {
    port = { close() { this.closed = true; } };
    connect = audioNode().connect; disconnect() {}
    constructor(context, name, options) {
      assert.equal(context.options.sampleRate, 8000);
      assert.equal(options.processorOptions.frameSamples, 160);
      captures.push(this);
    }
  });
  replace('WebSocket', class {
    static OPEN = 1;
    frames = []; bufferedAmount = 0;
    constructor(url, protocols) {
      assert.equal(url, socketUrl); assert.equal(protocols, undefined);
      sockets.push(this); arrived(this);
    }
    open() { this.readyState = 1; this.onopen(); }
    send(data) { this.frames.push(JSON.parse(data)); }
    close() { this.closed = true; }
    receive(event, data = {}) { this.onmessage({ data: JSON.stringify({ event, ...data }) }); }
  });

  let expireNext = false;
  const gateway = createGateway(new URL('https://gateway.example.test/'), request => {
    assert.deepEqual(request, { kind: 'realtime', provider: 'telenow' });
    return { 'X-Telenow-Key': 'vai_live_fixture' };
  }, async (url, init) => {
    assert.equal(url, `https://gateway.example.test/api/realtime/token/${model}`);
    assert.equal(init.method, 'POST');
    assert.equal(init.cache, 'no-store');
    assert.equal(new Headers(init.headers).get('X-Telenow-Key'), 'vai_live_fixture');
    const sessionId = `session-${credentialRequests.length + 1}`;
    credentialRequests.push(sessionId);
    return Response.json({ url: socketUrl, token: sessionId, expiresAt: expireNext ? 1 : expires() });
  });
  const final = [], previews = [], failures = [];
  let closed = 0;
  const events = { publish: message => final.push(message), failure: error => failures.push(error), closed: () => closed++ };
  const controller = new AbortController();
  t.after(() => controller.abort());
  const launch = () => startTelenowVoice(gateway, model, controller.signal, events, text => previews.push(text));
  async function open(sessionId) {
    const next = new Promise(resolve => { arrived = resolve; });
    const starting = launch();
    const socket = await next;
    socket.open();
    socket.receive('ready'); socket.receive('ready');
    assert.deepEqual(socket.frames, [{ event: 'start', sessionId }]);
    return { socket, starting };
  }

  const first = await open('session-1');
  assert.equal(captures.length, 0);
  first.socket.receive('ping', { t: 99 });
  assert.deepEqual(first.socket.frames[1], { event: 'pong', t: 99 });
  first.socket.receive('connected');
  const voice = await first.starting;
  const mic = captures[0].port;
  const sample = () => mic.onmessage({ data: new ArrayBuffer(320) });
  sample();
  assert.deepEqual(Buffer.from(first.socket.frames.at(-1).data, 'base64'), Buffer.alloc(160, 255));
  const output = { data: 'gAA=', format: 'mulaw', sampleRate: 8000 };
  first.socket.receive('media', output);
  first.socket.receive('media', output);
  assert.deepEqual(Array.from(outputs[0].buffer.getChannelData(0)), [32124 / 32768, -32124 / 32768]);
  first.socket.receive('clear');
  assert.ok(outputs.every(source => source.stopped));
  now += 60_000; // The join deadline is not a running call's lifetime.
  sample();
  assert.equal(first.socket.frames.filter(frame => frame.event === 'media').length, 2);
  voice.setMuted(true); sample(); voice.setMuted(false);
  assert.equal(first.socket.frames.filter(frame => frame.event === 'media').length, 2);

  first.socket.receive('transcript', { role: 'assistant', text: 'Hello', isFinal: true });
  first.socket.receive('transcript', { role: 'user', text: 'part', isFinal: false });
  assert.equal(previews.at(-1), 'part');
  first.socket.receive('transcript', { role: 'user', text: 'complete', isFinal: true });
  assert.deepEqual(final.map(row => [row.role, row.parts[0].text]), [['assistant', 'Hello'], ['user', 'complete']]);
  assert.ok(!JSON.stringify(final).includes('session-1'));
  first.socket.receive('session_end');
  assert.equal(closed, 1);
  assert.ok(first.socket.closed && tracks[0].stopped && mic.closed);
  assert.ok(contexts.every(context => context.state === 'closed'));
  assert.equal(credentialRequests.length, 1);

  const second = await open('session-2');
  const late = assert.rejects(second.starting, /Start a new call/);
  now += 60_000;
  second.socket.receive('connected');
  await late;
  assert.ok(second.socket.closed);
  assert.equal(credentialRequests.length, 2);
  assert.equal(captures.length, 1);

  const third = await open('session-3');
  third.socket.receive('connected');
  await third.starting;
  third.socket.onclose();
  assert.equal(credentialRequests.length, 3);
  assert.equal(sockets.length, 3);
  assert.match(failures.at(-1).message, /Start a new call/);

  expireNext = true;
  await assert.rejects(launch(), /invalid or expired/);
  assert.equal(sockets.length, 3);
  assert.ok(tracks.every(track => track.stopped));
});
