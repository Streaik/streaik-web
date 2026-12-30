import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { readProviderVoiceCredential, providerVoiceForModel } from '../packages/gateway/src/providerVoice.ts';
import { startRetellVoice } from '../packages/chat/src/retellVoice.ts';

const model = 'retellai/voice/agent_v';
const payload = { url: 'https://api.retellai.com', token: 'join', expiresAt: Math.floor(Date.now() / 1000) + 60,
  providerMetadata: { retellai: { call_id: 'call_v', transport: 'gateway', ice_servers: [{ urls: 'stun:example.org' }] } } };
const read = data => readProviderVoiceCredential('retellai', data, model);
const gateway = { providerVoiceCredential: async () => read(payload) };

test('only Retell voice models accept current, origin-bound v3 credentials', () => {
  assert.equal(providerVoiceForModel(model), 'retellai');
  assert.equal(providerVoiceForModel('retellai/chat/agent_v'), undefined);
  for (const bad of [{ url: 'https://wrong.example.org' }, { expiresAt: 1 }, { providerMetadata: {} }, { token: '' }])
    assert.throws(() => read({ ...payload, ...bad }));
});

test('Web joins with ephemeral details only and stops once on local disconnect', async () => {
  const seen = [];
  const sdk = Object.assign(new EventEmitter(), { startCall: async config => seen.push(config), stopCall: () => seen.push('stop'),
    mute: () => seen.push('mute'), unmute: () => seen.push('unmute') });
  const controller = new AbortController();
  const call = await startRetellVoice(gateway, model, controller.signal, { closed: () => seen.push('closed') }, () => sdk);
  call.setMuted(true); call.setMuted(false); controller.abort(); call.stop(); sdk.emit('call_ended');
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), [{ callId: 'call_v', accessToken: 'join', transport: 'gateway',
    iceServers: [{ urls: 'stun:example.org' }] }, 'mute', 'unmute', 'stop', 'closed']);
});

test('remote disconnect closes the UI session without another call or exposing SDK errors', async () => {
  const sdk = Object.assign(new EventEmitter(), { startCall: async () => {}, stopCall: assert.fail });
  let closed = 0;
  await startRetellVoice(gateway, model, new AbortController().signal, { closed: () => closed++, failure: assert.fail }, () => sdk);
  sdk.emit('call_ended'); sdk.emit('error', new Error('late'));
  assert.equal(closed, 1);
});

test('cancellation during an SDK start releases a late microphone connection', async () => {
  const ready = Promise.withResolvers(), callStarted = Promise.withResolvers();
  let stopped = 0;
  const sdk = Object.assign(new EventEmitter(), { startCall() { callStarted.resolve(); return ready.promise; }, stopCall() { stopped++; } });
  const controller = new AbortController();
  const start = startRetellVoice(gateway, model, controller.signal, { closed() {}, failure: assert.fail }, () => sdk);
  await callStarted.promise;
  controller.abort();
  await assert.rejects(start, { name: 'AbortError' });
  assert.equal(stopped, 1);
  ready.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, 2);
});
