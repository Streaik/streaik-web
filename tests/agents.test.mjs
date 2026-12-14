import assert from 'node:assert/strict';
import test from 'node:test';
import { primaryAgentModel } from '../packages/chat/src/agentDefinition.ts';
import { agentIconSources, createAgentDraft, saveAgentDraft } from '../packages/chat/src/agentDraft.ts';
import { importAgentFile, importAgentReplacement } from '../packages/chat/src/agentFileImport.ts';
import { assignedAgent, buildAgentCatalog, defaultAgentKey, emptyAgentData, readAgentData, removeAgentChange, roleAssignment,
  saveAgentDefinition, serializeAgentData, setRoleAssignment } from '../packages/chat/src/agentCatalog.ts';
import { agentProviderOptions, agentProviderRequest, patchAgentProviderModels, sharedAgentProviderOptions,
  withAgentProviderOptions } from '../packages/chat/src/agentProviderSettings.ts';
import { appAgents } from '../samples/shared/appAgents.ts';

const fixture = {
  name: 'ExampleAgent', description: 'An example.', instructions: 'Use the supplied context.',
  model: { id: 'provider/main', providerMetadata: { provider: { customOption: true } } },
  models: [{ id: 'provider/router', type: 'decision' }, { id: 'provider/main', options: { temperature: 0 } }],
  transcription: null, speech: { model: { id: 'provider/tts' }, voice: null, outputFormat: { type: 'pcm', rate: 24000 } },
  tags: ['test'], owned_by: 'example', argumentHint: null,
  responseFormat: { type: 'json_schema', name: 'result', schema: { type: 'object' }, strict: true },
  tools: [{ type: 'function', name: 'lookup', allowed_callers: ['direct'] },
    { type: 'mcp', server_label: 'example', server_url: 'https://example.test/mcp', allowed_tools: { read_only: true, tool_names: [] }, defer_loading: true },
    { type: 'skills', skills: [{ type: 'skill_reference', skill_id: 'provider/skill', version: 'latest' }] }],
  icons: [{ src: 'https://example.test/icon.svg' }],
  plugins: [{ type: 'base64', media_type: 'application/zip', data: 'dGVzdA==' }],
  evaluations: { localEvaluator: { nonEmpty: { minLength: 1 } } },
  futureField: { nested: [null, false, { unknown_key: 'kept' }] },
};
const sample = { id: 'stable-sample', definition: fixture };
const role = { id: 'welcome', label: 'Welcome', defaultAgentId: sample.id };
const config = { defaults: [sample], roles: [role] };

test('agent JSON converts a legacy response format and keeps the full schema snapshot until cleared', () => {
  const { type, ...fields } = fixture.responseFormat;
  const legacy = { name: 'Legacy', description: 'Imported', instructions: 'Answer', future: { keep: true },
    responseFormat: { type, json_schema: { ...fields, description: 'Result', strict: false, future_format_field: [true, null] } } };
  const expected = { type, ...legacy.responseFormat.json_schema };
  for (const read of [importAgentFile, importAgentReplacement]) {
    const imported = read(JSON.stringify(legacy));
    assert.deepEqual(imported.responseFormat, expected);
    assert.deepEqual(imported.future, legacy.future);
    assert.throws(() => read(JSON.stringify({ ...legacy, responseFormat: { type, json_schema: {} } })), /Invalid response format/);
    assert.equal(Object.hasOwn(read(JSON.stringify({ ...legacy, responseFormat: null })), 'responseFormat'), false);
  }
  const draft = createAgentDraft(legacy);
  assert.deepEqual(saveAgentDraft(draft, legacy).responseFormat, expected);
  assert.equal(Object.hasOwn(saveAgentDraft({ ...draft, responseFormat: null }, legacy), 'responseFormat'), false);
  assert.equal(createAgentDraft().responseFormat, null);
});

test('portable agent JSON keeps unedited wire fields through draft editing and storage', () => {
  const draft = createAgentDraft(fixture);
  assert.deepEqual(saveAgentDraft(draft, fixture), fixture);
  const edited = saveAgentDraft({ ...draft, name: ' LocalExample ', description: 'Edited only here.' }, fixture);
  const stored = saveAgentDefinition(emptyAgentData(), [], edited, undefined, 'test-id');
  const [local] = readAgentData(JSON.stringify(stored)).local;
  assert.deepEqual(local.definition, { ...fixture, name: 'LocalExample', description: 'Edited only here.' });
  assert.equal(local.id, 'test-id');
  assert.equal(Object.hasOwn(local.definition, 'source'), false);
});

