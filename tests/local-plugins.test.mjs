import assert from 'node:assert/strict';
import test from 'node:test';
import { activeChatTools, filterLocalToolReplay, localLocationPluginId, runLocalTool } from '../packages/chat/src/localPlugins.ts';
import { defaultChatPreferences, normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { buildRequestContext, withRequestContext } from '../packages/chat/src/chatContext.ts';
import { createConversationSearch } from '../packages/chat/src/conversationSearch.ts';
import { createSkillDiscovery, readSkillCatalog } from '../packages/chat/src/skillDiscovery.ts';
import { exportSkillZip, defaultSkillVersion } from '../packages/chat/src/skillBundles.ts';
import { resolveSkillTool } from '../packages/chat/src/skillTools.ts';

const gateway = { mode: 'gateway', endpoint: '/api/chat' };
const direct = { mode: 'direct', endpoint: '/v1/responses' };
const selected = ['local-artificial-intelligence', 'local-conversations'];
const tools = activeChatTools(gateway, selected, true, []);

test('AI and Chat History tools preserve AIHappey names, types, required parameters, and region enum', () => {
  const contract = Object.fromEntries(tools.map(({ definition: { name, inputSchema: { type, properties, required } } }) => {
    assert.equal(type, 'object');
    return [name, [Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, value.type])), required ?? null]];
  }));
  assert.deepEqual(contract, {
    local_ai_providers_list: [{ country: 'string', inferenceRegion: 'string', limit: 'integer' }, []],
    local_ai_provider_countries_list: [{}, []],
    local_ai_providers_search: [{ query: 'string', country: 'string', inferenceRegion: 'string', limit: 'integer' }, ['query']],
    local_ai_models_search: [{ query: 'string', provider: 'string', type: 'string', limit: 'integer' }, ['query', 'limit']],
    local_ai_models_list_by_provider: [{ provider: 'string', type: 'string', limit: 'integer' }, ['provider']],
    local_conversations_list_all: [{}, null],
    local_conversations_search_text: [{ query: 'string', limit: 'number' }, ['query']],
    local_conversations_get_conversation: [{ conversationId: 'string' }, ['conversationId']],
    local_conversations_delete_conversation: [{ conversationId: 'string' }, ['conversationId']],
  });
  assert.deepEqual(tools[0].definition.inputSchema.properties.inferenceRegion.enum,
    ['World', 'Europe', 'Americas', 'Asia', 'Africa', 'Oceania']);
});

test('local plugins are opt-in and history-scoped on Gateway and all three Direct routes', () => {
  const mcp = { settingsKey: 'mcp_fixture_lookup', description: 'Fixture lookup', inputSchema: { type: 'object' },
    remoteName: 'lookup', server: { id: 'fixture', title: 'Fixture', path: '/fixture', provider: 'openai' } };
  for (const route of [gateway, direct, { ...direct, endpoint: '/v1/messages' }, { ...direct, endpoint: '/v1/chat/completions' }]) {
    assert.deepEqual(activeChatTools(route, [], true, []), []);
    assert.deepEqual(activeChatTools(route, selected, false, []), tools.filter(tool => !tool.plugin.requiresHistory));
    assert.deepEqual(activeChatTools(route, selected, true, [mcp]), [...tools, { source: 'mcp', tool: mcp,
      definition: { name: 'lookup', description: mcp.description, inputSchema: mcp.inputSchema, outputSchema: undefined } }]);
  }
  assert.deepEqual(normalizeChatPreferences({ delay: 496, plugins: [...selected, selected[0], 'unregistered'] }),
    { ...defaultChatPreferences, delay: 500, plugins: selected });
  assert.deepEqual(normalizeChatPreferences({ delay: -1, plugins: null, convertAttachmentsToText: true,
    remoteSkillIds: ['openai/skill_1', false, '  ', 'openai/skill_1', 'anthropic/skill_2'] }),
    { ...defaultChatPreferences, delay: 0, remoteSkillIds: ['openai/skill_1', 'anthropic/skill_2'], fileRead: { enabled: true, execution: 'client' } });
});

