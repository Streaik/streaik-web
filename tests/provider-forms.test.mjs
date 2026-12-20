import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { commonProviderForm, resolveProviderForm } from '../packages/chat/src/providerForms.ts';
import { chatProviderRequest, persistentProviderChatSettings } from '../packages/chat/src/providerChat/settings.ts';
import { normalizeSpeechPreferences, speechOptionsForModel } from '../packages/chat/src/speechPreferences.ts';
import { normalizeRealtimeSettings, realtimeSession } from '../packages/chat/src/realtimeSettings.ts';
import { withScopedChatOptions } from '../packages/gateway/src/nativeToolOptions.ts';

const fixtures = process.env.STREAIK_CATALOG_DIR
  ? resolve(process.env.STREAIK_CATALOG_DIR, 'metadata/tools/fixtures/form-schemas.json')
  : new URL('../../streaik-catalog/metadata/tools/fixtures/form-schemas.json', import.meta.url);

test('the bundled directory resolves the catalog selection fixtures', () => {
  for (const { context, schema } of JSON.parse(readFileSync(fixtures, 'utf8')).selection)
    assert.equal(resolveProviderForm(context)?.id ?? null, schema, JSON.stringify(context));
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