test('agent routes round-trip as relative transport paths and Default removes the property', () => {
  const draft = createAgentDraft(fixture);
  assert.equal(draft.route, undefined);
  for (const route of ['/v1/responses', '/v1/messages', '/v1/chat/completions']) {
    const saved = saveAgentDraft({ ...draft, route }, fixture);
    assert.equal(saved.transport, route.slice(1));
    assert.equal(createAgentDraft(saved).route, route);
    assert.deepEqual(saveAgentDraft({ ...createAgentDraft(saved), route: undefined }, saved), fixture);
  }
  assert.equal(createAgentDraft({ ...fixture, transport: 'responses' }).route, '/v1/responses');
});

test('invalid drafts and incompatible storage versions are rejected', () => {
  const draft = createAgentDraft(fixture);
  assert.throws(() => saveAgentDraft({ ...draft, models: [{}] }, fixture), /model ID/);
  assert.throws(() => saveAgentDraft({ ...draft, description: '\n ' }, fixture), /required/);
  assert.throws(() => saveAgentDraft({ ...draft, speech: { ...draft.speech, speed: '-1' } }, fixture), /positive number/);
  assert.throws(() => saveAgentDraft({ ...draft, speech: { ...draft.speech, rate: '44100.5' } }, fixture), /positive whole number/);
  assert.throws(() => saveAgentDraft({ ...draft, speech: { ...draft.speech, mime: 'text/plain' } }, fixture), /audio MIME type/);
  assert.throws(() => saveAgentDraft({ ...draft, icons: [{ key: 1, src: 'file:///icon.png', theme: '' }] }, fixture), /valid icon URL/);
  assert.throws(() => readAgentData('{"version":2}'), /Unsupported/);
});

test('model edits preserve the order and metadata of retained configurations and legacy definitions', () => {
  const draft = createAgentDraft(fixture);
  const reordered = saveAgentDraft({ ...draft, models: [...draft.models].reverse() }, fixture);
  assert.deepEqual(reordered.model, fixture.model);
  assert.deepEqual(reordered.models, [fixture.models[1], fixture.models[0]]);
  assert.equal(primaryAgentModel(fixture), fixture.models[1]);
  const { models: _, ...legacy } = fixture;
  const legacyDraft = createAgentDraft(legacy);
  const expanded = saveAgentDraft({ ...legacyDraft, models: [...legacyDraft.models, fixture.models[0]] }, legacy);
  assert.deepEqual(expanded.models, [fixture.model, fixture.models[0]]);
  assert.deepEqual(expanded.model, fixture.model);
  const cleared = saveAgentDraft({ ...createAgentDraft(expanded), models: [] }, expanded);
  assert.equal(primaryAgentModel(cleared), undefined);
  assert.equal(Object.hasOwn(cleared, 'model'), false);
  assert.deepEqual(cleared.models, []);
});

test('agent provider edits round-trip as flat, model-specific native metadata', () => {
  const model = { id: 'openai/gpt-6-luna', type: 'language', providerHeaders: { existing: 'untouched' },
    providerMetadata: { reasoning: { effort: 'low', summary: 'auto' }, future_option: { values: [false, 0, null] } } };
  const other = { id: 'openai/gpt-4.1-mini', providerMetadata: { service_tier: 'flex' } };
  const legacy = { ...fixture, models: undefined, model };
  const source = { ...legacy, models: [model, other] };
  const editedModel = withAgentProviderOptions(model, { ...agentProviderOptions(model), service_tier: 'priority' });

  const draft = createAgentDraft(source);
  const edited = saveAgentDraft({ ...draft, models: [other, editedModel] }, source);
  assert.deepEqual(edited.model, model);
  assert.deepEqual(edited.models, [other, { ...model, providerMetadata: { ...model.providerMetadata, service_tier: 'priority' } }]);
  const data = saveAgentDefinition(emptyAgentData(), [], edited, undefined, 'edited-model');
  assert.deepEqual(readAgentData(serializeAgentData(data)), data);

  const legacyEdit = saveAgentDraft({ ...createAgentDraft(legacy), models: [editedModel] }, legacy);
  assert.deepEqual(legacyEdit.model, editedModel);
  assert.equal(legacyEdit.models, undefined);
  assert.deepEqual(withAgentProviderOptions(model, {}), { id: model.id, type: model.type, providerHeaders: model.providerHeaders });
});

