import assert from 'node:assert/strict';
import test from 'node:test';
import { streamRealtimeSpeech, supportsRealtimeSpeech } from '../packages/gateway/src/realtimeSpeech.ts';
import { defaultSpeechPreferences, resolveSpeechRoute, speechOptionsForModel } from '../packages/chat/src/speechPreferences.ts';
import { readTranscript, transcriptionBody } from '../packages/gateway/src/transcriptions.ts';

const url = 'wss://api.readaloudai.org/tts';
const lease = () => ({ url, token: 'one+use&value', expiresAt: Math.floor(Date.now() / 1000) + 60 });
const model = { id: 'readaloudai/live/aria', provider: 'readaloudai', type: 'speech', tags: ['voice', 'realtime'] };
const speech = { model: model.id, text: 'Speak this.', voice: 'other', speed: 1.2,
  providerOptions: { readaloudai: { format: 'pcm_8000', first_chunk_split: false } } };

function mockSocket(t) {
  const sockets = [];
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    sent = [];
    constructor(target) { assert.equal(String(target), `${url}?token=one%2Buse%26value`); sockets.push(this); }
    send(frame) { this.sent.push(JSON.parse(frame)); }
    close() { this.closed = true; }
    event(frame) { this.onmessage({ data: JSON.stringify(frame) }); }
    pcm(length) { this.onmessage({ data: new ArrayBuffer(length) }); }
  };
  return sockets;
}

test('ReadAloud speech routes keep HTTP available and reject untrusted or expired broker leases', async t => {
  const sockets = mockSocket(t);
  assert.ok(supportsRealtimeSpeech(model));
  assert.ok(supportsRealtimeSpeech({ ...model, id: 'readaloudai/studio' }));
  assert.equal(supportsRealtimeSpeech({ ...model, id: 'moses/tts' }), false);
  assert.equal(resolveSpeechRoute(undefined, model), 'websocket');
  assert.equal(resolveSpeechRoute('/api/speech', model), '/api/speech');
  const settings = { ...defaultSpeechPreferences, providers: speech.providerOptions };
  assert.deepEqual(speechOptionsForModel('websocket', model.id, settings).providerOptions, speech.providerOptions);
  assert.equal(speechOptionsForModel('websocket', 'readaloudai/studio', settings).providerOptions, undefined);
  assert.equal(speechOptionsForModel('/api/speech', model.id, settings).providerOptions, undefined);
  for (const patch of [{ url: `${url}?token=wrong` }, { url: 'wss://api.readaloudai.org.invalid/tts' }, { url: 'wss://api.readaloudai.org@invalid.test/tts' },
    { url: 'ws://api.readaloudai.org/tts' }, { token: 'rtts_not_ephemeral' }, { expiresAt: 1 }])
    await assert.rejects(streamRealtimeSpeech(speech, async () => ({ ...lease(), ...patch }), new AbortController().signal), /invalid or expired/);
  assert.equal(sockets.length, 0);
});

test('ReadAloud reuses PCM playback, preserves chunk order, and sends stop on interruption', async t => {
  const sockets = mockSocket(t);
  const pcm = [];
  const controller = new AbortController();
  let mints = 0;
  const mint = async (_signal, session, options) => { assert.equal(session, undefined); assert.equal(options, undefined); mints++; return lease(); };
  const result = streamRealtimeSpeech(speech, mint, controller.signal, (bytes, rate) => pcm.push([bytes.length, rate]));
  await Promise.resolve();
  const [socket] = sockets;
  socket.onopen();
  assert.deepEqual(socket.sent, [{ type: 'synthesize', text: speech.text, voice: 'aria', speed: 1.2, format: 'pcm_8000', first_chunk_split: false }]);
  for (const length of [160, 320]) {
    socket.event({ type: 'chunk_meta', format: 'pcm_8000', sample_rate: 8000 });
    socket.pcm(length);
  }
  socket.event({ type: 'done' });
  const wav = await result;
  assert.equal(wav.audio.size, 44 + 480);
  assert.deepEqual(pcm, [[160, 8000], [320, 8000]]);
  const interrupted = streamRealtimeSpeech({ model: 'readaloudai/studio', text: speech.text }, mint, controller.signal);
  await Promise.resolve();
  const studio = sockets[1];
  studio.onopen();
  assert.deepEqual(studio.sent, [{ type: 'synthesize', text: speech.text, voice: 'default', speed: 1 }]);
  controller.abort();
  await assert.rejects(interrupted, { name: 'AbortError' });
  assert.deepEqual(studio.sent.at(-1), { type: 'stop' });
  assert.ok(studio.closed);
  assert.equal(mints, 2);
});

test('ReadAloud rejects binary audio without its metadata and completion with a missing binary frame', async t => {
  const sockets = mockSocket(t);
  for (const event of [socket => socket.pcm(160), socket => {
    socket.event({ type: 'chunk_meta', format: 'pcm_8000', sample_rate: 8000 });
    socket.event({ type: 'done' });
  }]) {
    const stream = streamRealtimeSpeech(speech, async () => lease(), new AbortController().signal);
    await Promise.resolve();
    const socket = sockets.at(-1);
    socket.onopen();
    event(socket);
    await assert.rejects(stream, /invalid|incomplete/i);
    assert.ok(socket.closed);
  }
});

test('ReadAloud sends repeated native keyterms and preserves speaker metadata on batch results', async () => {
  const model = 'readaloudai/speech-to-text';
  const file = new File([new Uint8Array([1, 2, 3])], 'test.wav', { type: 'audio/wav' });
  const { body } = await transcriptionBody('/v1/audio/transcriptions', model, file, { providerOptions: { readaloudai: { keyterm: ['one', 'two'] } } });
  assert.deepEqual(body.getAll('keyterm'), ['one', 'two']);
  const readaloudai = { text: 'Hi', words: [{ word: 'Hi', start: 0, end: 1, speaker: 0 }],
    speakers: { count: 1, utterances: [{ text: 'Hi', start: 0, end: 1, speaker: 0 }] } };
  const result = readTranscript({ text: 'Hi', providerMetadata: { readaloudai } }, false, model);
  assert.equal(result.segments[0].speaker, '0');
  assert.deepEqual(result.providerMetadata.readaloudai, readaloudai);
});
