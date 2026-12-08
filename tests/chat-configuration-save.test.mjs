import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyAgentData, readAgentData, saveAgentDefinition, serializeAgentData } from '../packages/chat/src/agentCatalog.ts';
import { hostedChatSkills } from '../packages/chat/src/agentChatSkills.ts';
import { exportPluginZip, importPluginZip, pluginMcpSchema, pluginSchema } from '../packages/chat/src/agentPlugins.ts';
import { inlineAgentSkillZip, inlineSkillBundle } from '../packages/chat/src/agentSkills.ts';
import { agentFromChat, hasChatConfiguration, pluginFromChat } from '../packages/chat/src/chatConfigurationSave.ts';
import { exportSkillZip, importSkillZip } from '../packages/chat/src/skillBundles.ts';

const url = 'https://notes.example.test/mcp';
const bundle = name => ({ metadata: { name, description: 'Summarize notes.' }, instructions: 'Read references/guide.md.',
  files: [{ path: 'references/guide.md', data: new Blob([`Instructions for ${name}.`]) }] });
const local = (name, enabled) => ({ id: name, enabled, defaultVersion: 1, versions: [{ ...bundle(name), version: 1, createdAt: 0 }] });
const snapshot = overrides => ({
  models: [], instructions: 'Help with notes.', description: 'Notes configuration.', localSkills: [], remoteSkillIds: [],
  skillCatalog: [], mcpRecords: [], hostedTools: [], plugins: [], pluginArchives: [], pluginExecution: 'client', ...overrides,
});

test('Plugin Save embeds local, downloaded and pinned skills with their files and writes only official MCP fields', async () => {
  const downloads = [];
  const { plugin, omitted } = await pluginFromChat('team-notes', snapshot({
    tools: [{ type: 'skills', skills: [{ type: 'skill_reference', skill_id: 'azure/pinned', version: '4' },
      { type: 'skill_reference', skill_id: 'azure/latest', version: 'latest' }] },
      { type: 'mcp', server_label: 'notes', server_url: url, allowed_tools: ['list_notes'], execution: 'server',
        headers: { 'X-Tenant': 'public', 'X-Api-Key': 'private', Authorization: 'private' } }],
    modelContext: { policy: { destructiveHint: false } },
    localSkills: [local('local-notes', true), local('disabled', false)],
    remoteSkillIds: ['azure/default', 'azure/pinned'],
    gateway: { listSkillVersions: async id => ({ data: [{ version: '7' }] }), downloadSkill: async (id, version) => {
      downloads.push([id, version]);
      return exportSkillZip(bundle(id.split('/')[1]));
    } },
  }));
  assert.equal(omitted, true);
  assert.deepEqual(downloads, [['azure/pinned', '4'], ['azure/latest', '7'], ['azure/default', undefined]]);
  const roundTrip = await importPluginZip(await exportPluginZip(plugin));
  assert.deepEqual(roundTrip.manifest, { $schema: pluginSchema, name: 'team-notes' });
  assert.deepEqual(roundTrip.diagnostics, []);
  assert.deepEqual(roundTrip.skills.map(skill => skill.metadata.name).sort(), ['default', 'latest', 'local-notes', 'pinned']);
  for (const skill of roundTrip.skills) assert.equal(await skill.files[0].data.text(), `Instructions for ${skill.metadata.name}.`);
  assert.deepEqual(JSON.parse(await roundTrip.files.find(file => file.path === 'mcp.json').data.text()), {
    $schema: pluginMcpSchema, mcpServers: { notes: { type: 'streamable-http', url, headers: { 'X-Tenant': 'public' } } },
  });
});

test('Plugin Save validates the name and does not silently drop an unavailable skill', async () => {
  assert.equal((await pluginFromChat('portable', snapshot())).omitted, false);
  await assert.rejects(pluginFromChat('Invalid NAME', snapshot()), /plugin name/);
  await assert.rejects(pluginFromChat('missing', snapshot({ remoteSkillIds: ['azure/missing'] })), /Connect to the gateway/);
});

