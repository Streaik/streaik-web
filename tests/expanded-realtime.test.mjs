import test from 'node:test';
import assert from 'node:assert/strict';
import { readModelCatalog, realtimeProtocolForModel, supportsRealtimeSpeech } from '../packages/gateway/src/index.ts';
import { readLiveTranscriptionCredential } from '../packages/gateway/src/transcriptions.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { canTranscribeLive } from '../packages/chat/src/composerDictation.ts';
import { binaryNativeTranscription } from '../packages/chat/src/binaryNativeTranscription.ts';
import { startAgentVoiceSocket } from '../packages/chat/src/agentVoiceSocket.ts';
import { startProviderVoiceSocket } from '../packages/chat/src/providerVoiceSocket.ts';
import { chatVoiceTranscription } from '../packages/chat/src/chatVoiceModels.ts';

const expires = Math.floor(Date.now() / 1000) + 60;
const linden = 'speechmatics/linden-1';
const speechUrl = 'wss://eu.rt.speechmatics.com/v2/agent';
const pulse = 'smallestai/pulse-2';
const pulseUrl = 'wss://api.smallest.ai/waves/v1/stt/live?model=pulse-2';
const cartesia = 'cartesia/agents/agent_fixture';
const agentUrl = 'wss://api.cartesia.ai/v1/agents/websocket/agent_fixture?cartesia_version=2026-08-14';
const atoms = 'smallestai/front-desk';
const atomsUrl = 'wss://api.smallest.ai/atoms/v1/agent/connect?token=wct_fixture';
const opper = 'opperai/vendor/realtime';
const auto = 'cartesia/transcription/realtime/auto/ink-2';
const manual = 'cartesia/transcription/realtime/manual/ink-whisper';
const ticket = (url, token = 'temporary.fixture') => ({ url, token, expiresAt: expires });
const voiceTicket = (url, value = 'temporary.fixture') => ({ url, value, expires_at: expires });

test('expanded realtime discovery respects gateway type and tag, not just model name', () => {
  const rows = [[linden, 'transcription'], [pulse, 'transcription'], [auto, 'transcription'], [manual, 'transcription'],
    ['smallestai/pulse-pro', 'transcription'], [atoms, 'audio'], [cartesia, 'audio'], ['smallestai/lightning_v3.1/ava', 'speech']];
  const catalog = readModelCatalog({ data: rows.map(([id, type]) => ({ id, type, tags: ['realtime'] })) });
  const find = id => catalog.find(row => row.id === id);
  for (const [id] of rows.slice(0, 4)) {
    assert.ok(canTranscribeLive(find(id), { peer: false, socket: true }));
    assert.ok(!canTranscribeLive({ ...find(id), tags: [] }, { peer: false, socket: true }));
  }
  assert.ok(!canTranscribeLive(find('smallestai/pulse-pro'), { peer: true, socket: true }));
  assert.equal(realtimeProtocolForModel(find(atoms)), 'smallestai');
  assert.equal(realtimeProtocolForModel(find(cartesia)), 'cartesia');
  assert.equal(realtimeProtocolForModel({ ...find(cartesia), type: 'speech' }), undefined);
  assert.ok(supportsRealtimeSpeech(find('smallestai/lightning_v3.1/ava')));
});

test('expanded realtime rejects mismatched destinations and invalid or expired leases without leaking secrets', () => {
  assert.equal(readLiveTranscriptionCredential(linden, ticket(speechUrl), 'nl', 'eu').url, speechUrl);
  assert.throws(() => readLiveTranscriptionCredential(linden, ticket(speechUrl), 'nl', 'us'), /valid microphone session/);
  assert.throws(() => readLiveTranscriptionCredential(pulse, ticket(pulseUrl)), /valid microphone session/);
  assert.throws(() => readLiveTranscriptionCredential(pulse, { ...ticket(pulseUrl, 'wat_fixture'), expiresAt: 1 }), /expired/);
  for (const url of [agentUrl.replace('agent_fixture', 'agent_different'), agentUrl + '&access_token=other', agentUrl.replace('api.cartesia.ai', 'bad.example')])
    assert.throws(() => readProviderVoiceCredential('cartesia', voiceTicket(url), cartesia), error => !String(error).includes('temporary.fixture'));
  assert.throws(() => readProviderVoiceCredential('smallestai', voiceTicket(atomsUrl, 'wct_different'), atoms));
  assert.equal(new URL(readProviderVoiceCredential('smallestai', voiceTicket(atomsUrl, 'wct_fixture'), atoms).url).searchParams.get('input_audio_format'), 'pcm_16000');
});

