import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { commonProviderForm, resolveProviderForm } from '../packages/chat/src/providerForms.ts';
import { chatProviderRequest, persistentProviderChatSettings } from '../packages/chat/src/providerChat/settings.ts';
import { normalizeSpeechPreferences, speechOptionsForModel } from '../packages/chat/src/speechPreferences.ts';
import { normalizeRealtimeSettings, realtimeSession } from '../packages/chat/src/realtimeSettings.ts';
import { withScopedChatOptions } from '../packages/gateway/src/nativeToolOptions.ts';
import { liveTranscriptionOptions } from '../packages/chat/src/transcriptionPreferences.ts';
import { openAITranscriptionSession, googleLiveTranscriptionSetup, transcriptionBody } from '../packages/gateway/src/transcriptions.ts';
import { videoRequestBody } from '../packages/gateway/src/videos.ts';
import { speechRequestBody } from '../packages/gateway/src/speech.ts';

const fixtures = process.env.STREAIK_CATALOG_DIR
  ? resolve(process.env.STREAIK_CATALOG_DIR, 'metadata/tools/fixtures/form-schemas.json')
  : new URL('../../streaik-catalog/metadata/tools/fixtures/form-schemas.json', import.meta.url);
const cases = JSON.parse(readFileSync(fixtures, 'utf8'));

test('the bundled directory resolves the catalog selection fixtures', () => {
  for (const { context, schema } of cases.selection)
    assert.equal(resolveProviderForm(context)?.id ?? null, schema, JSON.stringify(context));
});

test('GPT Audio preferences emit only the selected native output settings', () => {
  const model = 'openai/gpt-audio-1.5';
  assert.equal(chatProviderRequest(undefined, model), undefined);
  const audio = { voice: { id: 'voice_fixture' }, format: 'pcm16' };
  const saved = { openai: { modalities: ['text', 'audio'], audio, reasoning: { effort: 'low' } } };
  assert.deepEqual(chatProviderRequest(saved, model).providerMetadata.openai, { modalities: ['text', 'audio'], audio });
  const text = { openai: { ...saved.openai, modalities: ['text'] } };
  assert.deepEqual(chatProviderRequest(text, model).providerMetadata.openai, { modalities: ['text'] });
  const other = chatProviderRequest(saved, 'openai/gpt-6.2').providerMetadata.openai;
  assert.equal(other.audio, undefined);
  assert.equal(other.modalities, undefined);
  assert.deepEqual(other.reasoning, saved.openai.reasoning);
});

test('all registered file transcription routes forward opaque edited values but not envelope fields', async () => {
  const file = new File(['audio'], 'voice.wav', { type: 'audio/wav' });
  const future = { values: [0, false, null] };
  for (const { context, schema } of cases.selection) {
    const { provider, model = `${provider}/form-fixture`, route, type } = context;
    if (!schema || type !== 'transcription' || !route.startsWith('/')) continue;
    const settings = { providerOptions: { [provider]: { ...cases.validation[schema].valid, future_option: future, model: 'ignored' } } };
    const { body } = await transcriptionBody(route, model, file, settings);
    if (body instanceof FormData) {
      assert.equal(body.get('model'), model);
      assert.deepEqual(JSON.parse(body.get('future_option')), future, `${schema} ${route}`);
    } else {
      const request = JSON.parse(body);
      assert.equal(request.model, model);
      assert.deepEqual(request.providerOptions[provider].future_option, future, `${schema} ${route}`);
      assert.equal(Object.hasOwn(request.providerOptions[provider], 'model'), false);
    }
  }
});

test('each registered video form keeps edits in the selected native scope', () => {
  for (const { context, schema } of cases.selection) {
    const { provider, model = `${provider}/form-fixture`, type } = context;
    if (!schema || type !== 'video') continue;
    const native = { ...cases.validation[schema].valid, future: [0, false, null] };
    const sent = videoRequestBody({ model, prompt: 'A new scene', providerOptions: { other: { ignored: true }, [provider]: native } });
    assert.deepEqual(sent.providerOptions, { [provider]: native }, schema);
  }
});

test('all registered HTTP speech routes preserve opaque native settings through the client serializer', () => {
  for (const { context, schema } of cases.selection) {
    const { provider, model = `${provider}/form-fixture`, route, type } = context;
    if (!schema || type !== 'speech' || !route.startsWith('/')) continue;
    const draft = { ...cases.validation[schema].valid, future_option: [0, false, null] };
    const settings = normalizeSpeechPreferences({ providers: { [provider]: draft, other: { ignored: true } } });
    const outgoing = speechRequestBody(route, { model, text: 'Read this', ...speechOptionsForModel(route, model, settings) }, provider);
    const selected = route === '/v1/audio/speech' ? outgoing : outgoing.providerOptions[provider];
    assert.deepEqual(selected.future_option, draft.future_option, `${schema} ${route}`);
    assert.equal(outgoing.model, model);
  }
});