test('All applies only edited provider options and preserves model-specific nested values', () => {
  const first = { id: 'openai/main', type: 'language', providerMetadata: { service_tier: 'flex', reasoning: { effort: 'low', summary: 'auto' } } };
  const second = { id: 'openai/router', type: 'decision', providerMetadata: { service_tier: 'priority', reasoning: { summary: 'detailed', effort: 'low' }, future: [0, false, null] } };
  const other = { id: 'cerebras/gpt-oss-120b', providerMetadata: { seed: 0 } };
  const models = [first, other, second];
  const shared = sharedAgentProviderOptions([first, second]);
  assert.deepEqual(shared, { reasoning: { effort: 'low' } });

  const edited = patchAgentProviderModels(models, 'openai', shared, { reasoning: { effort: 'high' }, service_tier: 'scale' });
  assert.deepEqual(edited, [
    { ...first, providerMetadata: { service_tier: 'scale', reasoning: { effort: 'high', summary: 'auto' } } },
    other,
    { ...second, providerMetadata: { service_tier: 'scale', reasoning: { summary: 'detailed', effort: 'high' }, future: [0, false, null] } },
  ]);
  assert.equal(edited[1], other);

  const common = sharedAgentProviderOptions([edited[0], edited[2]]);
  const [cleared] = patchAgentProviderModels(edited, 'openai', common, { ...common, service_tier: undefined });
  assert.deepEqual(cleared.providerMetadata, { reasoning: { effort: 'high', summary: 'auto' } });
});

test('All edits individual provider tools and response includes without losing model-specific entries', () => {
  const web = { type: 'web_search', search_context_size: 'high' };
  const code = { type: 'code_interpreter', container: { type: 'auto' } };
  const image = { type: 'image_generation' };
  const first = { id: 'openai/one', providerMetadata: { tools: [web], include: ['web_search_call.action.sources'] } };
  const second = { id: 'openai/two', providerMetadata: { tools: [web, code], include: ['code_interpreter_call.outputs'] } };
  const models = [first, second];
  const shared = sharedAgentProviderOptions(models);
  assert.deepEqual(shared, { tools: [web] });
  const include = 'image_generation_call.outputs';
  const edited = patchAgentProviderModels(models, 'openai', shared, { tools: [image], include: [include] });
  assert.deepEqual(edited, [
    { ...first, providerMetadata: { tools: [image], include: [...first.providerMetadata.include, include] } },
    { ...second, providerMetadata: { tools: [code, image], include: [...second.providerMetadata.include, include] } },
  ]);
});

test('All saves Anthropic header options without replacing unrelated per-model headers', () => {
  const first = { id: 'anthropic/one', providerHeaders: { 'Anthropic-Version': '2023-06-01', 'X-Extra': 'one' } };
  const second = { id: 'anthropic/two', providerMetadata: { future: true }, providerHeaders: { 'X-Extra': 'two' } };
  const models = [first, second];
  const shared = sharedAgentProviderOptions(models);
  assert.deepEqual(shared, {});
  assert.deepEqual(patchAgentProviderModels(models, 'anthropic', shared, { 'anthropic-beta': 'example-beta' }), [
    { ...first, providerHeaders: { 'anthropic-version': '2023-06-01', 'anthropic-beta': 'example-beta', 'X-Extra': 'one' } },
    { ...second, providerHeaders: { 'anthropic-beta': 'example-beta', 'X-Extra': 'two' } },
  ]);
});

