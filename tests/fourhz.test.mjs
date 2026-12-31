import test from 'node:test';
import assert from 'node:assert/strict';
import { chatVoiceSpeech, chatVoiceTranscription, transcriptionVoiceOptions } from '../packages/chat/src/chatVoiceModels.ts';
import { readLiveTranscriptionCredential } from '../packages/gateway/src/transcriptions.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { fourHzTranscript } from '../packages/chat/src/fourHzTranscript.ts';
import { amphionConfig, startAmphion } from '../packages/chat/src/amphionVoice.ts';
import { runMicrophone } from '../packages/chat/src/liveTranscription.ts';
import { managedSessionReference } from '../packages/gateway/src/managedAgentHistory.ts';

test('Omnara steering uses the current active receipt only', () => {
  const model = 'omnara/agent/org_a/proj_a/aprf_a';
  const part = { type: 'dynamic-tool', toolName: 'omnara_session', providerExecuted: true, toolCallId: 'omnara-session-test',
    state: 'output-available', output: { active: true, receipt: 'protected' } };
  const message = { role: 'assistant', metadata: { model }, parts: [part] };
  assert.equal(managedSessionReference([message], model), 'protected');
  assert.equal(managedSessionReference([message, { role: 'user' }], model), undefined);
  part.output.active = false;
  assert.equal(managedSessionReference([message], model), undefined);
});

function audioFixture(t, samples) {
  function replace(key, value) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => saved ? Object.defineProperty(globalThis, key, saved) : delete globalThis[key]);
  }
  const node = () => ({ connect: next => next, disconnect() {} });
  let port, source;
  replace('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
  replace('AudioContext', class {
    constructor({ sampleRate } = {}) { this.sampleRate = sampleRate; if (sampleRate) assert.equal(sampleRate, 16000); }
    state = 'running'; currentTime = 0;
    async decodeAudioData() { return { duration: 0.5 }; }
    createBufferSource() { return source = { ...node(), start() {}, stop() { this.onended(); } }; }
    audioWorklet = { async addModule() {} }; createGain = () => ({ ...node(), gain: {} });
    createMediaStreamSource = node; async resume() {} async close() {}
  });
  replace('AudioWorkletNode', class {
    constructor(context, name, options) {
      assert.equal(options.processorOptions.frameSamples, samples);
      this.port = port = { close() {}, postMessage() { this.onmessage({ data: 'flushed' }); } };
    }
    connect = node().connect; disconnect() {}
  });
  return { replace, get port() { return port; }, get source() { return source; } };
}

test('4Hz waits for Begin, configures rejection, sends 500 ms PCM and drains Termination', async t => {
  const sent = [], stop = new AbortController(), audio = audioFixture(t, 8000);
  let usage;
  audio.replace('WebSocket', class extends EventTarget {
    static OPEN = 1; readyState = 1; bufferedAmount = 0;
    constructor(url, protocols) {
      super(); assert.equal(protocols, undefined);
      queueMicrotask(() => { assert.equal(audio.port, undefined); this.push({ type: 'Begin' }); });
    }
    close() {}
    push(data) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
    send(data) {
      sent.push(data instanceof ArrayBuffer ? data.byteLength : JSON.parse(data).type);
      if (sent.at(-1) === 'Terminate') this.push({ type: 'Termination', audio_duration_seconds: 0.5 });
    }
  });
  const gateway = { liveTranscriptionCredential: async () => ({ provider: 'fourhz', url: 'wss://api.fourhz.ai/v1/asr/realtime' }) };
  await runMicrophone(gateway, 'fourhz/fourhz-spectrum', { native: { reject_background_speech: false } }, {
    signal: AbortSignal.timeout(2000), stop: stop.signal, ready() { audio.port.onmessage({ data: new ArrayBuffer(16000) }); stop.abort(); },
    update() {}, usage: value => { usage = value; },
  });
  assert.deepEqual(sent, ['UpdateConfiguration', 16000, 'Terminate']);
  assert.equal(usage.usage.durationInSeconds, 0.5);
});

