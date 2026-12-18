import assert from 'node:assert/strict';
import test from 'node:test';
import { readLiveTranscriptionCredential, supportsFileTranscription } from '../packages/gateway/src/transcriptions.ts';
import { BreadTranscriptionState, runBreadTranscription } from '../packages/chat/src/breadTranscription.ts';

const model = 'breadtts/bread-stt-1';
const url = 'wss://api.breadtts.com/v1/audio/transcriptions/stream';
const lease = () => ({ url, token: 'rt_fixture', expiresAt: Math.floor(Date.now() / 1000) + 60 });
const session = { type: 'session', session_id: 'sess_fixture' };
const ready = (position) => ({ type: 'ready', seq: 1, resume_token: 'rs_fixture',
  ...(position === undefined ? {} : { resumed: true, mic_position: position }) });
const final = (seq, start_ms, end_ms, text) => ({ type: 'final', seq, start_ms, end_ms, text });

test('BreadTTS uses a short-lived token only on the documented WebSocket origin', () => {
  assert.equal(readLiveTranscriptionCredential(model, lease()).secret, 'rt_fixture');
  for (const bad of [{ url: `${url}?token=secret` }, { url: url.replace('api.breadtts.com', 'example.org') },
    { token: 'sk_live_key' }, { expiresAt: 1 }]) assert.throws(() => readLiveTranscriptionCredential(model, { ...lease(), ...bad }));
  const catalog = { id: model, type: 'transcription', tags: ['realtime', 'transcription-file'] };
  assert.equal(supportsFileTranscription('/v1/audio/transcriptions', catalog), true);
  assert.equal(supportsFileTranscription('/api/transcriptions/stream', catalog), false);
});

test('final sentences wait for speech_ended; reconnect cannot repeat an already delivered turn', () => {
  const turns = [], previews = [];
  const state = new BreadTranscriptionState(() => {}, { turn: t => turns.push(t), preview: t => previews.push(t) });
  const send = () => { state.capture(new ArrayBuffer(3200)); state.sent = state.captured; };
  state.connect(false); state.receive(session, false, false); state.receive(ready(), false, false);
  send(); send();
  state.receive(final(2, 0, 100, 'First.'), false, false);
  assert.deepEqual(turns, []);
  state.connect(true); state.receive(session, true, false); state.receive(ready(3200), true, false);
  assert.deepEqual(state.frames.map(frame => frame.start), [1600]);
  state.sent = state.captured;
  state.receive(final(2, 0, 100, 'First.'), true, false);
  state.receive(final(3, 200, 300, 'Second.'), true, false);
  state.receive({ type: 'speech_ended', seq: 4 }, true, false);
  state.receive({ type: 'speech_ended', seq: 5 }, true, false);
  assert.deepEqual(turns, ['First. Second.']);
  state.connect(true); state.receive(session, true, false); state.receive(ready(4800), true, false);
  assert.deepEqual(state.frames, []);
  state.receive(final(2, 200, 300, 'Second.'), true, false);
  state.receive({ type: 'speech_ended', seq: 3 }, true, false);
  send(); state.receive(final(4, 300, 400, 'Second.'), true, false);
  state.receive({ type: 'speech_ended', seq: 5 }, true, false);
  assert.deepEqual(turns, ['First. Second.', 'Second.']);
});

test('a dropped browser socket replays unconfirmed audio, uses the refreshed credential, and finalizes after stop', async () => {
  const sockets = [], updates = [], stopped = new AbortController();
  const original = globalThis.WebSocket;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    sent = [];
    constructor(target, protocols) { this.target = target; this.protocols = protocols; sockets.push(this); }
    send(data) { this.sent.push(data); }
    close() { this.readyState = 3; }
    event(packet) { this.onmessage?.({ data: JSON.stringify(packet) }); }
  }
  globalThis.WebSocket = Socket;
  const next = () => new Promise(resolve => setImmediate(resolve));
  let write, listening = 0;
  try {
    const capture = runBreadTranscription({ getTracks: () => [] }, readLiveTranscriptionCredential(model, lease()), 'prefer_en',
      { signal: new AbortController().signal, stop: stopped.signal, ready: () => listening++, update: (transcript, partial) => updates.push({ transcript, partial }) },
      undefined, async (_stream, rate, _signal, _setup, callback) => {
        assert.equal(rate, 16000); write = callback;
        return { flush: async () => {}, close: () => {} };
      });
    const first = sockets[0];
    assert.deepEqual(first.protocols, ['bread-stt', 'rt_fixture']);
    first.event(session); first.event(ready()); await next();
    const one = new ArrayBuffer(3200), two = new ArrayBuffer(3200);
    write(one); write(two);
    first.event(final(2, 0, 100, 'One.'));
    first.event({ type: 'resume_token', seq: 3, resume_token: 'rs_refreshed' });
    first.onclose({ code: 4503 }); await next();
    const second = sockets[1];
    assert.equal(second.protocols, undefined);
    assert.equal(second.target.searchParams.get('resume_token'), 'rs_refreshed');
    assert.equal(second.target.searchParams.get('language'), 'prefer_en');
    second.event(session); second.event(ready(3200));
    assert.deepEqual(second.sent, [two]);
    second.event(final(2, 0, 100, 'One.'));
    stopped.abort(); await next();
    assert.deepEqual(JSON.parse(second.sent[1]), { type: 'finalize', ack: true });
    second.event(final(3, 200, 300, 'Two.'));
    second.event({ type: 'finalized', seq: 4 }); await capture;
    assert.equal(listening, 1);
    assert.deepEqual(updates.at(-1).transcript.segments.map(s => [s.text, s.startSecond, s.endSecond]), [['One.', 0, .1], ['Two.', .1, .2]]);
    assert.equal(second.readyState, 3);
  } finally { globalThis.WebSocket = original; }
});