test('preferences only restore supported sidebar pins', () => {
  assert.deepEqual(normalizeChatPreferences({ pinnedViews: ['files', 'providers', 'chat', 'providers', 'models', 'files', 'skills', false] }).pinnedViews,
    ['models', 'providers', 'files']);
  assert.deepEqual(normalizeChatPreferences({ pinnedViews: 'models' }).pinnedViews, []);
});

test('catalog handlers search provider and model metadata, preserve filters, and reject invalid calls', async () => {
  const catalog = [
    { id: 'openai/test', name: 'Résumé Chat', type: 'language', provider: 'openai', tags: ['tools'], description: 'Extract key points from reports.' },
    { id: 'openai/image', name: 'Test Image', type: 'image', provider: 'openai', tags: [] },
    { id: 'unknown/vector', name: 'Vector', type: 'embedding', provider: 'unknown', tags: [] },
  ];
  const call = (name, args) => runLocalTool(tools.find(tool => tool.definition.name === name), args, { catalog, history: [] });
  const listed = await call('local_ai_providers_list', { country: 'us', inferenceRegion: 'world' });
  assert.deepEqual(listed.structuredContent.items.map(item => item.key), ['openai']);
  const searchProviders = args => call('local_ai_providers_search', args).then(hit => hit.structuredContent);
  assert.deepEqual(await searchProviders({ query: 'valuab OpenAI', country: 'US', inferenceRegion: 'World', limit: 1 }), listed.structuredContent);
  assert.equal((await searchProviders({ query: 'valuab OpenAI', country: 'NL' })).total, 0);
  assert.equal((await searchProviders({ query: 'anthropic' })).total, 0); // Directory-only providers are not returned.
  assert.equal((await searchProviders({ query: 'unk' })).items[0].key, 'unknown');
  assert.deepEqual((await call('local_ai_provider_countries_list', {})).structuredContent.items, [{ code: 'US', providerCount: 1 }]);
  const searchModels = args => call('local_ai_models_search', { limit: 1, ...args }).then(hit => hit.structuredContent.data);
  assert.deepEqual(await searchModels({ query: 'resum, extract TOOLS', provider: 'OpenAI', type: 'language' }), [catalog[0]]);
  assert.deepEqual(await searchModels({ query: 'resum extract', type: 'image' }), []);
  assert.deepEqual(await searchModels({ query: 'openai', type: 'image' }), [catalog[1]]);
  assert.deepEqual(await searchModels({ query: '---' }), []);
  assert.deepEqual(await searchModels({ query: '', provider: 'OpenAI', type: 'image' }), [catalog[1]]);
  assert.deepEqual((await call('local_ai_models_list_by_provider', { provider: 'OpenAI', type: 'image' })).structuredContent.data, [catalog[1]]);
  assert.equal((await call('local_ai_models_search', { query: 'Test' })).isError, true);
  assert.equal((await call('local_ai_providers_list', { inferenceRegion: 'elsewhere' })).isError, true);
});