test('parity models are discovered only in the relevant realtime surfaces', () => {
  const ids = ['deepgram/nova-2', 'deepgram/nova-3', 'deepl/voice-realtime', 'deepl/voice-realtime/translate-to/NL',
    'mistral/voxtral-mini-transcribe-realtime-3-0'];
  const models = readModelCatalog({ data: [
    ...ids.map(id => ({ id, type: 'transcription', tags: ['realtime'] })),
    ...['deepgram/aura-2-asteria-en', 'mistral/voxtral-mini-tts-3-0'].map(id => ({ id, type: 'speech', tags: ['realtime'] })),
    { id: opper, type: 'audio', tags: ['realtime'] }, { id: 'opperai/vendor/realtime-stt', type: 'transcription', tags: ['realtime'] },
  ] });
  const socket = { peer: false, socket: true };
  for (const id of ids) {
    const model = models.find(row => row.id === id);
    assert.ok(canTranscribeLive(model, socket));
    assert.equal(!!chatVoiceTranscription(models, socket, { transcription: { id } }), !id.startsWith('mistral/'));
    assert.equal(realtimeProtocolForModel(model), undefined);
  }
  assert.equal(models.filter(supportsRealtimeSpeech).length, 2);
  assert.deepEqual(models.filter(model => realtimeProtocolForModel(model)).map(model => model.id), [opper]);
  const nova = 'wss://api.deepgram.com/v1/listen?model=nova-3';
  assert.ok(readLiveTranscriptionCredential(ids[1], ticket(nova), 'nl').url.includes('&language=nl'));
  assert.throws(() => readLiveTranscriptionCredential(ids[0], ticket(nova)), /valid microphone session/);
  assert.throws(() => readLiveTranscriptionCredential(ids[2], ticket('wss://deepL.com.example/live')), /valid microphone session/);
});

test('Speechmatics setup, bounded acknowledgements and transcript drain use its native protocol', () => {
  const writes = [], updates = [];
  const send = wire => writes.push(wire);
  const adapter = binaryNativeTranscription(readLiveTranscriptionCredential(linden, ticket(speechUrl), 'nl', 'eu'), linden, 'nl', (...value) => updates.push(value));
  assert.equal(new URL(adapter.url).searchParams.get('jwt'), 'temporary.fixture');
  adapter.open(send);
  assert.equal(writes[0].transcription_config.language, 'nl');
  assert.equal(writes[0].turn_config.turn_detection_mode, 'vad');
  assert.equal(adapter.receive({ message: 'RecognitionStarted' }, send, false), 'ready');
  adapter.audio(new ArrayBuffer(4), send);
  assert.throws(() => adapter.receive({ message: 'AudioAdded', seq_no: 2 }, send, false), /acknowledgement/);
  adapter.receive({ message: 'AudioAdded', seq_no: 1 }, send, false);
  const final = { message: 'AddSegment', segment: { transcript: 'Final.' }, metadata: { start_time: 0.1, end_time: 1 } };
  adapter.receive({ ...final, message: 'AddPartialSegment', segment: { transcript: 'Draft' } }, send, false);
  assert.equal(updates.at(-1)[1], 'Draft');
  adapter.end(send);
  assert.deepEqual(writes.at(-1), { message: 'EndOfStream', last_seq_no: 1 });
  adapter.receive(final, send, true); adapter.receive(final, send, true);
  assert.equal(adapter.receive({ message: 'EndOfTranscript' }, send, true), 'done');
  assert.deepEqual(updates.at(-1)[0].segments, [{ text: 'Final.', startSecond: 0.1, endSecond: 1 }]);
  assert.equal(updates.at(-1)[1], '');
});

