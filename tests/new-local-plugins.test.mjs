import assert from 'node:assert/strict';
import test from 'node:test';
import { activeChatTools, agentEditorPluginId, agentRuntimePluginId, googleMultiSpeakerPluginId, localPluginAvailability,
  localPlugins, runLocalTool } from '../packages/chat/src/localPlugins.ts';
import { buildAgentCatalog, emptyAgentData, removeAgentChange, requireLocalAgent, saveAgentDefinition } from '../packages/chat/src/agentCatalog.ts';
import { createAgentBackend } from '../packages/gateway/src/index.ts';

const plugins = [agentRuntimePluginId, agentEditorPluginId, googleMultiSpeakerPluginId];
const capabilities = { runtimeConfigured: true, runtimeEnabled: true, agentEditor: true, transcriptFiles: true };
const active = (ids, caps = capabilities) => activeChatTools({ mode: 'gateway', endpoint: '/api/chat' }, ids, false, [], false, undefined, true, caps);
const tools = active(plugins);
const call = (name, input, context) => runLocalTool(tools.find(tool => tool.definition.name === `local_${name}`), input, { catalog: [], history: [], ...context });
async function result(...args) {
  const output = await call(...args);
  assert.equal(output.isError, undefined, JSON.stringify(output));
  return output.structuredContent;
}

test('Google Multi Speaker synthesizes a saved transcript with scalar voice selections', async () => {
  const input = [{ type: 'user_input', content: ['Jane', 'Joe'].map(speaker => ({ type: 'text', text: ' Hello! ',
    annotations: [{ type: 'speech_metadata', speaker, style: 'calm' }] })) }];
  const blob = new Blob([JSON.stringify(input)], { type: 'application/json' });
  const audio = new Blob(['wave'], { type: 'audio/wav' });
  const model = 'google/gemini-3.8-flash-tts';
  const clips = [], calls = [];
  const voiceArgs = { fileId: 'transcript-1', firstVoice: 'Kore', secondVoice: 'Puck' };
  const context = { transcriptFiles: { read: async id => id === 'transcript-1' ? { id, name: 'Dialogue.json', blob } : undefined },
    transcriptSpeech: {
      catalog: [{ id: model, type: 'speech' }],
      async generate(route, request) {
        calls.push({ route, request });
        return { audio, format: 'wav', model, timestamp: '2026-12-01T00:00:00Z', warnings: [] };
      },
      library: { save: async clip => clips.push(clip) },
    } };
  const output = await result('google_multi_speaker_synthesize', voiceArgs, context);
  assert.equal(output.savedIn, 'My speech');
  assert.equal(output.clipId, clips[0].id);
  assert.equal(clips[0].title, 'Dialogue');
  assert.equal(clips[0].audio, audio);
  assert.equal(calls[0].route, '/api/speech');
  assert.deepEqual(JSON.parse(calls[0].request.text), input);
  assert.deepEqual(calls[0].request.providerOptions.google.generation_config.speech_config.speakers, [
    { speaker: 'Jane', voice: 'Kore' }, { speaker: 'Joe', voice: 'Puck' },
  ]);
  assert.equal(calls[0].request.outputFormat, 'wav');
  assert.equal(output.audio, undefined);
  assert.equal((await call('google_multi_speaker_synthesize', { ...voiceArgs, firstVoice: 'not-a-voice' }, context)).isError, true);
  assert.equal((await call('google_multi_speaker_synthesize', { ...voiceArgs, fileId: 'missing' }, context)).isError, true);
  assert.equal(calls.length, 1);
});

