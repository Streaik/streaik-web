import test from 'node:test';
import assert from 'node:assert/strict';
import { readModelCatalog, realtimeProtocolForModel, supportsRealtimeSpeech, isLiveTranscriptionModel } from '../packages/gateway/src/index.ts';
import { readProviderVoiceCredential } from '../packages/gateway/src/providerVoice.ts';
import { readLiveTranscriptionCredential } from '../packages/gateway/src/transcriptions.ts';
import { nativeTranscriptionProtocol } from '../packages/chat/src/nativeSocketTranscription.ts';
import { startFishAudioVoice } from '../packages/chat/src/fishAudioVoice.ts';
import { palabraTranslationTask } from '../packages/chat/src/providerVoiceSocket.ts';

const expiry = 3_000_000_000;
const ticket = { value: 'short-ticket', expires_at: expiry };
const socketTicket = { token: ticket.value, expiresAt: expiry };
const deepLUrl = 'wss://voice.deepl.com/live?route=1';
const asrUrl = 'wss://stream.palabra.ai/asr/v1/speech-to-text/stream';

test('canonical realtime tags route only matching catalog capabilities', () => {
  const ids = ['deepl/voice-realtime/translate-to/NL', 'palabraai/stt', 'palabraai/tts', 'palabraai/s2s',
    'opperai/vendor/realtime', 'fishaudio/agents/demo', 'fishaudio/s2-pro', 'opperai/vendor/realtime-stt'];
  const data = ids.map((id, i) => ({ id, tags: ['realtime', 'real-time'], type: ['transcription', 'transcription', 'speech', 'audio', 'audio', 'audio', 'speech', 'transcription'][i] }));
  const models = readModelCatalog({ data });
  for (const model of models) assert.deepEqual(model.tags, ['realtime']);
  const lookup = new Map(models.map(model => [model.id, realtimeProtocolForModel(model)]));
  assert.deepEqual(ids.map(id => lookup.get(id)), [undefined, undefined, undefined, 'palabraai', 'opperai', 'fishaudio', undefined, undefined]);
  assert.deepEqual(models.filter(supportsRealtimeSpeech).map(x => x.id), ['fishaudio/s2-pro', 'palabraai/tts']);
  assert.deepEqual(ids.filter(id => isLiveTranscriptionModel(id)), ids.slice(0, 2));
});

test('ephemeral credentials are not accepted for a different provider host, mode or lifetime', () => {
  const deepl = 'deepl/voice-realtime';
  assert.equal(readLiveTranscriptionCredential(deepl, { ...socketTicket, url: deepLUrl }).url, deepLUrl);
  for (const url of ['wss://deepl.com.invalid/live', 'wss://user@voice.deepl.com', 'ws://voice.deepl.com'])
    assert.throws(() => readLiveTranscriptionCredential(deepl, { ...socketTicket, url }), /valid microphone session/);
  assert.throws(() => readLiveTranscriptionCredential('palabraai/stt', { ...socketTicket, url: asrUrl + '?token=other' }));
  assert.throws(() => readProviderVoiceCredential('opperai', { ...ticket, expires_at: 1 }), /expired voice credential/);
  assert.deepEqual(readProviderVoiceCredential('opperai', ticket), { provider: 'opperai', url: 'wss://api.opper.ai/v3/realtime', protocols: ['opper-ticket.short-ticket'] });
  const s2s = { ...ticket, url: 'wss://streaming.palabra.ai/streaming-api/shard/v1/speech-to-speech/stream',
    providerMetadata: { palabraai: { intent: 's2s', connection_type: 'ws' } } };
  assert.equal(new URL(readProviderVoiceCredential('palabraai', s2s).url).searchParams.get('token'), ticket.value);
  assert.throws(() => readProviderVoiceCredential('palabraai', { ...s2s, providerMetadata: { palabraai: { intent: 'tts', connection_type: 'ws' } } }));
  assert.throws(() => readProviderVoiceCredential('palabraai', { ...s2s, url: s2s.url.replace('streaming.palabra.ai', 'elsewhere.example') }));
  assert.throws(() => readProviderVoiceCredential('fishaudio', { ...ticket, url: 'wss://voice.livekit.cloud' }));
  assert.equal(palabraTranslationTask({ source: 'nl', target: 'en' }).data.pipeline.translations[0].target_language, 'en');
  assert.throws(() => palabraTranslationTask({ source: 'nl', target: 'nl' }), /different source/);
});