test('Pulse and Cartesia retain final provider text; only Ink auto commits chat turns', () => {
  const writes = [], latest = [], turns = [];
  const send = frame => writes.push(frame);
  const create = (model, url, token, language, useTurns) => binaryNativeTranscription(readLiveTranscriptionCredential(model, ticket(url, token)), model, language,
    result => latest.push(result), useTurns && { preview() {}, turn: value => turns.push(value) });
  const waves = create(pulse, pulseUrl, 'wat_fixture', 'en');
  assert.throws(() => create(pulse, pulseUrl, 'wat_fixture', 'nl'), /English only/);
  assert.equal(new URL(waves.url).searchParams.get('api_key'), 'wat_fixture');
  waves.keepalive(send); waves.end(send);
  assert.deepEqual(writes, [{ type: 'keepalive' }, { type: 'close_stream' }]);
  assert.equal(waves.receive({ type: 'transcription', transcript: 'Hello', is_last: true, is_final: true, words: [{ start: 0, end: 0.8 }] }, send, true), 'done');
  assert.equal(latest.at(-1).segments[0].endSecond, 0.8);
  const prefix = 'wss://api.cartesia.ai/stt/';
  const inquiry = create(auto, prefix + 'turns/websocket?cartesia_version=2026-08-14&model=ink-2', undefined, undefined, true);
  inquiry.receive({ type: 'turn.eager_end', transcript: 'Guess' }, send, false);
  for (let i = 0; i < 2; i++) inquiry.receive({ type: 'turn.end', turn_id: 'a', transcript: 'One complete turn' }, send, false);
  inquiry.receive({ type: 'turn.end', turn_id: 'b', transcript: 'Final tail' }, send, true);
  assert.deepEqual(turns, ['One complete turn']);
  const ink = create(manual, prefix + 'websocket?cartesia_version=2026-08-14&model=ink-whisper', undefined, 'nl');
  assert.equal(new URL(ink.url).searchParams.get('language'), 'nl');
  for (const text of ['Keep', ', punctuation.']) ink.receive({ type: 'transcript', text, is_final: true }, send, false);
  ink.end(send);
  assert.equal(ink.receive({ type: 'flush_done' }, send, true), 'done');
  assert.deepEqual(writes.slice(-2), ['finalize', 'close']);
  assert.equal(latest.at(-1).text, 'Keep, punctuation.');
});

