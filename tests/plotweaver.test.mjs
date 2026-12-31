import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeTranscriptionProtocol } from '../packages/chat/src/nativeSocketTranscription.ts';
import { readSpeech } from '../packages/gateway/src/speech.ts';
import { isLiveTranscriptionModel, readLiveTranscriptionCredential } from '../packages/gateway/src/transcriptions.ts';

const model = 'plotweaver/storm-asr-2.0';
const url = 'wss://api.plotweaver.app/v1/transcriptions/stream';
const ticket = { url, token: 'pw_tmp_abc.def', expiresAt: Math.floor(Date.now() / 1000) + 60 };

test('PlotWeaver PCM is saved as 24 kHz mono WAV on both streaming routes', async () => {
  for (const native of [true, false]) {
    const response = new Response(native ? new Uint8Array([1, 2, 3, 4]) :
      'data: {"type":"audio","audio":"AQIDBA==","audioFormat":{"type":"pcm","rate":24000}}\n\ndata: {"type":"finish"}\n\n',
      { headers: { 'content-type': native ? 'audio/pcm' : 'text/event-stream' } });
    const clip = await readSpeech(native ? '/v1/audio/speech' : '/api/speech/stream', response,
      { model: 'plotweaver/storm-gust', text: 'Hello', streamFormat: 'audio' });
    const view = new DataView(await clip.audio.arrayBuffer());
    assert.equal(view.getUint32(24, true), 24000);
    assert.equal(view.getUint16(22, true), 1);
    assert.equal(view.getUint16(34, true), 16);
    assert.equal(view.byteLength, 48);
  }
});

test('PlotWeaver only accepts brokered credentials for the fixed ASR 2 socket', () => {
  assert.ok(isLiveTranscriptionModel(model));
  assert.equal(isLiveTranscriptionModel('plotweaver/storm-asr-3.0', true), false);
  for (const invalid of [{ url: url + '?query' }, { token: 'pw_prod_key' }, { expiresAt: 1 }, { expiresAt: ticket.expiresAt + 500 }])
    assert.throws(() => readLiveTranscriptionCredential(model, { ...ticket, ...invalid }));
});

test('PlotWeaver sends raw audio and scoped configuration, replaces drafts and retains multiple final utterances', () => {
  const updates = [], frames = [], send = frame => frames.push(frame);
  const protocol = nativeTranscriptionProtocol(readLiveTranscriptionCredential(model, ticket), model, 'yo',
    { update: (result, partial) => updates.push({ result, partial }) },
    { keyterms: ['Streaik'], format: 'smart', endpoint_ms: 450, api_key: 'not-sent' });
  const target = new URL(protocol.url);
  assert.deepEqual(Object.fromEntries(target.searchParams), { api_key: ticket.token, language: 'yo', sample_rate: '16000', encoding: 'pcm_s16le', endpoint_ms: '450' });
  protocol.open(send);
  const bytes = new ArrayBuffer(protocol.frameSamples * 2);
  protocol.audio(bytes, send);
  assert.deepEqual(frames, [{ event: 'configure', keyterms: ['Streaik'], format: 'smart', domain: undefined }, bytes]);
  const receive = (event, stopping = false) => protocol.receive({ utterance_id: 1, ...event }, send, stopping);
  receive({ event: 'speech_started' });
  receive({ event: 'partial', text: 'He' });
  receive({ event: 'heartbeat' });
  receive({ event: 'partial', text: 'Hello' });
  assert.equal(updates.at(-1).partial, 'Hello');
  receive({ event: 'final', text: 'Hello', start_s: 0, end_s: 1, language: 'yo', languages: ['yo', 'en'] });
  receive({ event: 'final', text: 'duplicate' });
  assert.equal(updates.at(-1).result.providerMetadata.gateway, undefined);
  protocol.end(send);
  assert.deepEqual(frames.at(-1), { event: 'end' });
  receive({ event: 'final', utterance_id: 2, text: 'world', start_s: 1, end_s: 2 }, true);
  assert.equal(receive({ event: 'closed', audio_seconds: 3.2 }, true), 'done');
  const { result } = updates.at(-1);
  assert.equal(result.text, 'Hello world');
  assert.equal(result.segments.length, 2);
  assert.deepEqual(result.providerMetadata.plotweaver.utterances[0].languages, ['yo', 'en']);
  assert.equal(result.realtimeUsage.totalAudioMs, 3200);
  assert.ok(Math.abs(result.providerMetadata.gateway.cost - 0.00016) < 1e-12);
  assert.ok(!JSON.stringify(updates).includes(ticket.token));
  assert.throws(() => receive({ event: 'error', retry_after_s: 5, detail: ticket.token }), /retry after 5s/);
});
