import assert from 'node:assert/strict';
import test from 'node:test';
import { importAgentFile } from '../packages/chat/src/agentFileImport.ts';
import { agentPluginsTools, patchAgentPlugins } from '../packages/chat/src/agentPluginTools.ts';
import { agentPluginArchives, hostedPluginSelection, pluginExecutionForRoute } from '../packages/chat/src/chatHostedPlugins.ts';
import { apiChatHostedPlugins, withNativeHostedPlugins } from '../packages/gateway/src/hostedPlugins.ts';

const plugin = { type: 'base64', media_type: 'application/zip', data: 'UEsDBA==' };
const agent = { name: 'Reports', description: 'Analyze reports.', instructions: 'Summarize findings.' };

test('agent file import converts AIHappey MCP, inline/versioned skills, and plugins without recoding ZIPs', () => {
  const canonical = { type: 'mcp', execution: 'server', server_label: 'existing', server_url: 'https://existing.example.test/mcp' };
  const imported = importAgentFile('\uFEFF' + JSON.stringify({ ...agent, tools: [canonical], customField: 'retained',
    mcpServers: { existing: { url: 'https://old.example.test/mcp' }, disabled: { disabled: true, url: 'https://off.example.test/mcp' },
      reports: { type: 'http', url: 'https://example.test/mcp', defer_loading: true, namespace: false, required: true,
        allowed_tools: ['list_reports'], headers: { 'X-Tenant': 'fixture' } } },
    skills: [{ name: 'reading', description: 'Read notes.', source: plugin }, { skill_id: 'anthropic/writing', version: '2' }], plugins: [plugin],
  }));
  assert.deepEqual(imported, { ...agent, customField: 'retained', tools: [canonical,
    { type: 'mcp', server_label: 'reports', server_url: 'https://example.test/mcp', defer_loading: true, namespace: false,
      allowed_tools: ['list_reports'], headers: { 'X-Tenant': 'fixture' } },
    { type: 'skills', skills: [{ type: 'inline', name: 'reading', description: 'Read notes.', source: plugin },
      { type: 'skill_reference', skill_id: 'anthropic/writing', version: '2' }] },
    { type: 'plugins', plugins: [plugin] },
  ] });
  assert.deepEqual(importAgentFile(JSON.stringify(imported)), imported);
});

test('Hosted only moves plugin execution on gateway routes and never puts archive data in the context preview', async () => {
  assert.equal(pluginExecutionForRoute(undefined, 'gateway'), 'client');
  assert.equal(pluginExecutionForRoute('client', 'gateway'), 'client');
  assert.equal(pluginExecutionForRoute('hosted', 'direct'), 'client');
  const tools = [{ type: 'plugins', plugins: [plugin] }];
  assert.deepEqual(agentPluginArchives(tools, false, 'hosted'), { client: [plugin], hosted: [] });
  assert.deepEqual(agentPluginArchives(tools, true, 'client'), { client: [plugin], hosted: [] });
  assert.deepEqual(agentPluginArchives([{ ...tools[0], execution: 'client' }], true, 'hosted'), { client: [plugin], hosted: [] });
  assert.deepEqual(agentPluginArchives([{ ...tools[0], execution: 'server' }], true, 'client'), { client: [], hosted: [plugin] });
  const selection = agentPluginArchives(tools, true, pluginExecutionForRoute('hosted', 'gateway'));
  assert.deepEqual(selection, { client: [], hosted: [plugin] });
  const hosted = hostedPluginSelection([], selection.hosted);
  assert.deepEqual(hosted.preview, [{ type: 'base64', media_type: 'application/zip' }]);
  assert.deepEqual((await hosted.load()).plugins, [plugin]);
  assert.equal(JSON.stringify(hosted.preview).includes(plugin.data), false);
});

test('agent plugin edits preserve unrelated descriptors, archives and caller policy', () => {
  const programmatic = { type: 'plugins', allowed_callers: ['programmatic'], plugins: [plugin] };
  const skills = { type: 'skills', skills: [] };
  const tool = { type: 'plugins', execution: 'client', allowed_callers: ['direct'], plugins: [plugin] };
  const tools = [programmatic, skills, tool];
  assert.deepEqual(patchAgentPlugins(tools, { execution: 'server' }), [programmatic, skills, { ...tool, execution: 'server' }]);
  const next = patchAgentPlugins(tools, { execution: undefined, plugins: [] });
  assert.deepEqual(agentPluginsTools(next), [{ type: 'plugins', allowed_callers: ['direct'], plugins: [] }]);
  assert.deepEqual(agentPluginsTools(tools), [tool]);
  assert.deepEqual(patchAgentPlugins([...tools, { type: 'plugins', plugins: [plugin] }], { plugins: [] }, 1),
    [...tools, { type: 'plugins', plugins: [] }]);
});

test('named plugin tool uses the same package array on each gateway protocol', () => {
  const schema = { type: 'object', plugins: { plugins: [plugin] } };
  assert.deepEqual(apiChatHostedPlugins([plugin]), { name: 'plugins', inputSchema: schema });
  const shape = endpoint => JSON.parse(withNativeHostedPlugins('{}', endpoint, [plugin])).tools;
  assert.deepEqual(shape('/v1/responses'), [{ name: 'plugins', type: 'plugins', plugins: [plugin] }]);
  assert.deepEqual(shape('/v1/messages'), [{ name: 'plugins', input_schema: schema }]);
  assert.deepEqual(shape('/v1/chat/completions'), [{ type: 'function', function: { name: 'plugins', parameters: schema } }]);
});
