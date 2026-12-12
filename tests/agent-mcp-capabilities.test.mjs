import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importAgentFile } from '../packages/chat/src/agentFileImport.ts';
import { readAgentData } from '../packages/chat/src/agentCatalog.ts';

const form = { elicitation: { form: {} } };
const agent = {
  name: 'Inventory', description: 'Review inventory', instructions: 'Review inventory', model: { id: 'openai/test' },
  mcpClient: { policy: { readOnlyHint: true }, capabilities: { elicitation: { form: {}, url: {} } } },
  tools: [
    { type: 'mcp', execution: 'server', server_label: 'hosted', server_url: 'https://example.test/hosted' },
    { type: 'mcp', execution: 'provider', server_label: 'native', server_url: 'https://example.test/native' },
    { type: 'mcp', server_label: 'explicit', server_url: 'https://example.test/explicit', capabilities: {} },
  ],
};

test('legacy agent import migrates forms after converting legacy MCP servers, not URL or provider MCP', () => {
  const definition = importAgentFile(JSON.stringify({ ...agent, mcpServers: {
    legacy: { url: 'https://example.test/legacy' }, disabled: { url: 'https://example.test/disabled', disabled: true },
  } }));
  assert.deepEqual(definition.mcpClient, { policy: { readOnlyHint: true } });
  assert.deepEqual(definition.tools.map(tool => [tool.server_label, tool.capabilities]), [
    ['hosted', form], ['native', undefined], ['explicit', {}], ['legacy', form],
  ]);
});

test('previously saved agents migrate before use, preserving explicit per-server capabilities', () => {
  const saved = readAgentData(JSON.stringify({ version: 1, local: [{ id: 'inventory', definition: agent }], overrides: [], assignments: {} }));
  assert.deepEqual(saved.local[0].definition.mcpClient, { policy: { readOnlyHint: true } });
  assert.deepEqual(saved.local[0].definition.tools.map(tool => tool.capabilities), [form, undefined, {}]);
});
