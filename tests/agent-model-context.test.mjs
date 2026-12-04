import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentDraft, saveAgentDraft } from '../packages/chat/src/agentDraft.ts';
import { agentMcpClientSettings, setAgentElicitation, setAgentMcpPolicy } from '../packages/chat/src/agentMcpClient.ts';
import { agentMcpAllowsDiscoveredTool, agentMcpServers, editAgentMcpAllowedTools, patchAgentMcp } from '../packages/chat/src/agentTools.ts';
import { agentHostedMcp, withMcpHeaders } from '../packages/chat/src/chatModelContext.ts';
import { apiChatHostedMcp, withResponsesHostedMcp } from '../packages/gateway/src/hostedMcp.ts';

const base = { name: 'Inventory', description: 'Look up inventory', instructions: 'Find items.' };
const endpoint = 'https://inventory.example.test/mcp';

test('Hosted agent MCP uses the gateway contract on both routes without forwarding agent execution or stored credentials', async () => {
  const options = { server_label: 'Inventory', server_url: endpoint, server_description: 'Look up items.', defer_loading: true,
    allowed_callers: ['direct'], allowed_tools: { tool_names: ['lookup'], read_only: true }, require_approval: { never: { read_only: true } } };
  const declarations = agentMcpServers(['server', 'client', undefined, 'provider'].map(execution => ({ ...options,
    type: 'mcp', execution, namespace: true, headers: { Authorization: 'agent-secret' }, authorization: 'agent-secret',
  })));
  const tools = declarations.flatMap(entry => agentHostedMcp(entry) ?? []);
  assert.deepEqual(tools, [{ ...options, type: 'mcp' }]);
  const [wireTool] = await withMcpHeaders(tools, url => {
    assert.equal(url, endpoint);
    return { Authorization: 'Bearer current-session' };
  });
  const expected = { ...options, headers: { authorization: 'Bearer current-session' } };
  assert.deepEqual(apiChatHostedMcp(wireTool), { name: 'mcp', inputSchema: { type: 'object', mcp: expected } });
  assert.deepEqual(JSON.parse(withResponsesHostedMcp('{}', [wireTool])).tools, [{ ...expected, type: 'mcp', name: 'mcp' }]);
  assert.equal(tools[0].headers, undefined);
});

test('policy and elicitation patches keep unrelated MCP client fields and never add URL elicitation', () => {
  const mcpClient = { futureClient: 1, policy: { readOnlyHint: true }, capabilities: { futureCapability: {} } };
  const source = { ...base, mcpClient, tools: [{ type: 'tool_search' }] };
  const draft = createAgentDraft(source);
  const policy = setAgentMcpPolicy(draft.mcpClient, 'destructiveHint', false);
  assert.equal(setAgentElicitation(policy, 'form', true), policy);
  const enabled = setAgentElicitation(policy, 'elicitation', true);
  const form = setAgentElicitation(enabled, 'form', true);
  assert.deepEqual(agentMcpClientSettings(form).elicitation, { form: {} });
  assert.deepEqual(saveAgentDraft({ ...draft, mcpClient: form }, source), {
    ...source, mcpClient: { ...mcpClient, policy: { readOnlyHint: true, destructiveHint: false },
      capabilities: { futureCapability: {}, elicitation: { form: {} } } },
  });
  assert.deepEqual(setAgentElicitation(form, 'form', false), enabled);
  assert.deepEqual(setAgentElicitation(form, 'elicitation', false), policy);
  const imported = { capabilities: { elicitation: { form: {}, url: {} } } };
  assert.deepEqual(setAgentElicitation(imported, 'form', false), { capabilities: { elicitation: { url: {} } } });
});

test('agent MCP saves under tools, strips legacy flags, and only omits approval when Default is selected', () => {
  const search = { type: 'tool_search', execution: 'server' };
  const mcp = { type: 'mcp', server_label: 'Inventory', server_url: endpoint, disabled: true, required: true,
    namespace: true, allowed_callers: ['direct'], defer_loading: true, require_approval: { always: { tool_names: ['lookup'] } } };
  const source = { ...base, tools: [mcp, search] };
  const draft = createAgentDraft(source);
  const untouched = saveAgentDraft(draft, source);
  assert.equal(Object.hasOwn(untouched.tools[0], 'disabled'), false);
  assert.equal(Object.hasOwn(untouched.tools[0], 'required'), false);
  assert.equal(untouched.tools[0].require_approval, mcp.require_approval);
  for (const require_approval of ['always', 'never', undefined]) {
    const tools = patchAgentMcp(draft.tools, 'Inventory', { require_approval });
    const saved = saveAgentDraft({ ...draft, tools }, source);
    const [{ server }] = agentMcpServers(saved.tools);
    assert.equal(Object.hasOwn(server, 'require_approval'), require_approval !== undefined);
    assert.deepEqual(server, { type: 'mcp', server_label: 'Inventory', server_url: endpoint, namespace: true,
      allowed_callers: ['direct'], defer_loading: true, ...(require_approval && { require_approval }) });
    assert.equal(saved.tools[1], search);
  }
});

test('agent MCP read-only and the selected names can be edited independently and saved', () => {
  for (const execution of ['server', 'provider']) {
    const source = { ...base, tools: [{ type: 'mcp', server_label: 'Inventory', server_url: endpoint, execution, require_approval: 'always' }] };
    const draft = createAgentDraft(source);
    const edit = (tools, patch) => patchAgentMcp(tools, 'Inventory', {
      allowed_tools: editAgentMcpAllowedTools(tools[0], patch),
    });
    const readOnly = edit(draft.tools, { readOnly: true });
    assert.deepEqual(readOnly[0].allowed_tools, { read_only: true });
    const named = edit(readOnly, { names: ['lookup'] });
    assert.deepEqual(saveAgentDraft({ ...draft, tools: named }, source).tools[0], {
      ...source.tools[0], allowed_tools: { read_only: true, tool_names: ['lookup'] },
    });
    assert.deepEqual(edit(named, { readOnly: false })[0].allowed_tools, ['lookup']);
    assert.deepEqual(edit(named, { names: undefined })[0].allowed_tools, { read_only: true });
    const none = edit(named, { names: [] });
    assert.deepEqual(none[0].allowed_tools, { read_only: true, tool_names: [] });
    assert.deepEqual(edit(none, { readOnly: false })[0].allowed_tools, []);
    assert.equal(Object.hasOwn(edit(readOnly, { readOnly: false })[0], 'allowed_tools'), false);
    assert.equal(agentMcpAllowsDiscoveredTool(named[0], 'lookup', true), true);
    assert.equal(agentMcpAllowsDiscoveredTool(named[0], 'lookup', false), false);
    assert.equal(agentMcpAllowsDiscoveredTool(named[0], 'other', true), false);
  }
  const custom = { allowed_tools: { read_only: false, tool_names: ['update'] } };
  assert.deepEqual(editAgentMcpAllowedTools(custom, { names: undefined }), { read_only: false });
});

test('new malformed MCP endpoints are reported on the Model Context tab', () => {
  const draft = createAgentDraft(base);
  const tools = patchAgentMcp(draft.tools, 'Bad URL', { server_url: 'not an endpoint' });
  assert.throws(() => saveAgentDraft({ ...draft, tools }, base), { tab: 'model-context' });
});
