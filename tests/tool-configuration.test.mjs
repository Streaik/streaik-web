import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { createAgentDraft, saveAgentDraft } from '../packages/chat/src/agentDraft.ts';
import { agentMcpAllows, agentMcpServers, enableAgentBuiltInTool, patchAgentMcp, patchAgentTool } from '../packages/chat/src/agentTools.ts';
import { apiChatTools, chatRequestTools, configureChatTools, toolPolicyKey } from '../packages/chat/src/chatToolRequest.ts';
import { activeChatTools, filterLocalToolReplay } from '../packages/chat/src/localPlugins.ts';
import { clientReadResourceName, mcpResourceCatalog, readResourceTool } from '../packages/chat/src/mcpChatContext.ts';
import { extendNativeTools } from '../packages/gateway/src/nativeToolOptions.ts';

const schema = { type: 'object', properties: {} };
const route = { mode: 'gateway', endpoint: '/api/chat' };
const endpoint = 'https://inventory.example/mcp';
const agent = {
  name: 'Inventory', description: 'Read inventory', instructions: 'Look up inventory.',
  model: { id: 'openai/test' },
  tools: [{ type: 'function', name: 'lookup', defer_loading: false, future: 2 }, { type: 'resource_search' },
    { type: 'mcp', server_label: 'Inventory EU', server_url: endpoint, allowed_tools: ['lookup'],
      allowed_callers: ['direct', 'programmatic'], defer_loading: true }],
  futureField: 1,
};
const tool = { settingsKey: 'mcp_inventory_lookup', remoteName: 'lookup', inputSchema: schema, server: { id: 'inventory', title: 'Installed Inventory', endpoint } };
const tools = [...activeChatTools(route, [], false, [tool]), { source: 'skill', definition: { name: 'activate_skill', inputSchema: schema } }];

test('scoped preference normalization preserves explicit off and clears malformed values', () => {
  const prefs = normalizeChatPreferences({ useToolNamespaces: true, toolRequestConfig: { lookup: {
    allowed_callers: ['direct', 'invalid', 'direct'], defer_loading: false }, untouched: null, malformed: { defer_loading: 1 } } });
  assert.deepEqual(prefs.toolRequestConfig, { lookup: { allowed_callers: ['direct'], defer_loading: false } });
  assert.deepEqual(normalizeChatPreferences(JSON.parse(JSON.stringify(prefs))), prefs);
  assert.deepEqual(normalizeChatPreferences({}).toolRequestConfig, {});
  assert.equal(normalizeChatPreferences({}).useToolNamespaces, false);
});

test('agent edits keep MCP and search in one tools array and preserve unrelated blueprint options', () => {
  const draft = createAgentDraft(agent);
  draft.tools = patchAgentTool(enableAgentBuiltInTool(draft.tools, 'tool_search', true), { type: 'function', name: 'lookup' }, { allowed_callers: [] });
  draft.tools = patchAgentMcp(draft.tools, 'Inventory EU', { execution: 'server' });
  const saved = JSON.parse(JSON.stringify(saveAgentDraft(draft, agent)));
  assert.deepEqual(saved.tools, [
    { type: 'function', name: 'lookup', defer_loading: false, allowed_callers: [], future: 2 },
    { type: 'resource_search' }, { ...agent.tools[2], execution: 'server' }, { type: 'tool_search' },
  ]);
  assert.equal(saved.futureField, 1);
  const declaration = agentMcpServers(saved.tools)[0];
  assert.equal(declaration.endpoint, endpoint);
  assert.equal(declaration.server.execution, 'server');
  assert.equal(Object.hasOwn(saved, 'mcpServers'), false);
  assert.equal(agentMcpAllows(declaration.server, 'lookup'), true);
  assert.equal(agentMcpAllows(declaration.server, 'write'), false);
  assert.equal(agentMcpAllows({ allowed_tools: [] }, 'lookup'), false);
});

