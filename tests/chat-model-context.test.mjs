import assert from 'node:assert/strict';
import test from 'node:test';
import { browserMcpAllows, chatHostedMcp, chatMcpExecution, chatMcpFormElicitation, formMcpCapabilities, normalizeChatModelContext, withMcpHeaders } from '../packages/chat/src/chatModelContext.ts';
import { loadChatPreferences } from '../packages/chat/src/chatPreferences.ts';

const inventory = 'https://inventory.example.test/mcp';
const orders = 'https://orders.example.test/mcp';
const later = 'https://later.example.test/mcp';

test('legacy chat read-only is migrated once with its existing allowlists and server options', () => {
  const values = new Map([['streaik-chat-preferences:test', JSON.stringify({ modelContext: {
    execution: 'client', policy: { readOnlyHint: true, destructiveHint: false },
    servers: { [inventory]: { allowedTools: ['lookup'], requireApproval: 'always' } },
  } })]]);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
  } });
  try {
    const { modelContext } = loadChatPreferences('test', [{ endpoint: orders }]);
    assert.deepEqual(modelContext, { execution: 'client', servers: {
      [inventory]: { allowedTools: ['lookup'], requireApproval: 'always', readOnly: true },
      [orders]: { readOnly: true },
    } });
    assert.deepEqual(loadChatPreferences('test', [{ endpoint: later }]).modelContext, modelContext);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

test('client, hosted and provider execution use the same per-server read-only option', () => {
  const settings = { servers: { [inventory]: { allowedTools: ['lookup', 'update'], readOnly: true } } };
  const tool = (endpoint, remoteName, annotations) => ({ server: { endpoint }, remoteName, annotations });
  assert.equal(browserMcpAllows(tool(inventory, 'lookup', { readOnlyHint: true }), settings), true);
  assert.equal(browserMcpAllows(tool(inventory, 'other', { readOnlyHint: true }), settings), false);
  assert.equal(browserMcpAllows(tool(inventory, 'update'), settings), false);
  assert.equal(browserMcpAllows(tool(inventory, 'update', { readOnlyHint: false }), settings), false);
  assert.equal(browserMcpAllows(tool(orders, 'update'), settings), true);
  const records = [inventory, orders].map((endpoint, id) => ({ record: { endpoint, id: `mcp_${id}`, title: `MCP ${id}` } }));
  for (const execution of ['hosted', 'provider']) {
    const [restricted, unrestricted] = chatHostedMcp({ ...settings, execution }, records);
    assert.deepEqual(restricted.allowed_tools, { read_only: true, tool_names: ['lookup', 'update'] });
    assert.equal(unrestricted.allowed_tools, undefined);
  }
});

test('one turn partitions Client, Hosted and Provider, with independent form policy', async () => {
  const provider = 'https://provider.example.test/mcp';
  const settings = normalizeChatModelContext({ execution: 'hosted', servers: {
    [inventory]: { execution: 'client', formElicitation: false },
    [orders]: { formElicitation: false, capabilities: formMcpCapabilities },
    [provider]: { execution: 'provider', formElicitation: true },
    [later]: { capabilities: formMcpCapabilities },
  } });
  const servers = [inventory, orders, provider, later].map((endpoint, id) => ({ record: { endpoint, id: `mcp_${id}`, title: `Fixture ${id}` } }));
  assert.deepEqual(servers.map(({ record }) => chatMcpExecution(settings, record, '/api/chat')), ['client', 'hosted', 'provider', 'hosted']);
  assert.equal(chatMcpExecution(settings, servers[2].record, '/v1/messages'), 'client');
  assert.equal(chatMcpExecution(settings, servers[1].record), 'client');
  assert.equal(chatMcpExecution(settings, { ...servers[1].record, auth: 'oauth' }, '/api/chat'), 'client');
  assert.equal(chatMcpFormElicitation(settings.servers[inventory], true), false);
  assert.equal(chatMcpFormElicitation(settings.servers[later], false), true);
  const descriptors = chatHostedMcp(settings, servers, { formElicitation: true });
  assert.deepEqual(descriptors.map(tool => [tool.server_url, tool.execution, tool.capabilities]), [
    [orders, undefined, undefined], [provider, 'server', undefined], [later, undefined, formMcpCapabilities],
  ]);
  assert.deepEqual(chatHostedMcp(settings, servers, { formElicitation: true, hostedWait: true }).map(tool => tool.capabilities), [undefined, undefined, undefined]);
  const keys = await withMcpHeaders(descriptors, (endpoint, _label, hosted) => ({ 'x-fixture': `${endpoint}:${hosted}` }));
  assert.equal(keys[1].headers['x-fixture'], `${provider}:false`);
  assert.ok(descriptors.every(tool => !('headers' in tool)));
  assert.deepEqual(chatHostedMcp({ execution: 'hosted' }, servers.slice(1, 2), { formElicitation: true })[0].capabilities, formMcpCapabilities);
});