test('edited live OpenAI and Google drafts reach the native session without overriding routing', () => {
  const openai = 'openai/gpt-live-transcribe';
  const google = 'google/gemini-3.5-transcribe-live';
  const drafts = { [openai]: { audio: { input: { transcription: { languages: ['nl'], model: 'ignored', future: null } } } },
    [google]: { inputAudioTranscription: { languageCodes: ['nl-NL'], mode: 'SMART', sourceText: 'Sample', future: [0, false, null] } } };
  const a = liveTranscriptionOptions(openai, { liveOptions: drafts });
  assert.deepEqual(openAITranscriptionSession(openai, a.language, a.native).audio.input.transcription,
    { model: openai, languages: ['nl'], future: null });
  const g = liveTranscriptionOptions(google, { liveOptions: drafts });
  assert.deepEqual(googleLiveTranscriptionSetup(google, g.google).inputAudioTranscription, drafts[google].inputAudioTranscription);
});

test('a bulk editor cannot apply a model-specific configuration to a different form', () => {
  assert.equal(commonProviderForm([{ provider: 'openai', id: 'openai/whisper-1' }, { provider: 'openai', id: 'openai/gpt-4o-transcribe' }],
    'transcription', '/api/transcriptions'), undefined);
});

test('unknown language provider options survive local preferences and the request', () => {
  const raw = { zerog: { verify_tee: false, future: { values: [null, 0, false] } } };
  assert.deepEqual(persistentProviderChatSettings(raw), raw);
  assert.deepEqual(chatProviderRequest(raw, 'zerog/test').providerMetadata, raw);
});

test('explicit speech edits preserve native sibling options and migrate legacy flat values', () => {
  const raw = { providers: { elevenlabs: { stability: 0.1, voice_settings: { future: [null, false, 0] }, opaque: null },
    other: { future: [1, null] } } };
  const settings = normalizeSpeechPreferences(raw);
  settings.providers.elevenlabs.voice_settings.stability = 0.4;
  const reloaded = normalizeSpeechPreferences(JSON.parse(JSON.stringify(settings)));
  assert.deepEqual(reloaded.providers.other, raw.providers.other);
  assert.deepEqual(speechOptionsForModel('/api/speech', 'elevenlabs/test', reloaded).providerOptions,
    { elevenlabs: { voice_settings: { stability: 0.4, future: [null, false, 0] }, opaque: null } });
});

test('Ditfa receives its namespace without filtering future native fields', () => {
  const metadata = { ditfa: { allow_paid: false, future: [null, false, 0] }, other: { ignored: true } };
  const request = withScopedChatOptions({ body: '{"model":"test"}' }, 'ditfa', metadata, '/v1/chat/completions');
  assert.deepEqual(JSON.parse(request.body), { model: 'test', ditfa: metadata.ditfa });
});

test('Mansa web tool choices stay native and scoped on both gateway chat routes', () => {
  const model = 'mansa/mansa-ai';
  const schema = resolveProviderForm({ provider: 'mansa', type: 'language', route: '/api/chat', model }).schema;
  for (const { const: tools } of schema.properties.tools.oneOf) {
    const mansa = { tools, future: [null, 0, false] };
    const settings = { mansa };
    assert.deepEqual(chatProviderRequest(settings, model).providerMetadata, settings);
    assert.deepEqual(JSON.parse(withScopedChatOptions({ body: JSON.stringify({ model }) }, 'mansa', settings).body), { model, mansa });
  }
});

test('Thaura web search settings are available on Chat Completions-backed routes', () => {
  const model = 'thaura/thaura';
  const context = { provider: 'thaura', type: 'language', model };
  for (const route of ['/api/chat', '/v1/chat/completions', '/v1/responses']) {
    assert.equal(resolveProviderForm({ ...context, route })?.id, 'forms/thaura/language.json');
  }
  assert.equal(resolveProviderForm({ ...context, route: '/v1/messages' }), undefined);

  assert.equal(chatProviderRequest({ thaura: {} }, model), undefined);
  const { providerMetadata } = chatProviderRequest({ thaura: { seed: 2, web_search_options: {} } }, model);
  const request = withScopedChatOptions({ body: JSON.stringify({ model }) }, 'thaura', providerMetadata);
  assert.deepEqual(JSON.parse(request.body), { model, thaura: { seed: 2, web_search_options: {} } });
});

test('real-time options retain untouched native fields without replacing session controls', () => {
  const settings = normalizeRealtimeSettings({ realtime: {
    model: 'not-the-selected-model', tools: [{ type: 'function', name: 'not-a-client-tool' }], future: [0, false, null],
    audio: { input: { transcription: null, future: { mode: 'native' } }, output: { voice: 'alloy', future: null } },
  } });
  const session = realtimeSession({ ...settings.realtime, speed: 1.1 }, undefined, []);
  assert.equal(session.type, 'realtime');
  assert.equal(session.tool_choice, 'none');
  assert.equal(Object.hasOwn(session, 'model'), false);
  assert.deepEqual(session.future, [0, false, null]);
  assert.deepEqual(session.audio.input.future, { mode: 'native' });
  assert.equal(session.audio.input.transcription, null);
  assert.deepEqual(session.audio.output, { voice: 'alloy', speed: 1.1, future: null });
});