test('agent requests adapt the selected model and agent storage retains Shell skills but not secrets', () => {
  const tool = { type: 'shell', environment: { type: 'container_auto', skills: [
    { type: 'inline', name: 'meeting-notes', description: 'Summarize notes.', source: { type: 'base64', media_type: 'application/zip', data: 'UEsDBA==' } },
    { type: 'skill_reference', skill_id: 'skill-1', version: '2' },
  ], network_policy: { type: 'allowlist', domain_secrets: [{ domain: 'example.test', name: 'TOKEN', value: 'session-token' }] } } };
  const model = { id: 'openai/gpt-6-luna', providerMetadata: { multi_agent: { enabled: true }, tools: [tool] } };
  const native = agentProviderRequest(model);
  const include = ['reasoning.encrypted_content'];
  assert.deepEqual(native, { providerMetadata: { openai: { ...model.providerMetadata, include } }, headers: { 'OpenAI-Beta': 'responses_multi_agent=v1' } });
  assert.deepEqual(agentProviderRequest({ id: 'cerebras/gpt-oss-120b', providerMetadata: { reasoning_effort: 'high', seed: 0 } })?.providerMetadata,
    { cerebras: { reasoning_effort: 'high', seed: 0 } });
  assert.equal(agentProviderRequest({ id: 'cerebras/llama-3.1-8b', providerMetadata: { reasoning_effort: 'high' } }), undefined);
  assert.deepEqual(agentProviderRequest({ id: 'openai/gpt-4.1-mini', providerMetadata: {} })?.providerMetadata, { openai: { include } });

  const source = { ...fixture, model, models: [model] };
  const data = saveAgentDefinition(emptyAgentData(), [], source, undefined, 'session-opts');
  const serialized = serializeAgentData(data);
  assert.doesNotMatch(serialized, /session-token/);
  const [saved] = readAgentData(serialized).local;
  assert.deepEqual(saved.definition.model, saved.definition.models[0]);
  const environment = saved.definition.model.providerMetadata.tools[0].environment;
  assert.deepEqual(environment.skills, tool.environment.skills);
  assert.deepEqual(environment.network_policy.domain_secrets, [{ domain: 'example.test', name: 'TOKEN' }]);
  assert.deepEqual(agentProviderRequest(saved.definition.models[0]).providerMetadata.openai.tools[0].environment.skills, tool.environment.skills);
  assert.equal(data.local[0].definition.model.providerMetadata.tools[0].environment.network_policy.domain_secrets[0].value, 'session-token');
});

test('adding a Shell skill for all OpenAI models preserves their own selections and version pins', () => {
  const shell = skills => ({ tools: [{ type: 'shell', environment: { type: 'container_auto', ...(skills && { skills }) } }] });
  const pinned = { type: 'skill_reference', skill_id: 'skill_shared', version: '2' };
  const other = { type: 'skill_reference', skill_id: 'skill_other' };
  const added = { type: 'skill_reference', skill_id: 'skill_shared' };
  const models = [{ id: 'openai/one', providerMetadata: shell([pinned]) }, { id: 'openai/two', providerMetadata: shell([other]) }];
  const edited = patchAgentProviderModels(models, 'openai', shell(), shell([added]));
  assert.deepEqual(edited.map(model => model.providerMetadata), [shell([pinned]), shell([other, added])]);
});

test('nested edits keep unrelated audio and icon metadata and preserve other extensions', () => {
  const source = { ...fixture, icons: [{ ...fixture.icons[0], mimeType: 'image/svg+xml', sizes: ['any'], future: 'kept' }],
    speech: { ...fixture.speech, outputFormat: { ...fixture.speech.outputFormat, channels: 1 }, future: { enabled: true } } };
  const draft = createAgentDraft(source);
  const edited = saveAgentDraft({ ...draft, owner: '', argumentHint: ' Ask about the result ', tags: ['docs'],
    icons: [{ ...draft.icons[0], theme: 'dark' }], transcription: { id: 'provider/asr', type: 'transcription' },
    speech: { ...draft.speech, speed: '1.25', mime: 'audio/pcm', rate: '16000' } }, source);
  assert.deepEqual(edited.icons, [{ ...source.icons[0], theme: 'dark' }]);
  assert.deepEqual(edited.speech, { ...source.speech, speed: 1.25, outputFormat: { type: 'audio/pcm', rate: 16000, channels: 1 } });
  assert.deepEqual(edited.transcription, { id: 'provider/asr', type: 'transcription' });
  assert.equal(Object.hasOwn(edited, 'owned_by'), false);
  assert.deepEqual(edited.tags, ['docs']);
  assert.equal(edited.argumentHint, 'Ask about the result');
  assert.deepEqual(edited.responseFormat, source.responseFormat);
  assert.deepEqual(edited.futureField, source.futureField);
});

test('icon sources prefer the active scheme and skip invalid or mismatched images', () => {
  const icons = [{ src: '/plain.svg' }, { src: 'https://example.test/light.svg', theme: 'light' },
    { src: 'javascript:alert(1)', theme: 'dark' }, { src: 'https://a:b@example.test/dark.svg', theme: 'dark' },
    { src: 'data:image/png;base64,abc', theme: 'dark' }, null];
  assert.deepEqual(agentIconSources(icons, 'dark'), ['data:image/png;base64,abc', '/plain.svg']);
  assert.deepEqual(agentIconSources(icons, 'light'), ['https://example.test/light.svg', '/plain.svg']);
});

