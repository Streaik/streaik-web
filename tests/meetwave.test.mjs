import test from 'node:test';
import assert from 'node:assert/strict';
import { meetWavePhrases, runMeetWave } from '../packages/chat/src/meetWaveTranscription.ts';
import { isLiveTranscriptionModel, readLiveTranscriptionCredential } from '../packages/gateway/src/transcriptions.ts';

const url = 'wss://stream.meetwave.io/v1/stream', model = 'meetwave/realtime/en';
const speech = () => new Int16Array(1600).fill(4000).buffer;
const quiet = () => new ArrayBuffer(3200);

test('MeetWave tickets are ephemeral and restricted to the native stream', () => {
  const lease = { url, token: 'mwst_fixture', expiresAt: Math.floor(Date.now() / 1000) + 60 };
  assert.equal(readLiveTranscriptionCredential(model, lease).secret, lease.token);
  for (const invalid of [{ url: url + '?token=bad' }, { token: 'mwk_long' }, { expiresAt: 1 }])
    assert.throws(() => readLiveTranscriptionCredential(model, { ...lease, ...invalid }));
  assert.equal(isLiveTranscriptionModel('meetwave/batch', true), false);
  assert.equal(isLiveTranscriptionModel('meetwave/realtime/xx', true), false);
});

test('forced phrases, partials, reconnect duplicates and stop do not submit turns', () => {
  const turns = [], stop = new AbortController();
  const session = meetWavePhrases({ stop: stop.signal, update() {} }, { preview() {}, turn: t => turns.push(t) });
  for (let i = 0; i < 200; i++) session.audio(speech());
  session.receive({ type: 'final', start: 0, end: 20, text: 'un' });
  for (let i = 0; i < 5; i++) session.audio(speech());
  const next = { start: 20, end: 20.5, text: 'done', joins_previous: true };
  session.receive({ type: 'partial', ...next });
  for (let i = 0; i < 8; i++) session.audio(quiet());
  assert.deepEqual(turns, []);
  session.receive({ type: 'final', ...next }); session.receive({ type: 'final', ...next });
  session.audio(speech());
  session.receive({ type: 'final', start: 21.3, end: 21.4, text: 'yes' });
  assert.deepEqual(turns, ['undone']);
  for (let i = 0; i < 8; i++) session.audio(quiet());
  stop.abort();
  session.receive({ type: 'final', start: 22.2, end: 23, text: 'tail' });
  assert.deepEqual(turns, ['undone', 'yes']);
});

test('MeetWave reopens with a fresh ticket, replays unacked audio and reconciles once', async t => {
  const sockets = [], stop = new AbortController(), updates = [];
  const previous = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = previous; });
  globalThis.WebSocket = class {
    static OPEN = 1; readyState = 1; bufferedAmount = 0; frames = [];
    constructor(address) { this.address = address; sockets.push(this); queueMicrotask(() => this.onopen()); }
    send(data) { this.frames.push(typeof data === 'string' ? JSON.parse(data) : data.byteLength); }
    push(data) { return this.onmessage({ data: JSON.stringify(data) }); }
    close() {}
  };
  const ready = { type: 'ready', session_id: 's', transcript_id: 'tr_abc', live: true };
  let write;
  const run = runMeetWave({}, model, {}, {
    async liveTranscriptionCredential() { return { provider: 'meetwave', url, secret: 'mwst_second' }; },
    async completedTranscription(_, id) { assert.equal(id, 'tr_abc'); return { text: 'corrected', segments: [] }; },
  }, { url, secret: 'mwst_first' }, { signal: new AbortController().signal, stop: stop.signal, ready() {}, update: x => updates.push(x.text) },
  undefined, async (_, rate, signal, setup, send) => { assert.equal(rate, 16000); write = send; return { async flush() {}, close() {} }; });
  await new Promise(setImmediate);
  const [first] = sockets;
  assert.equal(first.frames[0].encoding, 'pcm_s16le');
  await first.push(ready);
  write(speech()); write(speech());
  await first.push({ type: 'ack', audio_s: 0.1 });
  await first.push({ type: 'final', text: 'one', start: 0, end: 0.1 });
  first.onclose({ code: 1006 });
  await new Promise(setImmediate);
  const second = sockets[1];
  assert.equal(second.address, url + '?token=mwst_second');
  assert.deepEqual(second.frames[0].resume, { session_id: 's', from_s: 0.1, last_final_end: 0.1 });
  await second.push({ ...ready, resumed_from_s: 0.1 });
  assert.deepEqual(second.frames.slice(1), [3200]);
  stop.abort(); await new Promise(setImmediate);
  assert.deepEqual(second.frames.at(-1), { type: 'stop' });
  await second.push({ type: 'stopped', status: 'processing', transcript_id: 'tr_abc', audio_s: 0.2 });
  await run;
  assert.deepEqual(updates, ['one', 'corrected']);
});
