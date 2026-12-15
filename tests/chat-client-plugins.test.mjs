import assert from 'node:assert/strict';
import test from 'node:test';
import { pluginItemKey, projectClientPlugin, setClientPluginOverride } from '../packages/chat/src/chatClientPlugins.ts';
import { browserMcpAllows, chatHostedMcp, chatMcpExecution, chatMcpSettingsKey, normalizeChatModelContext } from '../packages/chat/src/chatModelContext.ts';

const endpoint = 'https://mcp.example.test/api';
const bundle = { id: '00db187f-689f-4987-8232-2c6ec815f611', manifest: { name: 'desk' },
  skills: [{ metadata: { name: 'reports' } }], servers: [['reports', { type: 'streamable-http', url: endpoint }]] };

test('disabling an MCP item leaves its same-named skill active; restoring the plugin restores the full bundle', () => {
  const overrides = setClientPluginOverride(undefined, bundle.id, [pluginItemKey('mcp', 'reports')]);
  const partial = projectClientPlugin(bundle, overrides[bundle.id]);
  assert.equal(partial.state, 'partial');
  assert.deepEqual(partial.plugin.servers, []);
  assert.deepEqual(partial.plugin.skills, bundle.skills);
  const off = setClientPluginOverride(overrides, bundle.id, false);
  assert.equal(projectClientPlugin(bundle, off[bundle.id]).state, 'off');
  const restored = setClientPluginOverride(off, bundle.id, undefined);
  assert.deepEqual(projectClientPlugin(bundle, restored?.[bundle.id]), { state: 'on', plugin: bundle });
  assert.equal(bundle.servers.length, 1);
});

test('plugin and manual MCP settings remain independent at the same endpoint', () => {
  const plugin = { id: `plugin:${bundle.id}/reports`, title: 'reports', endpoint };
  const manual = { id: 'manual', title: 'manual', endpoint };
  const settings = normalizeChatModelContext({ servers: {
    [chatMcpSettingsKey(plugin)]: { execution: 'provider', readOnly: true, allowedTools: ['lookup'] },
    [endpoint]: { allowedTools: ['write'] },
  } });
  assert.equal(chatMcpExecution(settings, plugin, '/api/chat'), 'provider');
  assert.equal(chatMcpExecution(settings, manual, '/api/chat'), 'client');
  assert.equal(chatMcpExecution(settings, plugin, '/v1/messages'), 'client');
  assert.equal(browserMcpAllows({ server: plugin, remoteName: 'write' }, settings), false);
  assert.equal(browserMcpAllows({ server: manual, remoteName: 'write' }, settings), true);
  assert.deepEqual(chatHostedMcp(settings, [{ record: manual }, { record: plugin }]), [{ type: 'mcp', server_label: 'reports', server_url: endpoint,
    execution: 'server', allowed_tools: { read_only: true, tool_names: ['lookup'] } }]);
});
