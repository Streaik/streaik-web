import assert from 'node:assert/strict';
import test from 'node:test';
import { forAssistant, forUser, mcpResourceCatalog, readResourceTool, resolveResourceRead } from '../packages/chat/src/mcpChatContext.ts';
import { activeChatTools, filterLocalToolReplay } from '../packages/chat/src/localPlugins.ts';
import { agentResourceRead, enableAgentBuiltInTool, patchAgentTool } from '../packages/chat/src/agentTools.ts';
import { allowsResourceRead, normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { apiChatHostedMcp, apiChatHostedSearchProviders, hostedSearchProviders } from '../packages/gateway/src/hostedMcp.ts';

test('MCP catalogs and manual pickers match AI Happy audience rules', () => {
  const make = (name, annotations) => ({ name, uri: `fixture:${name}`, annotations, _meta: { secret: 'not for the model' } });
  const resources = [make('plain'), make('priority', { priority: 0.5 }), make('empty', { audience: [] }),
    make('assistant', { audience: ['assistant'] }), make('user', { audience: ['user'] }), make('both', { audience: ['assistant', 'user'] })];
  const userTemplate = { name: 'user template', uriTemplate: 'fixture:{id}', annotations: { audience: ['user'] } };
  const assistantTemplate = { name: 'assistant template', uriTemplate: 'fixture:{key}', annotations: { audience: ['assistant'] } };
  const server = { record: { id: 'server', title: 'Test server', endpoint: 'https://mcp.example.test' },
    discovery: { hasResources: true, resources, resourceTemplates: [userTemplate, assistantTemplate] } };
  assert.deepEqual(resources.filter(forUser).map(item => item.name), ['plain', 'user', 'both']);
  assert.deepEqual(resources.filter(forAssistant).map(item => item.name), ['plain', 'priority', 'empty', 'assistant', 'both']);
  const catalog = mcpResourceCatalog([server]);
  assert.deepEqual(catalog.mcpResourceCatalog.servers[0].resources.map(item => item.uri), ['fixture:plain', 'fixture:priority', 'fixture:empty', 'fixture:assistant', 'fixture:both']);
  assert.deepEqual(catalog.mcpResourceCatalog.servers[0].resourceTemplates.map(item => item.uriTemplate), ['fixture:{key}']);
  assert.doesNotMatch(JSON.stringify(catalog), /secret|mcp\.example/);
  assert.equal(mcpResourceCatalog([]), undefined);
});

test('Read resources opts in at one location and leaves saved search preferences alone', () => {
  assert.equal(allowsResourceRead(undefined, 'client'), false);
  assert.equal(allowsResourceRead(undefined, 'hosted'), false);
  assert.equal(allowsResourceRead(normalizeChatPreferences({ resourceRead: { enabled: true } }).resourceRead, 'client'), true);
  const saved = normalizeChatPreferences({ resourceRead: { enabled: false, execution: 'hosted' },
    search: { resourceSearch: { enabled: true, execution: 'hosted', model: 'anthropic/selector' } } });
  assert.deepEqual(saved.resourceRead, { enabled: false, execution: 'hosted' });
  assert.equal(saved.search.resourceSearch.enabled, true);
  assert.equal(allowsResourceRead(saved.resourceRead, 'hosted'), false);
  const options = [{ type: 'read_resource', defer_loading: true }];
  assert.equal(agentResourceRead(options), undefined);
  const client = enableAgentBuiltInTool(options, 'resource_read', true);
  assert.deepEqual(client, [...options, { type: 'resource_read' }]);
  assert.deepEqual(agentResourceRead(client), { enabled: true, execution: 'client' });
  const hosted = patchAgentTool(client, { type: 'resource_read' }, { execution: 'server' });
  assert.deepEqual(agentResourceRead(hosted), { enabled: true, execution: 'hosted' });
  assert.deepEqual(enableAgentBuiltInTool(hosted, 'resource_read', false), options);
  assert.equal(agentResourceRead([{ type: 'resource_read', enabled: true }]), undefined);
  const search = { type: 'resource_search', model: 'anthropic/selector' };
  assert.equal(allowsResourceRead(agentResourceRead(client), 'hosted'), false);
  for (const [read, providers] of [[[], []], [[{ type: 'resource_read', execution: 'server' }], []],
    [[{ type: 'resource_read' }], ['anthropic']], [[{ type: 'resource_read', execution: 'client' }], ['anthropic']]]) {
    const tools = [search, ...read];
    assert.deepEqual(hostedSearchProviders(tools), providers);
    assert.deepEqual(apiChatHostedSearchProviders(tools.map(apiChatHostedMcp)), providers);
  }
});

test('read_resource resolves only resource-capable selections and drops tool replay after disconnect', () => {
  const entry = { record: { id: 'fixture' }, discovery: { hasResources: true } };
  const input = { serverId: 'fixture', uri: 'custom://item/1' };
  assert.deepEqual(resolveResourceRead([entry], input), { record: entry.record, uri: input.uri });
  assert.deepEqual(resolveResourceRead([entry], { ...input, cursor: 'line:2', limit: 2 }),
    { record: entry.record, uri: input.uri, cursor: 'line:2', limit: 2 });
  assert.equal(resolveResourceRead([entry], { ...input, limit: 1.5 }), undefined);
  assert.equal(resolveResourceRead([entry], { ...input, cursor: ' ' }), undefined);
  assert.equal(resolveResourceRead([], input), undefined);
  assert.equal(resolveResourceRead([entry], { ...input, serverId: 'https://other.example.test' }), undefined);
  assert.equal(resolveResourceRead([entry], { ...input, uri: '/relative/path' }), undefined);
  const direct = { mode: 'direct', endpoint: '/v1/messages' };
  assert.deepEqual(activeChatTools(direct, [], false, [], false, readResourceTool).map(t => t.definition.name), ['read_resource']);
  const messages = [{ id: 'm', role: 'assistant', parts: [{ type: 'dynamic-tool', toolName: 'read_resource', toolCallId: 'r',
    state: 'output-available', input, output: 'approved content' }] }];
  assert.deepEqual(filterLocalToolReplay(messages, [readResourceTool], false, undefined, new Set(['fixture'])), messages);
  assert.deepEqual(filterLocalToolReplay(messages, [readResourceTool], false, undefined, new Set(['another'])), []);
  const replay = (history, ids = ['fixture']) => filterLocalToolReplay(history, [], false, undefined, new Set(ids), false, undefined, undefined,
    new Set(['read_resource']));
  assert.deepEqual(replay(messages), messages);
  assert.deepEqual(replay(messages, []), []);
  assert.deepEqual(replay([{ ...messages[0], parts: [{ ...messages[0].parts[0], state: 'input-available', output: undefined }] }]), []);
});