test('chat applies agent inheritance to the resolved MCP endpoint and retains client identities across provider shapes', () => {
  const definitions = chatRequestTools(configureChatTools(tools, { activate_skill: { defer_loading: true } }, true, agent));
  const openai = apiChatTools(definitions, route, 'openai/test');
  assert.deepEqual(openai.tools, []);
  assert.equal(openai.namespaces.find(ns => ns.name === 'local').tools[0].name, 'activate_skill');
  assert.equal(openai.namespaces.find(ns => ns.name === 'local').tools[0].defer_loading, true);
  assert.deepEqual(openai.namespaces.filter(ns => ns.name === 'inventory_eu').map(ns => [ns.name, ns.tools]), [['inventory_eu', [
    { type: 'function', name: tool.remoteName, description: undefined, parameters: schema, allowed_callers: ['direct', 'programmatic'], defer_loading: false },
  ]]]);
  const anthropic = apiChatTools(definitions, route, 'anthropic/test');
  assert.deepEqual(anthropic.namespaces, []);
  assert.deepEqual(anthropic.tools[0].allowed_callers, ['direct', 'programmatic']);
  assert.equal(anthropic.tools[0].defer_loading, false);
  assert.equal(apiChatTools(definitions, route, 'groq/test').tools[0].allowed_callers, undefined);
  assert.equal('allowed_callers' in tool, false);
});

test('saved configuration and policy keys survive a collision changing the model declaration', () => {
  const other = { ...tool, settingsKey: 'mcp_other_lookup', server: { ...tool.server, id: 'other', title: 'Other' } };
  const config = { [tool.settingsKey]: { defer_loading: true } };
  for (const [registered, name] of [[[tool], 'lookup'], [[tool, other], 'lookup_Installed_Inventory']]) {
    const enabled = activeChatTools(route, [], false, registered);
    assert.equal(toolPolicyKey(enabled[0]), tool.settingsKey);
    assert.equal(enabled[0].tool.remoteName, 'lookup');
    const [definition] = chatRequestTools(configureChatTools(enabled, config, false));
    assert.equal(definition.name, name);
    assert.equal(definition.defer_loading, true);
  }
});

test('native Responses decorates client functions and replays their namespace without altering the call ID', () => {
  const body = JSON.stringify({ model: 'test', store: false,
    tools: [{ type: 'function', name: 'lookup', parameters: schema }, { type: 'web_search' }],
    input: [{ type: 'function_call', name: 'lookup', call_id: 'call-1', arguments: '{}' }, { type: 'function_call_output', call_id: 'call-1', output: 'ok' }] });
  const definitions = [{ name: 'lookup', namespace: { name: 'inventory' }, allowed_callers: ['programmatic'], defer_loading: true }];
  const native = JSON.parse(extendNativeTools(body, definitions, '/v1/responses', 'openai/test'));
  assert.equal(native.tools[0].type, 'web_search');
  assert.deepEqual(native.tools[1].tools, [{ type: 'function', name: 'lookup', parameters: schema, allowed_callers: ['programmatic'], defer_loading: true }]);
  assert.equal(native.input[0].namespace, 'inventory');
  assert.equal(native.input[1].call_id, 'call-1');
  assert.equal(extendNativeTools(body, definitions, '/v1/chat/completions', 'openai/test'), body);
});

test('mixed execution gives browser resource reads a distinct name and leaves saved deferral intact', () => {
  const browserRead = { ...readResourceTool, name: clientReadResourceName };
  const configured = configureChatTools([{ source: 'mcp-resource', definition: browserRead }],
    { read_resource: { defer_loading: true } }, false);
  const definitions = chatRequestTools(configured);
  assert.equal(definitions[0].name, clientReadResourceName);
  assert.equal(definitions[0].defer_loading, true);
  const catalog = mcpResourceCatalog([{ record: tool.server, discovery: { hasResources: true, resources: [], resourceTemplates: [] } }], clientReadResourceName);
  assert.equal(catalog.mcpResourceCatalog.readTool, clientReadResourceName);

  const messages = [{ id: 'assistant', role: 'assistant', parts: [{ type: 'dynamic-tool', toolName: clientReadResourceName,
    toolCallId: 'read', input: { serverId: tool.server.id, uri: 'fixture://manual' }, state: 'output-available', output: {} }] }];
  assert.deepEqual(filterLocalToolReplay(messages, definitions, false, undefined, new Set()), []);
  assert.deepEqual(filterLocalToolReplay(messages, definitions, false, undefined, new Set([tool.server.id])), messages);
});