test('agent voice sockets wait for readiness, clear queued audio and dispatch Opper tools without approval', async () => {
  for (const [provider, model, url, secret] of [['cartesia', cartesia, agentUrl, 'temporary.fixture'], ['smallestai', atoms, atomsUrl, 'wct_fixture'],
    ['opperai', opper, 'wss://unused.example', 'temporary.fixture']]) {
    const isCartesia = provider === 'cartesia';
    const isOpper = provider === 'opperai';
    const track = { enabled: true, stop() { this.stopped = true; } };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
    const original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'mediaDevices');
    Object.defineProperty(globalThis.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => stream } });
    let active;
    const played = [], rows = [], writes = [], actions = [];
    const node = () => ({ connect: other => other, disconnect() {} });
    class Socket {
      static OPEN = 1;
      constructor(destination, protocols) {
        if (isOpper) {
          assert.equal(destination, 'wss://api.opper.ai/v3/realtime');
          assert.deepEqual(protocols, ['opper-ticket.temporary.fixture']);
        }
        active = this;
        queueMicrotask(() => {
          this.readyState = 1; this.bufferedAmount = 0; this.onopen?.();
          this.receive(isCartesia ? { type: 'session_ready' } : isOpper ? { type: 'session.started', audio_format: 'pcm16', input_sample_rate: 16000, output_sample_rate: 24000 }
            : { type: 'session.created', sample_rate: 24000, output_audio_format: 'pcm_24000' });
        });
      }
      receive(value) { this.onmessage?.({ data: JSON.stringify(value) }); }
      close() { actions.push('socket closed'); }
      send(data) {
        const event = JSON.parse(data); writes.push(event);
        if (event.type === 'session.close') queueMicrotask(() => this.receive({ type: 'session.closed', reason: 'client_close' }));
      }
    }
    class Audio {
      state = 'running'; currentTime = 0; destination = node();
      audioWorklet = { addModule: async () => {} };
      resume = async () => {};
      close = async () => { this.state = 'closed'; };
      createGain = () => ({ ...node(), gain: {} });
      createMediaStreamSource = node;
      createBuffer = (_channels, length, rate) => ({ duration: length / rate, getChannelData: () => new Float32Array(length) });
      createBufferSource = () => ({ ...node(), start: () => played.push('start'), stop: () => played.push('stop') });
    }
    class Worklet { connect = node().connect; disconnect() {} port = { close() {} }; }
    const replacements = { WebSocket: Socket, AudioContext: Audio, AudioWorkletNode: Worklet };
    const originals = Object.keys(replacements).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
    for (const [name, value] of Object.entries(replacements)) Object.defineProperty(globalThis, name, { configurable: true, value });
    try {
      const controller = new AbortController();
      const gateway = { providerVoiceCredential: async () => readProviderVoiceCredential(provider, voiceTicket(url, secret), model) };
      const callbacks = { publish: row => rows.push(row), closed: () => actions.push('closed'), failure: assert.fail,
        tools() { assert.fail('OpperAI must not enter the approval-capable chat tool flow'); } };
      const calls = [];
      const voice = isOpper ? await startProviderVoiceSocket(gateway, model, { provider, tools: [{ name: 'lookup', parameters: {} }],
        execute: async call => { calls.push(call); return { value: 2 }; } }, controller.signal, callbacks)
        : await startAgentVoiceSocket(gateway, model, provider, controller.signal, callbacks, new Set());
      assert.equal(voice.sendText !== undefined, !isCartesia);
      voice.setMuted(true); assert.equal(track.enabled, false);
      if (isOpper) {
        const call = { type: 'tool.call', tool_name: 'lookup', tool_call_id: 'a', tool_arguments: '{"query":"fixture"}' };
        active.receive(call); active.receive(call);
        active.receive({ ...call, tool_call_id: 'b', tool_name: 'not_enabled' });
        await Promise.resolve();
        assert.deepEqual(calls, [{ id: 'a', name: 'lookup', input: { query: 'fixture' } }]);
        assert.deepEqual(writes.find(frame => frame.tool_call_id === 'a'), { type: 'tool.result', tool_call_id: 'a', tool_result: { value: 2 } });
        assert.equal(writes.find(frame => frame.tool_call_id === 'b').tool_result.isError, true);
        active.receive({ type: 'audio.delta', audio: 'AQI=' });
        active.receive({ type: 'speech.started' });
        active.receive({ type: 'audio.delta', audio: 'AQI=' });
        assert.deepEqual(played, ['start', 'stop']);
        active.receive({ type: 'text.delta', delta: 'Done' }); active.receive({ type: 'response.completed' });
        assert.equal(rows.at(-1).parts[0].text, 'Done');
        voice.stop(); assert.ok(track.stopped);
        assert.equal(writes[0].type, 'session.start');
        assert.deepEqual(actions, ['socket closed', 'closed']);
        continue;
      }
      active.receive({ type: isCartesia ? 'audio_output' : 'output_audio.delta', audio: 'AQI=' });
      active.receive({ type: isCartesia ? 'audio_output_clear' : 'interruption' });
      assert.deepEqual(played, ['start', 'stop']);
      const final = isCartesia ? { type: 'turn_ended', turn: 1, role: 'agent', text: 'Done' }
        : { type: 'transcript', role: 'assistant', item_id: '1', text: 'Done' };
      active.receive(final); active.receive(final);
      assert.deepEqual(rows.map(row => row.parts[0].text), ['Done']);
      assert.equal(rows[0].role, 'assistant');
      voice.stop(); await Promise.resolve();
      assert.equal(writes[0].type, isCartesia ? 'session_create' : 'session.close');
      assert.deepEqual(actions, ['socket closed', 'closed']);
      assert.ok(track.stopped);
    } finally {
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
      }
      if (original) Object.defineProperty(globalThis.navigator, 'mediaDevices', original); else delete globalThis.navigator.mediaDevices;
    }
  }
});