test('the Save row requires an active skill, plugin, hosted tool or model context', () => {
  assert.equal(hasChatConfiguration(snapshot({ localSkills: [local('inactive', false)], models: [{ id: 'openai/model' }] })), false);
  assert.equal(hasChatConfiguration(snapshot({ localSkills: [local('active', true)] })), true);
  assert.equal(hasChatConfiguration(snapshot({ remoteSkillIds: ['azure/notes'] })), true);
  assert.equal(hasChatConfiguration(snapshot({ hostedTools: [{ type: 'date_time' }] })), true);
  assert.equal(hasChatConfiguration(snapshot({ tools: [{ type: 'mcp', server_label: 'Notes', server_url: url }] })), true);
});

test('Agent Save retains provider options, MCP settings and versioned links, embedding local skills as a fallback', async () => {
  const originalLink = { type: 'skill_reference', skill_id: 'azure/pinned', version: '9' };
  const definition = await agentFromChat('Team Notes', snapshot({
    models: [{ id: 'anthropic/model', type: 'language' }, { id: 'google/model', type: 'language' }],
    providerSettings: { anthropic: { 'anthropic-version': '2023-06-01', temperature: 0.4 }, google: { generation_config: { temperature: 0.2 } } },
    transport: 'api/chat',
    tools: [{ type: 'skills', skills: [originalLink] }, { type: 'mcp', server_label: 'notes', server_url: url,
      authorization: 'private', headers: { 'X-Tenant': 'public', 'X-Api-Key': 'private' } }, { type: 'function', name: 'browser-only' }],
    localSkills: [local('local-notes', true)], remoteSkillIds: ['azure/latest', 'azure/pinned'],
    modelContext: { execution: 'hosted', policy: { destructiveHint: false }, servers: { [url]: {
      requireApproval: 'always', readOnly: true, allowedTools: ['list_notes'], allowedCallers: ['direct'], deferLoading: false,
    } } },
  }));
  const data = readAgentData(serializeAgentData(saveAgentDefinition(emptyAgentData(), [], definition, undefined, 'notes')));
  const saved = data.local[0].definition;
  assert.equal(saved.transport, 'api/chat');
  assert.equal(saved.models[0].providerHeaders['anthropic-version'], '2023-06-01');
  assert.equal(saved.models[0].providerMetadata.temperature, 0.4);
  assert.equal(saved.models[1].providerMetadata.generation_config.temperature, 0.2);
  assert.equal(saved.mcpClient.policy.destructiveHint, false);
  assert.deepEqual(saved.tools.find(tool => tool.type === 'mcp'), { type: 'mcp', server_label: 'notes', server_url: url, execution: 'server',
    headers: { 'X-Tenant': 'public' }, require_approval: 'always', allowed_tools: { read_only: true, tool_names: ['list_notes'] },
    allowed_callers: ['direct'], defer_loading: false });
  assert.equal(saved.tools.some(tool => tool.name === 'browser-only'), false);
  const [pinned, inline, latest] = saved.tools.find(tool => tool.type === 'skills').skills;
  assert.deepEqual(pinned, originalLink);
  assert.equal((await importSkillZip(inlineAgentSkillZip(inline))).metadata.name, 'local-notes');
  assert.deepEqual(latest, { type: 'skill_reference', skill_id: 'azure/latest' });
});

test('saved hosted skills are available to Gateway agent chat without exposing inline data in the preview', async () => {
  const inline = await inlineSkillBundle(bundle('notes'));
  const reference = { type: 'skill_reference', skill_id: 'azure/pinned', version: '4' };
  const selection = hostedChatSkills([], [{ id: reference.skill_id }], [inline, reference]);
  assert.deepEqual(await selection.load(), [inline, reference]);
  assert.equal(selection.preview[0].source.data, undefined);
  assert.deepEqual(selection.preview[1], reference);
});