test('sample override and reset keep the sample identity and role assignment', () => {
  const base = setRoleAssignment(emptyAgentData(), role, defaultAgentKey(role));
  const entries = buildAgentCatalog(config, base);
  const definition = { ...fixture, instructions: 'A local override.' };
  const data = readAgentData(JSON.stringify(saveAgentDefinition(base, entries, definition, entries[0])));
  const [edited] = buildAgentCatalog(config, data);
  assert.equal(fixture.instructions, 'Use the supplied context.');
  assert.equal(edited.key, 'sample:stable-sample');
  assert.equal(edited.overridden, true);
  assert.deepEqual(edited.definition, definition);
  const reset = removeAgentChange(data, edited);
  const [restored] = buildAgentCatalog(config, reset);
  assert.equal(restored.overridden, false);
  assert.equal(restored.definition, fixture);
  assert.equal(roleAssignment(reset, role), restored.key);
  assert.throws(() => saveAgentDefinition(base, entries, { ...fixture, name: 'Renamed' }, entries[0]), /cannot be changed/);
});

test('saved selector overrides and sample assignments load under the SelectAgent identity', () => {
  const definition = { ...fixture, name: 'SelectFavoriteAgent', instructions: 'My selector instructions.' };
  const local = [{ id: 'select-favorite', definition: { ...fixture, name: 'Custom agent' } }];
  const data = readAgentData(JSON.stringify({ ...emptyAgentData(), local,
    overrides: [{ id: 'select-favorite', definition }, sample],
    assignments: { 'select-favorite': 'sample:select-favorite', 'conversation-name': 'sample:select-favorite', chat: 'local:select-favorite' },
  }));
  assert.deepEqual(data.local, local);
  assert.deepEqual(data.overrides, [{ id: 'select-agent', definition }, sample]);
  assert.deepEqual(data.assignments, { 'select-agent': 'sample:select-agent', 'conversation-name': 'sample:select-agent', chat: 'local:select-favorite' });
  const entries = buildAgentCatalog(appAgents, data);
  const selector = assignedAgent({ config: appAgents, data, entries }, 'select-agent');
  assert.deepEqual(selector, { ...definition, name: 'SelectAgent' });
  assert.deepEqual(readAgentData(serializeAgentData(data)), data);
});

test('selector migration preserves explicit Off and custom targets, and existing new IDs take precedence', () => {
  for (const assignment of [null, 'local:custom']) {
    const data = readAgentData(JSON.stringify({ ...emptyAgentData(), assignments: { 'select-favorite': assignment } }));
    assert.deepEqual(data.assignments, { 'select-agent': assignment });
  }
  const currentOverride = { id: 'select-agent', definition: { ...fixture, name: 'SelectAgent' } };
  const data = readAgentData(JSON.stringify({ ...emptyAgentData(),
    overrides: [{ id: 'select-favorite', definition: fixture }, currentOverride],
    assignments: { 'select-favorite': 'local:custom', 'select-agent': null },
  }));
  assert.deepEqual(data.overrides, [currentOverride]);
  assert.deepEqual(data.assignments, { 'select-agent': null });
});

test('renaming preserves local identity; deletion never substitutes a similarly named agent', () => {
  let data = emptyAgentData();
  const entries = buildAgentCatalog(config, data);
  assert.throws(() => saveAgentDefinition(data, entries, { ...fixture, name: 'exampleagent' }, undefined, 'local-id'), /already exists/);
  data = saveAgentDefinition(data, entries, { ...fixture, name: 'Custom' }, undefined, 'same-id');
  const local = buildAgentCatalog(config, data).find((entry) => entry.source === 'local');
  data = setRoleAssignment(data, role, local.key);
  data = saveAgentDefinition(data, [local, ...entries], { ...local.definition, name: 'Renamed' }, local);
  assert.equal(buildAgentCatalog(config, data).find((entry) => entry.key === local.key).definition.name, 'Renamed');
  data = removeAgentChange(data, local);
  data = saveAgentDefinition(data, entries, { ...fixture, name: 'Renamed' }, undefined, 'new-id');
  assert.equal(roleAssignment(data, role), local.key);
  assert.equal(buildAgentCatalog(config, data).some((entry) => entry.key === local.key), false);
  data = readAgentData(JSON.stringify(setRoleAssignment(data, role, null)));
  assert.equal(roleAssignment(data, role), null);
  assert.equal(roleAssignment(setRoleAssignment(data, role, undefined), role), undefined);
});
