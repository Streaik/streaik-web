import assert from 'node:assert/strict';
import { test } from 'node:test';
import { patchAgentProviderModels, sharedAgentProviderOptions } from '../packages/chat/src/agentProviderSettings.ts';
import { chatProviderRequest, persistentProviderChatSettings } from '../packages/chat/src/providerChat/settings.ts';
import { googleClientSearch, googleResponseFormats, updateGoogleGeneration, updateGoogleTool, withGoogleResponseFormats } from '../packages/chat/src/providerChat/google/options.ts';
import { searchGoogleClientTools } from '../packages/chat/src/clientToolSearch.ts';
import { apiChatTools } from '../packages/chat/src/chatToolRequest.ts';

test('Google edits do not translate, replace, or default unrelated native settings', () => {
  const future = { type: 'future_tool', raw: { flag: false } };
  const futureFormat = { type: 'future_format', options: [0, null] };
  const initial = { generation_config: { seed: 0, thinking_level: 'low', extra: { values: [false, null] } },
    tools: [future, { type: 'google_maps', enable_widget: false }], response_format: [futureFormat] };
  const generation = updateGoogleGeneration(initial, { thinking_level: undefined });
  const tools = updateGoogleTool(generation, 'google_maps');
  const format = withGoogleResponseFormats(tools, [...googleResponseFormats(tools.response_format), { type: 'text', mime_type: 'application/json' }]);
  assert.deepEqual(format, { generation_config: { seed: 0, extra: { values: [false, null] } }, tools: [future],
    response_format: [futureFormat, { type: 'text', mime_type: 'application/json' }] });
  assert.deepEqual(withGoogleResponseFormats(format, [futureFormat]), tools);
  assert.deepEqual(withGoogleResponseFormats({}, [{ type: 'text' }]), { response_format: { type: 'text' } });
  assert.deepEqual(updateGoogleGeneration({ generation_config: { seed: 0 } }, { seed: undefined }), {});
  assert.deepEqual(updateGoogleTool({ tools: [{ type: 'code_execution' }] }, 'code_execution'), {});
});

test('Google sends the native response format with inline media delivery without rewriting saved settings', () => {
  const text = { type: 'text', mime_type: 'application/json', schema: { type: 'object' } };
  const audio = { type: 'audio', mime_type: 'audio/mp3', sample_rate: 24000, bit_rate: 64000, delivery: 'uri' };
  const image = { type: 'image', mime_type: 'image/png', image_size: '8K', background: 'transparent' };
  const video = { type: 'video', duration: '6s', resolution: '4k', aspect_ratio: '9:16' };
  const future = { type: 'future', delivery: 'uri', data: [false, null] };
  const raw = { response_format: [text, audio, image, video, future], service_tier: 'flex', labels: { existing: 'value' } };
  const settings = persistentProviderChatSettings({ google: raw });
  assert.deepEqual(settings, { google: raw });
  const request = google => chatProviderRequest({ google }, 'google/gemini-3.8-flash')?.providerMetadata.google;
  assert.deepEqual(request(settings.google), { ...raw,
    response_format: [text, { ...audio, delivery: 'inline' }, { ...image, delivery: 'inline' }, { ...video, delivery: 'inline' }, future] });
  assert.deepEqual(request({ response_format: image }), { response_format: { ...image, delivery: 'inline' } });
  assert.deepEqual(request({ response_format: [video] }), { response_format: [{ ...video, delivery: 'inline' }] });
  assert.equal(request({ response_format: [] }), undefined);
  assert.deepEqual(withGoogleResponseFormats(raw, []), { service_tier: 'flex', labels: { existing: 'value' } });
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

test('Google client search uses native declarations and selects only deferred browser tools', async () => {
  const model = 'google/gemini-3.8-flash';
  const route = { mode: 'gateway', endpoint: '/api/chat' };
  const hosted = updateGoogleTool({}, 'tool_search', {});
  assert.deepEqual(hosted, { tools: [{ type: 'tool_search' }] });
  const client = updateGoogleTool(hosted, 'tool_search', googleClientSearch);
  assert.deepEqual(chatProviderRequest({ google: client }, model)?.providerMetadata, { google: client });
  assert.deepEqual(updateGoogleTool(client, 'tool_search', {}), hosted);
  const schema = { type: 'object', properties: { id: { type: 'string' } } };
  const lookup = { name: 'lookup_record', description: 'Look up a record', inputSchema: schema };
  const definitions = [{ ...lookup, defer_loading: true, allowed_callers: ['direct'], namespace: { id: 'catalog', name: 'records' } },
    { ...lookup, name: 'lookup_always_loaded' }];
  assert.deepEqual(apiChatTools(definitions, route, model), { tools: [{ ...lookup, defer_loading: true }, definitions[1]], namespaces: [] });
  assert.deepEqual(await searchGoogleClientTools(undefined, { query: 'lookup_record' }, definitions, googleClientSearch.name, new AbortController().signal),
    [{ type: 'function', name: 'lookup_record', description: lookup.description, parameters: schema }]);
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

test('editing Google formats in All preserves non-shared formats and singleton versus array shape', () => {
  const text = { type: 'text' };
  const image = { type: 'image', image_size: '2K' };
  const audio = { type: 'audio', sample_rate: 24000 };
  const models = [
    { id: 'google/gemini-a', providerMetadata: { response_format: text } },
    { id: 'google/gemini-b', providerMetadata: { response_format: [image, text] } },
    { id: 'google/gemini-c', providerMetadata: { response_format: [text, audio] } },
  ];
  const shared = sharedAgentProviderOptions(models);
  assert.deepEqual(shared, { response_format: text });
  const edited = { type: 'text', mime_type: 'text/plain' };
  assert.deepEqual(patchAgentProviderModels(models, 'google', shared, { response_format: [edited, audio] }).map(m => m.providerMetadata.response_format),
    [[edited, audio], [image, edited, audio], [edited, audio]]);
  assert.deepEqual(patchAgentProviderModels(models, 'google', shared, {}).map(m => m.providerMetadata?.response_format), [undefined, [image], [audio]]);
  assert.deepEqual(patchAgentProviderModels(models, 'google', shared, { response_format: edited }).map(m => m.providerMetadata.response_format),
    [edited, [image, edited], [edited, audio]]);
});
