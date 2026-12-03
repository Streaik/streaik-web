import assert from 'node:assert/strict';
import { test } from 'node:test';
import { patchAgentProviderModels, sharedAgentProviderOptions } from '../packages/chat/src/agentProviderSettings.ts';
import { chatProviderRequest, persistentProviderChatSettings } from '../packages/chat/src/providerChat/settings.ts';
import { updateGoogleGeneration, updateGoogleTextFormat, updateGoogleTool } from '../packages/chat/src/providerChat/google/options.ts';

test('Google edits do not translate, replace, or default unrelated native settings', () => {
  const future = { type: 'future_tool', raw: { flag: false } };
  const futureFormat = { type: 'future_format', options: [0, null] };
  const initial = { generation_config: { seed: 0, thinking_level: 'low', extra: { values: [false, null] } },
    tools: [future, { type: 'google_maps', enable_widget: false }], response_format: [futureFormat] };
  const generation = updateGoogleGeneration(initial, { thinking_level: undefined });
  const tools = updateGoogleTool(generation, 'google_maps');
  const format = updateGoogleTextFormat(tools, { mime_type: 'application/json' });
  assert.deepEqual(format, { generation_config: { seed: 0, extra: { values: [false, null] } }, tools: [future],
    response_format: [futureFormat, { type: 'text', mime_type: 'application/json' }] });
  assert.deepEqual(updateGoogleTextFormat(format), tools);
  assert.deepEqual(updateGoogleTextFormat({}, {}), { response_format: { type: 'text' } });
  assert.deepEqual(updateGoogleGeneration({ generation_config: { seed: 0 } }, { seed: undefined }), {});
  assert.deepEqual(updateGoogleTool({ tools: [{ type: 'code_execution' }] }, 'code_execution'), {});
});

test('Google preferences remain native and scoped to Google models', () => {
  const google = { generation_config: { seed: 0 }, tools: [{ type: 'google_maps', enable_widget: false }], future: [0, null] };
  const together = { seed: 2 };
  const settings = { google, together };
  assert.deepEqual(persistentProviderChatSettings(settings), settings);
  assert.deepEqual(chatProviderRequest(settings, 'google/gemini-3.8-flash')?.providerMetadata, { google });
  assert.deepEqual(chatProviderRequest(settings, 'together/google/gemini-3.8-flash')?.providerMetadata, { together });
  const agent = { agent_config: { type: 'deep-research', thinking_summaries: 'auto' } };
  assert.equal(chatProviderRequest({ google: agent }, 'google/gemini-3.8-flash'), undefined);
  assert.deepEqual(chatProviderRequest({ google: agent }, 'google/deep-research-fixture')?.providerMetadata, { google: agent });
  assert.equal(chatProviderRequest({}, 'google/gemini-3.8-flash'), undefined);
  assert.equal(chatProviderRequest({ google: {} }, 'google/gemini-3.8-flash'), undefined);
});

test('clearing shared Google thinking preserves each agent model’s own generation fields', () => {
  const models = [
    { id: 'google/gemini-a', providerMetadata: { generation_config: { thinking_level: 'low', seed: 0 } } },
    { id: 'google/gemini-b', providerMetadata: { generation_config: { thinking_level: 'low' } } },
  ];
  const shared = sharedAgentProviderOptions(models);
  const next = updateGoogleGeneration(shared, { thinking_level: undefined });
  assert.deepEqual(patchAgentProviderModels(models, 'google', shared, next), [
    { id: models[0].id, providerMetadata: { generation_config: { seed: 0 } } }, { id: models[1].id },
  ]);
});
