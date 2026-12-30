import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { isLiveTranscriptionModel, readLiveTranscriptionCredential } from '../packages/gateway/src/transcriptions.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { nativeTranscriptionProtocol } from '../packages/chat/src/nativeSocketTranscription.ts';
import { chatVoiceTranscription, transcriptionVoiceOptions } from '../packages/chat/src/chatVoiceModels.ts';
import { startSuperAgentsVoice } from '../packages/chat/src/superAgentsVoice.ts';

const id = 'vatistech/vatis_ro_v9_realtime';
const url = 'wss://api.eu.vatis.tech/v1/speech-to-text/realtime?model_id=vatis_ro_v9_realtime';
const expiresAt = Math.floor(Date.now() / 1000) + 600;
const ticket = { url, token: 'vatis_tk_fixture', expiresAt };
const ready = { type: 'session.started', model_id: id.split('/')[1], config: { commit: 'turn' } };
const final = (segment_id, text, end_reason) => ({ type: 'final', text, segment_id, start: 0.1, end: 1, end_reason });

test('Vatis uses a fresh broker ticket and Romanian native turn detection in Custom Chat', async () => {
  const selected = { id, type: 'transcription', providerMetadata: { vatistech: { turn_sensitivity: 0 } } };
  const chosen = chatVoiceTranscription([{ ...selected, tags: ['realtime'] }], { socket: true }, { transcription: selected });
  assert.equal(chosen.id, id);
  const options = transcriptionVoiceOptions(chosen, { turn_sensitivity: 0.9, vad_silence_s: 2, store: true });
  let count = 0;
  const gateway = createGateway(new URL('https://gateway.test/'), () => ({}), async (endpoint, init) => {
    assert.equal(endpoint, `https://gateway.test/api/realtime/token/${id}`);
    assert.equal(init.cache, 'no-store');
    assert.deepEqual(JSON.parse(init.body), {});
    return Response.json({ ...ticket, token: ticket.token + ++count });
  });
  const credential = () => gateway.liveTranscriptionCredential(id, options, new AbortController().signal);
  const first = await credential();
  assert.notEqual(first.secret, (await credential()).secret);
  const turns = [], preview = [], sent = [];
  const protocol = nativeTranscriptionProtocol(first, id, undefined, { turns: { turn: t => turns.push(t), preview: t => preview.push(t) } }, options.native);
  const query = new URL(protocol.url).searchParams;
  for (const [k, v] of Object.entries({ commit: 'turn', turn_sensitivity: '0', vad_silence_s: '2', encoding: 'pcm_s16le', sample_rate: '16000',
    store: 'false', improve_model: 'false', token: first.secret })) assert.equal(query.get(k), v);
  assert.equal(protocol.frameSamples, 1600);
  const send = frame => sent.push(frame);
  assert.throws(() => protocol.audio(new ArrayBuffer(3200), send));
  const receive = (packet, stopping = false) => protocol.receive(packet, send, stopping);
  assert.equal(receive(ready), 'ready');
  protocol.audio(new ArrayBuffer(3200), send);
  assert.equal(sent[0].byteLength, 3200);
  assert.throws(() => protocol.audio(new ArrayBuffer(32002), send));
  protocol.keepalive(send);
  receive({ type: 'partial', segment_id: 1, text: 'draft' });
  assert.equal(preview.at(-1), 'draft');
  receive(final(1, 'A', 'commit'));
  receive(final(2, ' ', 'turn'));
  assert.deepEqual(turns, []);
  receive(final(3, 'B', 'turn'));
  receive(final(3, 'B', 'turn'));
  receive({ type: 'final.speakers', segment_id: 3, speaker: 'speaker_0' });
  receive(final(4, 'C', 'pause'));
  receive(final(5, 'tail', 'end'));
  protocol.end(send);
  receive(final(6, 'late', 'pause'), true);
  assert.equal(receive({ type: 'session.ended', duration_s: 2 }, true), 'done');
  assert.deepEqual(turns, ['A B', 'C']);
  assert.deepEqual(sent.slice(1), [{ type: 'ping' }, { type: 'end' }]);
});