test('Chat History tool matches indexed transcript parts and get excludes all non-transcript content', async () => {
  const history = [{ id: 'visible', metadata: { updatedAt: '2026-10-01', internal: 'hidden metadata' }, messages: [
    { id: 'sys', role: 'system', parts: [{ type: 'text', text: 'hidden system message' }] },
    { id: 'user', role: 'user', parts: [{ type: 'text', text: 'A café, juniper, and a cedar bench.' }, { type: 'file', url: 'hidden attachment' },
      { type: 'text', text: 'hidden converted attachment', providerMetadata: { streaik: { attachmentName: 'attached.txt' } } }] },
    { id: 'assistant', role: 'assistant', parts: [{ type: 'text', text: 'Cedar' }, { type: 'text', text: 'Juniper' },
      { type: 'reasoning', text: 'hidden reasoning' }, { type: 'dynamic-tool', output: 'hidden tool result' }] },
  ] }];
  const index = createConversationSearch();
  const call = (name, args) => runLocalTool(tools.find(tool => tool.definition.name === `local_conversations_${name}`), args, {
    catalog: [], history, searchConversationText: (term, limit) => index.searchText(history, term, limit),
  });
  assert.deepEqual((await call('list_all', {})).structuredContent.conversations.map(record => record.id), ['visible']);
  const search = (query, limit) => call('search_text', { query, ...(limit && { limit }) }).then(hit => hit.structuredContent);
  const searches = await search('CED, junip');
  assert.equal(searches.total, 1);
  assert.deepEqual(searches.results[0], { conversationId: 'visible', conversationName: 'A café, juniper, and a cedar bench.',
    messageId: 'user', messageIndex: 1, role: 'user', partIndex: 0, matchIndex: 8, snippet: 'A café, juniper, and a cedar bench.' });
  assert.equal((await search('CAFE')).results[0].matchIndex, 2);
  assert.equal((await search('hidden')).total, 0);
  assert.equal((await search('---')).total, 0);
  assert.equal((await search('edar')).total, 0);
  const capped = await search('cedar', 1);
  assert.equal(capped.total, 2);
  assert.equal(capped.results.length, 1);
  assert.equal((await search('cedar', 100)).limit, 50);
  const got = await call('get_conversation', { conversationId: 'visible' });
  assert.equal(got.structuredContent.messages.length, 2);
  assert.doesNotMatch(JSON.stringify(got), /hidden|attachment|reasoning|dynamic-tool/);
  assert.equal((await call('get_conversation', { conversationId: 'a different profile' })).isError, true);
});

test('Chat History delete protects the active conversation, stays in profile, and reports write failures', async () => {
  const tool = tools.find(tool => tool.definition.name === 'local_conversations_delete_conversation');
  const history = ['active', 'mine', 'blocked'].map(id => ({ id, messages: [] }));
  const deleted = [];
  const call = conversationId => runLocalTool(tool, { conversationId }, { catalog: [], history, activeConversationId: 'active', async deleteConversation(id) {
    if (id === 'blocked') throw new Error('Storage refused the delete.');
    deleted.push(id);
    history.splice(history.findIndex(item => item.id === id), 1);
  } });
  const active = await call('active');
  assert.equal(active.isError, true);
  assert.match(active.content[0].text, /active conversation cannot be deleted/);
  assert.equal((await call('other-profile')).isError, true);
  assert.equal((await call(undefined)).isError, true);
  assert.deepEqual((await call('mine')).structuredContent, { deletedId: 'mine', status: 'deleted' });
  assert.equal((await call('mine')).isError, true);
  assert.equal((await call('blocked')).content[0].text, 'Storage refused the delete.');
  assert.deepEqual(deleted, ['mine']);
});

const skillPlugins = ['skill-search', 'local-skill-editor'];
const skillToolList = activeChatTools(gateway, skillPlugins, false, []);
const skillContract = Object.fromEntries(skillToolList.map(({ definition: { name, inputSchema: { properties, required } } }) =>
  [name, [Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, value.type])), required ?? null]]));
const manifest = { description: 'string', instructions: 'string', license: 'string', compatibility: 'string', allowedTools: 'string' };
const reply = (name, input, context) => runLocalTool(skillToolList.find(tool => tool.definition.name === name), input, { catalog: [], history: [], ...context });