test('DeepL uses one output stream, replaces tentative text and groups concluded segments into a chat turn', () => {
  const model = 'deepl/voice-realtime/translate-to/NL';
  const credential = readLiveTranscriptionCredential(model, { ...socketTicket, url: deepLUrl });
  const updates = [], turns = [], audio = [];
  const make = args => nativeTranscriptionProtocol(credential, model, undefined, args);
  const transcript = make({ update: (value, draft) => updates.push([value, draft]) });
  const chat = make({ update: () => {}, turns: { preview() {}, turn: value => turns.push(value) } });
  const send = packet => audio.push(packet);
  const receive = (packet, stop) => { chat.receive(packet, send, stop); return transcript.receive(packet, send, stop); };
  const raw = (text, start_time, end_time) => ({ text, start_time, end_time });
  receive({ source_transcript_update: { concluded: [raw('Do not use this', 0, 100)], tentative: [] } });
  receive({ target_transcript_update: { language: 'nl', concluded: [raw('Een ', 0, 100)], tentative: [raw('klad', 100, 200)] } });
  assert.deepEqual(turns, []);
  receive({ target_transcript_update: { language: 'NL', concluded: [raw('Een ', 0, 100), raw('zin', 100, 800)], tentative: [] } });
  assert.deepEqual(turns, ['Een zin']);
  assert.equal(updates.at(-1)[0].text, 'Een zin');
  assert.equal(updates.at(-1)[0].segments[1].endSecond, 0.8);
  transcript.audio(new ArrayBuffer(3204), send);
  transcript.end(send);
  assert.equal(atob(audio[0].source_media_chunk.data).length, 3200);
  assert.equal(atob(audio[1].source_media_chunk.data).length, 4);
  assert.deepEqual(audio[2], { end_of_source_media: {} });
  assert.equal(receive({ end_of_stream: true }, true), 'done');
});

test('PalabraAI STT groups binary PCM and commits the tail before reporting finished', () => {
  const model = 'palabraai/stt', writes = [], updates = [];
  const protocol = nativeTranscriptionProtocol(readLiveTranscriptionCredential(model, { ...socketTicket, url: asrUrl }), model, 'nl', {
    update: (value, draft) => updates.push([value, draft]),
  });
  const send = value => writes.push(value);
  protocol.audio(new ArrayBuffer(10242), send); protocol.end(send);
  assert.deepEqual(writes.map(value => value.byteLength), [10240, 2, 0]);
  assert.equal(new URL(protocol.url).searchParams.get('language'), 'nl');
  const packet = { message_type: 'transcription', transcription_id: 'segment', language: 'nl', segment: { text: 'Hallo', start_time: 0.1, end_time: 1.1 } };
  protocol.receive({ ...packet, is_eos: false }, send, false);
  assert.equal(updates.at(-1)[1], 'Hallo');
  const end = { ...packet, is_eos: true, segment: { ...packet.segment, text: 'Hallo!<fin>' } };
  protocol.receive(end, send, true); protocol.receive(end, send, true);
  assert.equal(protocol.receive({ message_type: 'stream_finished', total_audio_proc_ms: 1100, final_audio_proc_ms: 1100 }, send, true), 'done');
  assert.deepEqual(updates.at(-1)[0].segments, [{ text: 'Hallo!', startSecond: 0.1, endSecond: 1.1 }]);
  assert.equal(updates.at(-1)[0].realtimeUsage.finalAudioMs, 1100);
});

test('Fish Audio starts with complete join data, updates stable transcript rows and settles client tools', async () => {
  const url = 'wss://voice.livekit.cloud';
  const session = { transport: 'livekit', session_id: 'session-id', token: ticket.value, livekit_url: url,
    expires_at: new Date(expiry * 1000).toISOString(), max_duration_seconds: 60 };
  const events = [], actions = [];
  let options;
  const controller = new AbortController();
  const voice = await startFishAudioVoice({ providerVoiceCredential() {
    return readProviderVoiceCredential('fishaudio', { ...ticket, url, providerMetadata: { fishaudio: session } });
  } }, 'fishaudio/agents/demo', controller.signal, { publish: x => events.push(x), closed: () => actions.push('closed'),
    failure: assert.fail, tools: (_msg, calls) => events.push(...calls) }, new Set(['approvedTool']), async received => {
    options = received;
    return { startAudio: async () => actions.push('play'), end: async () => actions.push('ended'),
      setMicMuted: async muted => actions.push(muted), interrupt: () => actions.push('interrupt'), sendUserMessage: text => actions.push(text) };
  });
  assert.deepEqual(options.sessionToken, session);
  await new Promise(resolve => setTimeout(resolve, 0));
  options.callbacks.onUserTranscript({ segmentId: '1', text: 'draft', final: false });
  options.callbacks.onUserTranscript({ segmentId: '1', text: 'final', final: true });
  assert.equal(events[0].id, events[1].id);
  const tool = options.clientTools.approvedTool({ n: 1 }, { callId: 'call-1' });
  assert.equal(events.at(-1).name, 'approvedTool');
  voice.toolResult('call-1', { answer: 2 });
  assert.deepEqual(await tool, { answer: 2 });
  voice.sendText('typed'); voice.setMuted(true); voice.interrupt(); voice.stop(); voice.stop();
  assert.deepEqual(actions, ['play', 'typed', true, 'interrupt', 'ended', 'closed']);
});