test('Vatis speaker updates change only speaker labels and preserve the current partial', () => {
  let latest, partial;
  const create = options => nativeTranscriptionProtocol(readLiveTranscriptionCredential(id, ticket), id, undefined,
    { update: (result, draft) => { latest = result; partial = draft; } }, options);
  for (const bad of [{ url: 'wss://example.test' }, { token: 'vatis_sk_fixture' }, { expiresAt: 1 }])
    assert.throws(() => readLiveTranscriptionCredential(id, { ...ticket, ...bad }));
  assert.throws(() => create({ commit: 'turn', turn_sensitivity: 1.1 }));
  assert.throws(() => create({ speaker_updates: true }));
  assert.equal(new URL(create({ commit: 'vad', turn_sensitivity: 1 }).url).searchParams.has('turn_sensitivity'), false);
  const protocol = create({ commit: 'turn', timestamps: true, diarize: true, speaker_updates: true });
  assert.equal(new URL(protocol.url).searchParams.get('turn_sensitivity'), '0.5');
  const receive = packet => protocol.receive(packet, () => {}, false);
  receive(ready);
  receive({ ...final(1, 'Hi', 'turn'), words: [{ text: 'Hi', start: 0.1, confidence: 0.7 }] });
  receive({ type: 'partial', segment_id: 2, text: 'new' });
  receive({ type: 'final.speakers', segment_id: 1, speaker: 'speaker_0', words: [{ text: 'wrong', start: 99, speaker: 'speaker_0' }] });
  assert.equal(partial, 'new');
  assert.equal(latest.text, 'Hi');
  assert.equal(latest.segments[0].speaker, 'speaker_0');
  assert.deepEqual(latest.words, [{ text: 'Hi', start: 0.1, confidence: 0.7, speaker: 'speaker_0' }]);
});

test('Super Agents connects only to the signed agent URL, negotiates PCM and processes native frames', async t => {
  const model = 'superagentslabs/agents/agent_a';
  const endpoint = 'wss://api.superagentslabs.co/v1/convai/conversation';
  const signed = endpoint + '?agent_id=agent_a&signature=fixture%2Btest';
  const lease = { url: endpoint, token: signed, expiresAt };
  assert.equal(isLiveTranscriptionModel('superagentslabs/scribe_v2_realtime', true), false);
  assert.equal(realtimeProtocolForModel({ id: model, type: 'audio', tags: ['realtime', 'agent'] }), 'superagentslabs');
  for (const bad of [{ token: signed.replace('agent_a', 'agent_b') }, { token: signed.replace('api.', 'other.') }, { expiresAt: 1 }])
    assert.throws(() => readProviderVoiceCredential('superagentslabs', { ...lease, ...bad }, model));
  const replace = (key, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  };
  const sent = [], rows = [];
  let ws, mic, stopped = false;
  const node = { connect: x => x, disconnect() {} };
  replace('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
  replace('AudioContext', class {
    state = 'running'; currentTime = 0; destination = {}; audioWorklet = { async addModule() {} };
    async resume() {} async close() {} createMediaStreamSource() { return node; } createGain() { return { ...node, gain: {} }; }
    createBuffer(_, length, rate) { assert.equal(rate, 16000); return { duration: length / rate, getChannelData: () => new Float32Array(length) }; }
    createBufferSource() { return { ...node, start() {}, stop() { stopped = true; } }; }
  });
  replace('AudioWorkletNode', class { port = { close() {} }; connect = node.connect; disconnect() {} constructor() { mic = this.port; } });
  replace('WebSocket', class {
    static OPEN = 1; readyState = 1; bufferedAmount = 0;
    constructor(url) { assert.equal(url, signed); ws = this; queueMicrotask(() => { this.onopen(); this.push({ type: 'conversation_initiation_metadata', conversation_initiation_metadata_event: { conversation_id: 'test' } }); }); }
    send(frame) { sent.push(JSON.parse(frame)); } close() {} push(frame) { this.onmessage({ data: JSON.stringify(frame) }); }
  });
  const gateway = createGateway(new URL('https://gateway.test/'), () => ({}), async url => {
    assert.equal(url, `https://gateway.test/api/realtime/token/${model}`);
    return Response.json(lease);
  });
  const session = await startSuperAgentsVoice(gateway, model, new AbortController().signal, { publish: m => rows.push(m), failure: assert.fail, closed() {} });
  assert.equal(sent[0].conversation_config_override.tts.agent_output_audio_format, 'pcm_16000');
  mic.onmessage({ data: new ArrayBuffer(3200) });
  assert.equal(Buffer.from(sent[1].user_audio_chunk, 'base64').length, 3200);
  ws.push({ type: 'audio', audio_event: { audio_base_64: 'AAA=' } });
  ws.push({ type: 'interruption' });
  assert.equal(stopped, true);
  ws.push({ type: 'ping', ping_event: { event_id: 1 } });
  assert.deepEqual(sent.at(-1), { type: 'pong', event_id: 1 });
  ws.push({ type: 'user_transcript', user_transcription_event: { user_transcript: 'Hi' } });
  ws.push({ type: 'agent_response', agent_response_event: { agent_response: 'Hello' } });
  assert.deepEqual(rows.map(x => x.parts[0].text), ['Hi', 'Hello']);
  assert.ok(!JSON.stringify(rows).includes('signature'));
  ws.push({ type: 'conversation_ended' });
  session.stop();
});