test('Skill Discovery and the local skill editor are opt-in and coexist with configured skills', () => {
  assert.deepEqual(skillContract, {
    activate_discovered_skill: [{ skill_id: 'string' }, ['skill_id']],
    read_discovered_skill_resource: [{ skill_id: 'string', path: 'string' }, ['skill_id', 'path']],
    discover_skills: [{ query: 'string', limit: 'integer' }, null],
    local_skill_editor_list: [{}, null],
    local_skill_editor_inspect: [{ skillId: 'string', version: 'string' }, ['skillId']],
    local_skill_editor_create: [{ name: 'string', ...manifest }, ['name', 'description']],
    local_skill_editor_update_manifest: [{ skillId: 'string', ...manifest }, ['skillId']],
    local_skill_editor_set_metadata: [{ skillId: 'string', key: 'string', value: 'string' }, ['skillId', 'key', 'value']],
    local_skill_editor_remove_metadata: [{ skillId: 'string', key: 'string' }, ['skillId', 'key']],
    local_skill_editor_upsert_file: [{ skillId: 'string', relativePath: 'string', content: 'string', mimeType: 'string' }, ['skillId', 'relativePath', 'content']],
    local_skill_editor_import_local_file: [{ skillId: 'string', localFileName: 'string', relativePath: 'string' }, ['skillId', 'localFileName', 'relativePath']],
    local_skill_editor_delete_file: [{ skillId: 'string', relativePath: 'string' }, ['skillId', 'relativePath']],
    local_skill_editor_restore_version: [{ skillId: 'string', version: 'string' }, ['skillId', 'version']],
    local_skill_editor_delete_skill: [{ skillId: 'string' }, ['skillId']],
  });
  const names = list => list.map(({ definition }) => definition.name);
  assert.deepEqual(defaultChatPreferences.plugins, []);
  assert.deepEqual(normalizeChatPreferences({ plugins: skillPlugins }).plugins, ['local-skill-editor']);
  for (const route of [gateway, direct, { ...direct, endpoint: '/v1/messages' }, { ...direct, endpoint: '/v1/chat/completions' }]) {
    assert.deepEqual(names(activeChatTools(route, [], true, [], true)), ['activate_skill', 'read_skill_resource']);
    assert.deepEqual(names(activeChatTools(route, skillPlugins, true, [], true)), ['activate_skill', 'read_skill_resource', ...Object.keys(skillContract)]);
    assert.deepEqual(names(activeChatTools(route, skillPlugins, true, [], false, undefined, false)),
      Object.keys(skillContract).filter(name => name.startsWith('local_skill_editor_')));
  }
});