test('new local plugins are independent and capability-gated, with non-scalar arguments only for Structure schemas and the Memory view range', () => {
  assert.deepEqual(active([]), []);
  for (const id of plugins) {
    const expected = localPlugins.find(plugin => plugin.id === id).tools.map(tool => tool.definition.name);
    assert.deepEqual(active([id]).map(tool => tool.definition.name), expected);
  }
  const disabled = { ...capabilities, runtimeEnabled: false };
  const unavailable = { ...disabled, runtimeConfigured: false, agentEditor: false, transcriptFiles: false };
  assert.equal(localPluginAvailability(agentRuntimePluginId, disabled), 'disabled');
  assert.equal(localPluginAvailability(agentRuntimePluginId, unavailable), 'hidden');
  assert.equal(localPluginAvailability(agentRuntimePluginId, capabilities), 'enabled');
  assert.deepEqual(active(plugins, disabled), tools.filter(tool => tool.plugin.id !== agentRuntimePluginId));
  assert.deepEqual(active(plugins, unavailable), []);
  for (const plugin of localPlugins) for (const { definition: { name, inputSchema } } of plugin.tools) {
    assert.equal(inputSchema.additionalProperties, false);
    const isMemoryView = name === 'local_memory_view';
    if (isMemoryView) {
      const { description, ...range } = inputSchema.properties.view_range ?? {};
      assert.deepEqual(range, { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer' } });
      assert.ok(!inputSchema.required?.includes('view_range'), 'Memory view range must be optional');
    }
    for (const [key, property] of Object.entries(inputSchema.properties)) {
      if (isMemoryView && key === 'view_range') continue;
      if (key === 'schema' && (name === 'local_structure_create' || name === 'local_structure_validate')) assert.equal(property.type, 'object');
      else assert.match(property.type, /^(string|integer|number|boolean)$/, `${name}.${key} must be a scalar`);
    }
  }
});

const definition = { name: 'Local greeter', description: 'Draft a greeting', instructions: 'Be brief.' };
const configured = { defaults: [{ id: 'sample-id', definition: { ...definition, name: 'Built-in' } }] };

test('Agent Editor composes local definitions with separate model and tag tools, without accepting raw objects', async () => {
  let data = emptyAgentData();
  const read = () => buildAgentCatalog(configured, data);
  const agentEditor = { read, create(value) {
    data = saveAgentDefinition(data, read(), value, undefined, 'new-id');
    return 'local:new-id';
  }, update(agentId, change) {
    const entry = requireLocalAgent(read(), agentId);
    data = saveAgentDefinition(data, read(), change(entry.definition), entry);
  }, remove(agentId) { data = removeAgentChange(data, requireLocalAgent(read(), agentId)); } };
  const edit = (name, args) => result(`agent_editor_${name}`, args, { agentEditor });
  const fail = async (name, args) => assert.equal((await call(`agent_editor_${name}`, args, { agentEditor })).isError, true);
  assert.deepEqual(await edit('list', {}), { agents: [] });
  await fail('create', { ...definition, tags: ['raw'] });
  await fail('create', { ...definition, instructions: { text: 'raw' } });
  const { agentId } = await edit('create', definition);
  await fail('delete', { agentId: 'sample:sample-id' });
  await fail('update', { agentId: 'remote:new-id', name: 'No' });
  await edit('add_model', { agentId, modelId: 'openai/example' });
  await edit('add_model', { agentId, modelId: 'google/example', modelType: 'language' });
  await edit('remove_model', { agentId, index: 1 });
  await edit('add_tag', { agentId, tag: 'greetings' });
  await edit('add_tag', { agentId, tag: 'temporary' });
  await edit('remove_tag', { agentId, tag: 'temporary' });
  await edit('update', { agentId, description: 'Revised greeting' });
  assert.deepEqual(await edit('read', { agentId }), { agentId, ...definition, description: 'Revised greeting', tags: ['greetings'],
    models: [{ index: 1, modelId: 'google/example', type: 'language' }] });
  await edit('delete', { agentId });
  assert.deepEqual(await edit('list', {}), { agents: [] });
  assert.equal(read()[0].source, 'sample');
});

test('Agent Runtime uses a single unary Agent backend request and keeps the original JSON in MCP structured content', async () => {
  const modelId = 'openai/example';
  const inline = { ...definition, model: { id: modelId } };
  const response = { id: 'resp_example', object: 'response', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello.' }] }],
    usage: { input_tokens: 1 }, extra: { preserved: [true, null] } };
  let count = 0;
  const backend = createAgentBackend(new URL('https://agent.example.test/service/'), request => {
    assert.deepEqual(request, { kind: 'chat', modelIds: [modelId] });
    return { 'x-openai-key': 'test-credential' };
  }, async (url, init) => {
    count++;
    assert.equal(url, 'https://agent.example.test/service/v1/responses');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.get('x-openai-key'), 'test-credential');
    assert.equal(init.headers.get('accept'), 'application/json');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(JSON.parse(init.body), { agent: inline, input: 'Say hello', stream: false });
    return Response.json(response);
  });
  const agentRuntime = { read: () => buildAgentCatalog(configured, saveAgentDefinition(emptyAgentData(), [], inline, undefined, 'id')),
    run: (definition, input) => backend.runAgent({ definition, modelIds: [modelId] }, input) };
  assert.deepEqual((await result('agent_runtime_list', {}, { agentRuntime })).agents.map(agent => agent.agentId), ['local:id']);
  assert.equal((await call('agent_runtime_run', { agentId: 'sample:sample-id', input: 'Say hello' }, { agentRuntime })).isError, true);
  assert.equal((await call('agent_runtime_run', { agentId: 'local:id', input: 'Say hello' }, {})).isError, true);
  assert.deepEqual(await call('agent_runtime_run', { agentId: 'local:id', input: 'Say hello' }, { agentRuntime }), { content: [], structuredContent: response });
  assert.equal(count, 1);
});

test('Google Multi Speaker edits the same JSON file with documented content only, using scalar turn operations', async () => {
  const rows = new Map([['unrelated', { id: 'unrelated', name: 'other.json', blob: new Blob(['{"input":[]}']) }]]);
  const transcriptFiles = {
    async list() { return [...rows.values()]; }, async read(id) { return rows.get(id); },
    async create(blob) { const row = { id: 'draft', name: blob.name, blob }; rows.set(row.id, row); return row; },
    async edit(id, change) {
      const row = rows.get(id);
      if (!row) throw new Error('Local library file not found.');
      const next = { ...row, blob: await change(row) };
      rows.set(id, next);
      return next;
    },
  };
  const edit = (name, args) => result(`google_multi_speaker_${name}`, args, { transcriptFiles });
  const fail = async (name, args) => assert.equal((await call(`google_multi_speaker_${name}`, args, { transcriptFiles })).isError, true);
  assert.deepEqual(await edit('list', {}), { transcripts: [] });
  const { fileId, fileName } = await edit('create', { fileName: 'Dialogue' });
  assert.equal(fileName, 'Dialogue.json');
  assert.deepEqual((await edit('read', { fileId })).input, [{ type: 'user_input', content: [] }]);
  await edit('append_turn', { fileId, speaker: 'Joe', text: '  Hello <short pause> Jane!  ', style: 'cheerful' });
  await edit('insert_turn', { fileId, position: 1, speaker: 'Jane', text: 'Hello Joe!' });
  await edit('append_turn', { fileId, speaker: 'Joe', text: 'Delete me' });
  await edit('delete_turn', { fileId, position: 3 });
  await edit('update_turn', { fileId, position: 1, style: 'calm' });
  await edit('update_turn', { fileId, position: 2, style: '' });
  await edit('rename_speaker', { fileId, speaker: 'Joe', newSpeaker: 'Alex' });
  await fail('append_turn', { fileId, speaker: 'Third speaker', text: 'No' });
  await fail('insert_turn', { fileId, position: 0, speaker: 'Jane', text: 'No' });
  await fail('update_turn', { fileId, position: 10, text: 'No' });
  await fail('update_turn', { fileId, position: 1, style: ['raw input'] });
  await fail('append_turn', { fileId: 'unrelated', speaker: 'Jane', text: 'No' });
  await fail('read', { fileId: 'different-profile-file' });
  const expected = [{ type: 'user_input', content: [
    { type: 'text', text: 'Hello Joe!', annotations: [{ type: 'speech_metadata', speaker: 'Jane', style: 'calm' }] },
    { type: 'text', text: '  Hello <short pause> Jane!  ', annotations: [{ type: 'speech_metadata', speaker: 'Alex' }] },
  ] }];
  assert.equal(rows.size, 2);
  assert.equal(rows.get(fileId).blob.type, 'application/json');
  assert.deepEqual(JSON.parse(await rows.get(fileId).blob.text()), expected);
  assert.deepEqual((await edit('read', { fileId })).input, expected);
  assert.deepEqual(await edit('list', {}), { transcripts: [{ fileId, fileName, turnCount: 2, speakers: ['Jane', 'Alex'] }] });
});
