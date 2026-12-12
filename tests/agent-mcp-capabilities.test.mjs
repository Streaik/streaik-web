import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importAgentFile } from '../packages/chat/src/agentFileImport.ts';
import { readAgentData } from '../packages/chat/src/agentCatalog.ts';

const form = { elicitation: { form: {} } };
const agent = {
  name: 'Inventory', description: 'Review inventory', instructions: 'Review inventory', model: { id: 'openai/test' },
  mcpClient: { policy: { readOnlyHint: true }, capabilities: { elicitation: { form: {}, url: {} } } },
  tools: [
    { type: 'mcp', execution: 'server', server_label: 'hosted', server_url: 'https://example.test/hosted', allowed_tools: ['lookup'] },
    { type: 'mcp', execution: 'provider', server_label: 'native', server_url: 'https://example.test/native', allowed_tools: { read_only: false, tool_names: [] } },
    { type: 'mcp', server_label: 'explicit', server_url: 'https://example.test/explicit', capabilities: {} },
  ],
};

test('legacy agent import migrates forms after converting legacy MCP servers, not URL or provider MCP', () => {
  const definition = importAgentFile(JSON.stringify({ ...agent, mcpServers: {
    legacy: { url: 'https://example.test/legacy', allowed_tools: { tool_names: ['preview'] } }, disabled: { url: 'https://example.test/disabled', disabled: true },
  } }));
  assert.equal(Object.hasOwn(definition, 'mcpClient'), false);
  assert.deepEqual(definition.tools.map(tool => tool.allowed_tools), [
    { read_only: true, tool_names: ['lookup'] }, { read_only: true, tool_names: [] }, { read_only: true },
    { read_only: true, tool_names: ['preview'] },
  ]);
  assert.deepEqual(definition.tools.map(tool => [tool.server_label, tool.capabilities]), [
    ['hosted', form], ['native', undefined], ['explicit', {}], ['legacy', form],
  ]);
});

test('previously saved agents migrate before use, preserving explicit per-server capabilities', () => {
  const saved = readAgentData(JSON.stringify({ version: 1, local: [{ id: 'inventory', definition: agent }], overrides: [], assignments: {} }));
  assert.equal(Object.hasOwn(saved.local[0].definition, 'mcpClient'), false);
  assert.equal(saved.local[0].definition.tools.every(tool => tool.allowed_tools.read_only === true), true);
  assert.deepEqual(saved.local[0].definition.tools.map(tool => tool.capabilities), [form, undefined, {}]);
});

test('legacy read-only false leaves per-server access intact and drops the other flags', () => {
  const definition = importAgentFile(JSON.stringify({ ...agent, mcpClient: { policy: { readOnlyHint: false, destructiveHint: false } } }));
  assert.equal(Object.hasOwn(definition, 'mcpClient'), false);
  assert.deepEqual(definition.tools, agent.tools);
});