test('Skill editor works only on local packages and preserves manifest versions and binary files', async () => {
  let library = [];
  const pdf = new Blob([Uint8Array.of(37, 80, 68, 70, 255)], { type: 'application/pdf' });
  const skillEditor = { read: () => library, async update(change) { library = change(library); }, async readFile(name) {
    if (name !== 'handbook.pdf') throw new Error('Local file not found.');
    return pdf;
  } };
  const call = async (name, input) => reply(`local_skill_editor_${name}`, input, { skillEditor });
  const ok = async (name, input) => {
    const result = await call(name, input);
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result.structuredContent;
  };
  const invalid = async (name, input) => assert.equal((await call(name, input)).isError, true);
  await invalid('create', { name: 'Escaping/Folder', description: 'Example' });
  await invalid('create', { name: 'checklist', description: 'Example', metadata: { author: 42 } });
  const { skillId } = await ok('create', { name: 'checklist', description: 'Inventory checklist', instructions: 'Original instructions.',
    allowedTools: 'read_resource' });
  await ok('set_metadata', { skillId, key: 'author', value: 'Warehouse' });
  assert.deepEqual((await ok('list', {})).skills.map(({ skillId, enabled }) => [skillId, enabled]), [[skillId, false]]);
  await invalid('create', { name: 'checklist', description: 'Duplicate' });
  await invalid('update_manifest', { skillId: 'openai/skill_1', description: 'Remote edit' });
  await invalid('upsert_file', { skillId, relativePath: '../no.txt', content: 'No' });
  await invalid('upsert_file', { skillId, relativePath: 'references/SKILL.md', content: 'No' });
  await ok('upsert_file', { skillId, relativePath: 'references/empty.txt', content: '' });
  await ok('import_local_file', { skillId, localFileName: 'handbook.pdf', relativePath: 'assets/handbook.pdf' });
  assert.equal(defaultSkillVersion(library[0]).files[1].data, pdf);
  assert.equal((await ok('update_manifest', { skillId: 'checklist', instructions: '', description: 'Revised inventory checklist' })).version, '3');
  await ok('delete_file', { skillId, relativePath: 'references/empty.txt' });
  await invalid('delete_file', { skillId, relativePath: 'SKILL.md' });
  await invalid('delete_file', { skillId, relativePath: 'missing.txt' });
  assert.equal((await ok('inspect', { skillId })).body, '');
  const before = await ok('inspect', { skillId, version: '2' });
  assert.equal(before.body, 'Original instructions.');
  assert.deepEqual(before.frontmatter.metadata, { author: 'Warehouse' });
  assert.equal(before.frontmatter['allowed-tools'], 'read_resource');
  assert.deepEqual(before.files.map(({ relativePath }) => relativePath), ['SKILL.md', 'references/empty.txt', 'assets/handbook.pdf']);
  await ok('remove_metadata', { skillId, key: 'author' });
  assert.equal((await ok('inspect', { skillId })).frontmatter.metadata?.author, undefined);
  assert.equal((await ok('restore_version', { skillId, version: '2' })).version, '5');
  const restored = await ok('inspect', { skillId });
  assert.equal(restored.body, before.body);
  assert.deepEqual(restored.versions, ['1', '2', '3', '4', '5']);
  assert.deepEqual(restored.files, before.files);
  assert.equal((await ok('delete_skill', { skillId })).deletedSkillId, skillId);
  assert.deepEqual((await ok('list', {})).skills, []);
});

test('Skill Discovery browses and ranks local and paged Gateway metadata; activation and resources are turn-scoped', async () => {
  const signal = new AbortController().signal;
  const localBundle = { metadata: { name: 'inventory-guide', description: 'Count warehouse stock.' }, instructions: 'Count by shelf.',
    files: [{ path: 'references/guide.txt', data: new Blob(['Color tags']) }] };
  const local = [{ id: 'local:inventory', enabled: false, defaultVersion: 1, versions: [{ ...localBundle, version: 1, createdAt: 0 }] }];
  const remoteBundle = { metadata: { name: 'shipping-guide', description: 'Pack outgoing deliveries.' }, instructions: 'Pack by route.', files: [] };
  const remoteSkill = { id: 'openai/skill_ship', ...remoteBundle.metadata, default_version: '1', latest_version: '1' };
  const pages = [];
  let downloads = 0;
  const remote = { readCatalog: signal => readSkillCatalog(async ({ after }) => {
    pages.push(after);
    return after === 'next' ? { data: [remoteSkill], has_more: false } : { data: [], has_more: true, last_id: 'next' };
  }, [], undefined, false, signal), async download(id) {
    assert.equal(id, remoteSkill.id);
    downloads++;
    return exportSkillZip(remoteBundle);
  } };
  const turn = createSkillDiscovery(local, remote);
  const args = { searchSkills: (query, limit) => turn.search(query, limit, signal) };
  const browse = (await reply('discover_skills', {}, args)).structuredContent;
  assert.deepEqual(browse.skills.map(skill => [skill.origin, skill.skill_id]), [['local', local[0].id], ['remote', remoteSkill.id]]);
  assert.deepEqual(pages, [undefined, 'next']);
  const ranked = (await reply('discover_skills', { query: 'wareh stock pack', limit: 1 }, args)).structuredContent;
  assert.equal(ranked.skills.length, 1);
  assert.equal(ranked.skills[0].skill_id, local[0].id);
  assert.equal(downloads, 0);
  const run = (name, id, path, discovery = turn) => resolveSkillTool(name, { skill_id: id, path }, local, undefined, signal, discovery);
  assert.equal((await run('read_discovered_skill_resource', local[0].id, 'references/guide.txt')).isError, true);
  assert.equal((await run('activate_discovered_skill', local[0].id)).structuredContent.skill.instructions, 'Count by shelf.');
  assert.equal((await run('read_discovered_skill_resource', local[0].id, 'references/guide.txt')).structuredContent.skillResource.text, 'Color tags');
  assert.equal((await run('activate_discovered_skill', remoteSkill.id)).structuredContent.skill.instructions, 'Pack by route.');
  assert.equal(downloads, 1);
  assert.equal((await run('activate_discovered_skill', 'openai/other')).isError, true);
  assert.equal((await run('read_discovered_skill_resource', local[0].id, 'references/guide.txt', createSkillDiscovery(local))).isError, true);
  assert.equal((await resolveSkillTool('activate_skill', { skill_id: local[0].id }, local, undefined, signal)).isError, true);
  assert.equal(local[0].enabled, false);
});