test('Amphion PCM handshake, per-clip playback receipts, interruption and shutdown', async t => {
  const audio = audioFixture(t, 640), sent = [];
  let ws, closed = false;
  const tick = () => new Promise(resolve => setImmediate(resolve));
  audio.replace('WebSocket', class {
    static OPEN = 1; readyState = 1; bufferedAmount = 0;
    constructor(url, protocols) { assert.equal(protocols, undefined); ws = this; queueMicrotask(() => this.onopen()); }
    send(data) { sent.push(data instanceof ArrayBuffer ? data.byteLength : JSON.parse(data)); }
    push(data) { this.onmessage({ data: data instanceof ArrayBuffer ? data : JSON.stringify(data) }); }
    close() { this.readyState = 3; }
  });
  const gateway = { providerVoiceCredential: async () => ({ provider: 'fourhz', token: 'ephemeral', engine: 'thinking', url: 'wss://api.fourhz.ai/v1/agent/realtime' }) };
  const opening = startAmphion(gateway, 'fourhz/AmphionLive-Pro/thinking', AbortSignal.timeout(3000),
    { closed() { closed = true; }, failure: assert.fail }, {}, () => {}, [], assert.fail);
  await tick();
  assert.deepEqual(sent, [{ type: 'session.authenticate', access_token: 'ephemeral' }]);
  ws.push({ type: 'hello', engine: 'thinking' });
  assert.equal(sent.at(-1).type, 'configure'); assert.equal(audio.port, undefined);
  ws.push({ type: 'configured', engine: 'thinking' });
  const session = await opening;
  audio.port.onmessage({ data: new ArrayBuffer(1280) }); assert.equal(sent.at(-1), 1280);
  for (const id of ['complete', 'interrupt']) {
    ws.push({ type: 'audio', id, generation: 1, bytes: 12 });
    ws.push(new TextEncoder().encode('RIFF0000WAVE').buffer);
    await tick();
    assert.deepEqual(sent.at(-1), { type: 'playback_started', id, generation: 1, durationMs: 500 });
    if (id === 'interrupt') ws.push({ type: 'interrupt' }); else audio.source.onended();
    await tick();
    assert.equal(sent.at(-1).type, 'played'); assert.equal(sent.at(-1).id, id);
    assert.equal(!!sent.at(-1).interrupted, id === 'interrupt');
    assert.equal(sent.filter(e => e.id === id && e.type === 'played').length, 1);
  }
  session.stop(); assert.equal(sent.at(-1).type, 'end_session');
  ws.push({ type: 'session_ended', durationMs: 1000 }); assert.equal(closed, true);
});

const expiresAt = Math.floor(Date.now() / 1000) + 60;
for (const name of ['fourhz-spectrum', 'fourhz-focus']) test(`Custom Realtime ${name} retains independent chat and speech`, () => {
  const transcription = { id: `fourhz/${name}`, type: 'transcription', tags: ['realtime'], provider: 'fourhz' };
  const speech = { id: 'deepgram/aura-2-asteria-en', type: 'speech', tags: [], provider: 'deepgram' };
  const agent = { models: [{ id: 'qualquermodelo/vendor/chat' }], transcription, speech: { model: speech } };
  const catalog = [transcription, speech];
  assert.equal(chatVoiceTranscription(catalog, { socket: true, peer: false }, agent)?.id, transcription.id);
  assert.equal(chatVoiceSpeech(catalog, agent)?.model.id, speech.id);
  const ticket = { url: `wss://api.fourhz.ai/v1/asr/realtime?speech_model=${name}`, token: 'once+', expiresAt };
  const { native } = transcriptionVoiceOptions(transcription, { fourhz_enrollment_id: 'enr_a', speaker_vad: false, keyterms_prompt: ['a','b'] });
  const get = t => readLiveTranscriptionCredential(transcription.id, t, 'en', undefined, native);
  const params = new URL(get(ticket).url).searchParams;
  assert.equal(params.get('token'), 'once+');
  assert.equal(params.get('fourhz_enrollment_id'), name === 'fourhz-focus' ? 'enr_a' : null);
  assert.equal(params.get('keyterms_prompt'), name === 'fourhz-spectrum' ? 'a,b' : null);
  assert.throws(() => get({ ...ticket, url: 'wss://untrusted.invalid/' }));
  if (name === 'fourhz-focus') assert.throws(() => readLiveTranscriptionCredential(transcription.id, ticket));
});

test('4Hz replaces snapshots and does not send enhancements or duplicate finals to chat', () => {
  const turns = [], drafts = [];
  const receive = fourHzTranscript(() => {}, { turn: value => turns.push(value), preview: value => drafts.push(value) });
  for (const [transcript, end_of_turn] of [['H',false],['Hi',false],['Hi!',true],['Hi!',true]])
    receive({ type: 'Turn', transcript, end_of_turn, turn_order: 7 });
  receive({ type: 'FourHzPostprocessing', cleaned_text: 'hello' });
  receive({ type: 'Termination', audio_duration_seconds: 4.2 });
  assert.deepEqual(drafts, ['H','Hi','']); assert.deepEqual(turns, ['Hi!']);
});

for (const engine of ['light', 'thinking']) test(`Amphion ${engine} pins the engine, resource and auth channel`, () => {
  const model = 'fourhz/AmphionLive-Pro/' + engine;
  const url = `wss://api.fourhz.ai/v1/agent/realtime?model=AmphionLive-Pro&engine=${engine}&audio=binary`;
  const lease = readProviderVoiceCredential('fourhz', { token: 'ticket', url, expiresAt }, model);
  assert.equal(lease.engine, engine); assert.equal(lease.url, url);
  assert.throws(() => readProviderVoiceCredential('fourhz', { token: 'ticket', url: url + '&token=secret', expiresAt }, model));
  const frame = amphionConfig(engine, { type: 'text', engine: 'wrong', context: 'private' }, {});
  assert.equal(frame.type, 'configure'); assert.equal(frame.engine, engine); assert.equal(frame.context, undefined);
});
