import assert from 'node:assert/strict';
import test from 'node:test';
import { HamsaApiError, HamsaVoiceAgent } from '@hamsa-ai/voice-agents-sdk';
import { createGateway, readModelCatalog, realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { startHamsaVoice } from '../packages/chat/src/hamsaVoice.ts';

const agentId = 'cce90897-5108-45bf-b849-693f0ec352b3';
const model = `hamsa/agents/${agentId}`;
const expires = () => Math.floor(Date.now() / 1000) + 30;
const ticket = token => ({ url: 'https://api.tryhamsa.com', token, expiresAt: expires() });

test('only Hamsa realtime audio models use the SDK and the broker credential is validated', () => {
  const catalog = readModelCatalog({ data: [
    { id: model, type: 'audio', tags: ['realtime'] }, { id: model, type: 'language', tags: ['realtime'] },
    { id: 'hamsa/tts/default', type: 'speech', tags: ['voice'] }, { id: 'hamsa/stt/s4', type: 'transcription' },
  ] });
  assert.equal(realtimeProtocolForModel(catalog.find(item => item.type === 'audio')), 'hamsa');
  assert.ok(catalog.filter(item => item.type !== 'audio').every(item => !realtimeProtocolForModel(item)));
  assert.deepEqual(readProviderVoiceCredential('hamsa', ticket('ct_test'), model), { provider: 'hamsa', token: 'ct_test' });
  for (const bad of [{ url: 'https://example.test' }, { token: 'sk_fake' }, { expiresAt: 1 }, { token: 'ct_a\nb' }]) {
    assert.throws(() => readProviderVoiceCredential('hamsa', { ...ticket('ct_test'), ...bad }, model), /invalid or expired/);
  }
});

function microphone(t, getUserMedia) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia } } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'navigator', previous) : delete globalThis.navigator);
}

test('Web mints a fresh token from the Gateway inside SDK start and persists only final turns', async t => {
  const requests = [], calls = [], progress = [], final = [], previews = [], failures = [];
  let closed = 0;
  microphone(t, async options => {
    assert.deepEqual(options, { audio: true });
    progress.push('mic');
    return { getTracks: () => [{ stop: () => progress.push('released') }] };
  });
  t.mock.method(HamsaVoiceAgent.prototype, 'start', async function (options) {
    assert.deepEqual(Object.keys(options).sort(), ['agentId', 'callToken']);
    assert.equal(options.agentId, agentId);
    assert.equal(typeof options.callToken, 'function');
    progress.push('sdk');
    const token = await options.callToken();
    calls.push({ sdk: this, token });
  });
  t.mock.method(HamsaVoiceAgent.prototype, 'end', function () { this.emit('callEnded'); this.emit('closed'); });
  t.mock.method(HamsaVoiceAgent.prototype, 'setMicMuted', function (value) { this.mutedByTest = value; });

  const gateway = createGateway(new URL('https://gateway.example.test/'), request => {
    assert.deepEqual(request, { kind: 'realtime', provider: 'hamsa' });
    return { Authorization: 'Bearer gateway-credential' };
  }, async (url, init) => {
    progress.push('gateway');
    assert.equal(url, `https://gateway.example.test/api/realtime/token/${model}`);
    assert.equal(init.cache, 'no-store');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(init.body), { sessionConfig: { providerOptions: { hamsa: {} } } });
    const token = `ct_fixture_${requests.length + 1}`;
    requests.push(token);
    return Response.json(ticket(token));
  });
  const events = { publish: message => final.push(message), failure: error => failures.push(error), closed: () => closed++ };
  const run = () => startHamsaVoice(gateway, model, new AbortController().signal, events, text => previews.push(text));
  const voice = await run();
  const { sdk } = calls[0];
  assert.deepEqual(progress, ['mic', 'released', 'sdk', 'gateway']);
  sdk.emit('messageReceived', { id: '1', role: 'user', text: 'Hel', isFinal: false });
  assert.equal(previews.at(-1), 'Hel');
  assert.equal(final.length, 0);
  sdk.emit('messageReceived', { id: '1', role: 'user', text: 'Hello', isFinal: true });
  sdk.emit('messageReceived', { id: '1', role: 'user', text: 'Hello', isFinal: true });
  sdk.emit('messageReceived', { id: '1', role: 'agent', text: 'Welcome', isFinal: true });
  assert.deepEqual(final.map(line => [line.role, line.parts[0].text]), [['user', 'Hello'], ['assistant', 'Welcome']]);
  assert.equal(previews.at(-1), '');
  assert.ok(!JSON.stringify(final).includes(calls[0].token));
  voice.setMuted(true);
  assert.equal(sdk.mutedByTest, true);
  sdk.emit('callEnded');
  sdk.emit('callEnded');
  sdk.emit('closed');
  assert.equal(closed, 1);
  assert.equal(sdk.listenerCount('messageReceived'), 0);
  const next = await run();
  next.stop(); next.stop();
  assert.deepEqual(calls.map(call => call.token), requests);
  assert.equal(new Set(requests).size, 2);
  assert.equal(HamsaVoiceAgent.prototype.end.mock.callCount(), 1);
  assert.equal(closed, 2);
  assert.deepEqual(failures, []);
});

test('microphone denial does not mint a token and invalid SDK startup ends the call', async t => {
  let denied = true;
  microphone(t, async () => {
    if (denied) throw new DOMException('Mic denied', 'NotAllowedError');
    return { getTracks: () => [] };
  });
  t.mock.method(HamsaVoiceAgent.prototype, 'start', async function ({ callToken }) {
    await callToken();
    this.emit('error', new HamsaApiError('private token detail', 'CallTokenInvalid'));
  });
  t.mock.method(HamsaVoiceAgent.prototype, 'end', function () { this.emit('callEnded'); });
  const failures = [];
  let requests = 0;
  const gateway = { async providerVoiceCredential() { requests++; return { provider: 'hamsa', token: 'ct_test' }; } };
  const events = { publish: () => assert.fail('Unexpected transcript'), closed: () => assert.fail('Unexpected close'),
    failure: error => failures.push(error) };
  const run = () => startHamsaVoice(gateway, model, new AbortController().signal, events, () => {});
  await assert.rejects(run(), { name: 'NotAllowedError' });
  assert.equal(requests, 0);
  denied = false;
  await assert.rejects(run(), /expired or was already used/);
  assert.equal(requests, 1);
  assert.ok(HamsaVoiceAgent.prototype.end.mock.callCount() > 0);
  assert.equal(failures.length, 2);
  assert.doesNotMatch(failures[1].message, /private token detail/);
});