test('discovery results replay only on the originating turn and still need API Chat approval', () => {
  const definitions = skillToolList.map(tool => tool.definition);
  const part = name => ({ type: 'dynamic-tool', toolName: name, toolCallId: name, state: 'output-available',
    input: { skill_id: 'local:unselected' }, output: { fixture: true }, approval: { id: 'fixture', approved: true } });
  const parts = [part('discover_skills'), part('activate_discovered_skill')];
  delete parts[1].approval;
  const messages = [{ id: 'assistant', role: 'assistant', parts }];
  const calls = new Set(['discover_skills', 'activate_discovered_skill']);
  assert.deepEqual(filterLocalToolReplay(messages, definitions, true, new Set(), undefined, false, calls)[0].parts, [parts[0]]);
  assert.equal(filterLocalToolReplay(messages, definitions, false, new Set(), undefined, false, calls)[0].parts.length, 2);
  assert.deepEqual(filterLocalToolReplay(messages, definitions, false), []);
  assert.deepEqual(filterLocalToolReplay(messages, [], false, new Set(), undefined, false, calls), []);
});

test('Location only reads on a valid tool call with an enabled browser lookup', async () => {
  const route = { mode: 'gateway', endpoint: '/api/chat' };
  const base = { catalog: [], history: [] };
  const location = { latitude: 52.25, longitude: 5.125, accuracy: 30 };
  assert.deepEqual(activeChatTools(route, [], false, []), []);
  const [tool] = activeChatTools(route, [localLocationPluginId], false, []);
  assert.equal(tool.definition.name, 'get_current_location');
  let calls = 0;
  const context = { ...base, readLocation: async () => { calls++; return { location }; } };
  assert.equal((await runLocalTool(tool, { extra: true }, context)).isError, true);
  assert.equal(calls, 0);
  assert.equal((await runLocalTool(tool, {}, base)).isError, true);
  assert.deepEqual(await runLocalTool(tool, {}, context), { content: [], structuredContent: location });
  assert.equal(calls, 1);
  for (const [issue, message] of [['denied', /denied/], ['unavailable', /not be determined/], ['timeout', /timed out/]]) {
    const error = await runLocalTool(tool, {}, { ...base, readLocation: async () => ({ issue }) });
    assert.equal(error.isError, true);
    assert.equal(error.structuredContent, undefined);
    assert.match(error.content[0].text, message);
  }
});

