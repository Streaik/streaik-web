import assert from 'node:assert/strict';
import test from 'node:test';
import { geminiLiveSetup, startGeminiLiveVoice } from '../packages/chat/src/geminiLiveVoice.ts';
import { normalizeGoogleVoice, socketVoiceSetup } from '../packages/chat/src/socketVoiceSettings.ts';
import { realtimeProtocolForModel } from '../packages/gateway/src/index.ts';

test('routes both Google Live Interactions models without changing legacy Gemini Live', () => {
  const model = id => ({ id: `google/${id}`, type: 'audio', tags: ['realtime', 'video'] });
  assert.equal(realtimeProtocolForModel(model('gemini-live-1')), 'google-interactions');
  assert.equal(realtimeProtocolForModel(model('gemini-live-duplex-1')), 'google-interactions');
  assert.equal(realtimeProtocolForModel(model('gemini-4-live')), 'google');
  assert.equal(realtimeProtocolForModel({ ...model('gemini-live-1'), type: 'transcription' }), undefined);
});

test('Gemini Live settings use the native thinking and speech fields on each transport', () => {
  const defaultSetup = { history: [], tools: [] };
  const speech = { voice: ' voicekey_custom ', language: ' nl-NL ' };
  assert.deepEqual(geminiLiveSetup({ ...defaultSetup, speech, reasoning: 'medium' }).generation_config,
    { speech_config: [{ voice: 'voicekey_custom', language: 'nl-NL' }], thinking_level: 'medium' });
  assert.equal(geminiLiveSetup({ ...defaultSetup, reasoning: 'none' }).generation_config, undefined);
  assert.deepEqual(geminiLiveSetup({ ...defaultSetup, tools: [{ type: 'function', name: 'lookup', parameters: {} }] }).generation_config,
    { thinking_level: 'low' });

  const legacy = { bidiGenerateContentSetup: { generationConfig: { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } } } };
  const setup = (google, reasoning = 'none') => socketVoiceSetup('google', 'google/gemini-4-live', { google }, [], undefined, [], false, reasoning);
  assert.deepEqual(setup(legacy).session.generationConfig.speechConfig, { voiceConfig: { voice: 'Kore' } });
  assert.equal(setup({ ...legacy, speech: {} }).session.generationConfig.speechConfig, undefined);
  const bidi = setup(normalizeGoogleVoice({ ...legacy, speech }), 'high');
  assert.deepEqual(bidi.session.generationConfig, {
    responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: 'voicekey_custom' }, languageCode: 'nl-NL' },
    thinkingConfig: { thinkingLevel: 'HIGH' },
  });
  assert.deepEqual(bidi.tokenOptions.bidiGenerateContentSetup, bidi.session);
});

test('WebRTC resumes without replaying a tool call, saves final transcripts, and releases the mic', { timeout: 5000 }, async t => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const track = { enabled: true, stopped: false, stop() { this.stopped = true; } };
  const media = { getTracks: () => [track], getAudioTracks: () => [track] };
  const audio = { pause() {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => media } } });
  globalThis.document = { createElement: name => name === 'audio' ? audio : { getContext: () => null } };
  const abort = new AbortController();
  t.after(() => {
    abort.abort();
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor); else delete globalThis.document;
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor); else delete globalThis.navigator;
  });

  const published = [], bootstrap = [], sent = [], detached = [];
  const result = Promise.withResolvers(), resumed = Promise.withResolvers(), complete = Promise.withResolvers(), closed = Promise.withResolvers();
  const call = { event_type: 'function_call', call_id: 'call', name: 'lookup', arguments: { id: 7 } };
  const sessions = [
    async function* () {
      yield { event_type: 'output.transcript.start', transcript_id: 'u1', source: 'user' };
      yield { event_type: 'output.transcript.delta', transcript_id: 'u1', text: 'discarded', transcription_type: 'interim' };
      yield { event_type: 'output.transcript.delta', transcript_id: 'u1', text: 'Where is it?', transcription_type: 'final' };
      yield { event_type: 'output.transcript.stop', transcript_id: 'u1' };
      yield call;
      await result.promise; // No status or approval event precedes the result.
      yield { event_type: 'interaction.requires_reconnection' };
    },
    async function* () {
      yield call;
      yield { event_type: 'output.transcript.stop', transcript_id: 'u1' };
      yield { event_type: 'output.transcript.start', transcript_id: 'm1', source: 'model' };
      yield { event_type: 'output.transcript.delta', transcript_id: 'm1', text: 'Here it is.', transcription_type: 'final' };
      yield { event_type: 'output.transcript.stop', transcript_id: 'm1' };
      resumed.resolve();
      await complete.promise;
      yield { event_type: 'interaction.completed' };
    },
  ];
  let connected = 0, executed = 0;
  const gateway = { async geminiLiveTransport(model, setup, stream, element) {
    assert.equal(stream, media);
    assert.equal(element, audio);
    bootstrap.push({ model, setup });
    return async () => {
      const index = connected++;
      return {
        receive: sessions[index],
        transport: { close() {}, setAudioEnabled(value) { track.enabled = value; } },
        detach() { detached.push(index); },
        async complete() { complete.resolve(); },
        async send(event) { sent.push(event); if (event.event_type === 'function_result') result.resolve(); },
      };
    };
  } };
  const duplex = await startGeminiLiveVoice(gateway, 'google/gemini-live-duplex-1', {
    history: [{ role: 'assistant', text: 'Earlier reply' }], instructions: 'Be concise',
    tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object' } }],
    speech: { voice: 'Fola' }, reasoning: 'high',
    async execute(request) { executed++; assert.deepEqual(request.input, { id: 7 }); return { output: 'found', wire: { found: true } }; },
  }, abort.signal, { publish: message => published.push(message), failure: closed.reject, closed: closed.resolve });
  assert.equal(duplex.sendText, undefined);
  duplex.setMuted(true);
  await Promise.race([resumed.promise, closed.promise]);
  assert.equal(track.enabled, false);
  assert.equal(executed, 1);
  assert.deepEqual(sent, [{ event_type: 'function_result', call_id: 'call', name: 'lookup', is_error: false, result: { found: true } }]);
  assert.deepEqual(detached, [0]);
  assert.equal(bootstrap.length, 1);
  assert.equal(bootstrap[0].setup.input_mode, 'silent');
  assert.deepEqual(bootstrap[0].setup.generation_config, { speech_config: [{ voice: 'Fola' }], thinking_level: 'high' });
  assert.deepEqual(bootstrap[0].setup.input, [{ type: 'model_output', content: [{ type: 'text', text: 'Earlier reply' }] }]);
  assert.deepEqual(published.filter(row => row.parts[0].type === 'text').map(row => [row.role, row.parts[0].text]),
    [['user', 'Where is it?'], ['assistant', 'Here it is.']]);
  duplex.stop();
  await closed.promise;
  assert.equal(track.stopped, true);
});