test('context is request-only and disabled local results do not leak through replay', () => {
  const context = buildRequestContext('Streak', 'nl', true);
  const mcpPart = { type: 'dynamic-tool', toolCallId: 'mcp', toolName: 'mcp_fixture_lookup', state: 'output-available', output: 'legacy text' };
  const localPart = { type: 'tool-local_conversations_get_conversation', toolCallId: 'local', state: 'output-available', output: 'local-private-text' };
  const pending = { type: 'dynamic-tool', toolCallId: 'pending', toolName: 'local_conversations_search_text', state: 'input-available' };
  const messages = [{ id: 'answer', role: 'assistant', parts: [mcpPart, localPart, pending] }];
  const requested = withRequestContext(filterLocalToolReplay(messages, tools.map(tool => tool.definition)), context);
  assert.equal(requested[0].role, 'system');
  assert.deepEqual(requested[0].parts.map(part => JSON.parse(part.text)), [context.system, context.user]);
  assert.equal(requested.length, 1);
  const directDefinitions = activeChatTools(direct, selected, true, []).map(tool => tool.definition);
  assert.deepEqual(filterLocalToolReplay(messages, directDefinitions, false)[0].parts, [mcpPart, localPart]);
  assert.deepEqual(filterLocalToolReplay(messages, [], false)[0].parts, [mcpPart]);
  const filtered = filterLocalToolReplay(messages, []);
  assert.deepEqual(filtered, []);
  assert.equal(messages[0].parts.length, 3);
});

test('approved and declined client results replay with signatures only on API chat', () => {
  const base = { type: 'dynamic-tool', toolName: 'mcp_lookup', input: { term: 'query' } };
  const approved = { ...base, toolCallId: 'one', state: 'output-available', output: { result: 'approved' },
    approval: { id: 'first', signature: 'signed-first', approved: true } };
  const declined = { ...base, toolCallId: 'two', state: 'approval-responded', approval: { id: 'second', signature: 'signed-second', approved: false } };
  const abandoned = { ...base, toolCallId: 'three', state: 'approval-requested', approval: { id: 'third', signature: 'signed-third' } };
  const legacyProviderApproval = { ...base, toolCallId: 'old-provider', providerExecuted: true, state: 'approval-responded',
    approval: { id: 'old', signature: 'signed-old', approved: true } };
  const serverResult = { ...base, toolCallId: 'hosted', providerExecuted: true, state: 'output-available', output: 'provider result' };
  const messages = [{ id: 'assistant', role: 'assistant', parts: [approved, declined, abandoned, legacyProviderApproval, serverResult] }];
  assert.deepEqual(filterLocalToolReplay(messages, [])[0].parts, [approved, declined, serverResult]);
  const native = filterLocalToolReplay(messages, [], false)[0].parts;
  assert.deepEqual(native.map(part => part.state), ['output-available', 'output-available', 'output-available']);
  assert.deepEqual(native.map(part => part.output), [{ result: 'approved' }, 'The user declined to run this tool.', 'provider result']);
  assert.doesNotMatch(JSON.stringify(native), /signed-|three|old-provider/);
});

test('API Chat replays client-carried MCP output on approval and drops it on denial', () => {
  const review = { type: 'dynamic-tool', toolName: 'streaik_mcp_result_review', providerExecuted: true, input: { country: 'Poland' },
    toolMetadata: { mcpReviewOutput: 'server preview' } };
  const approved = { ...review, toolCallId: 'approved', state: 'output-available', output: 'client edit',
    approval: { id: 'approved', signature: 'proof', approved: true } };
  const denied = { ...review, toolCallId: 'denied', state: 'approval-responded', output: 'must not be sent',
    approval: { id: 'denied', approved: false } };
  const pending = { ...review, toolCallId: 'pending', state: 'approval-requested', approval: { id: 'pending' } };
  const [message] = filterLocalToolReplay([{ id: 'assistant', role: 'assistant', parts: [approved, denied, pending] }], []);
  assert.deepEqual(message.parts.map(({ toolCallId, output }) => [toolCallId, output]), [['approved', 'client edit'], ['denied', undefined]]);
  assert.equal(message.parts[0].approval.signature, 'proof');
  assert.ok(message.parts.every(part => !('toolMetadata' in part)));
});
