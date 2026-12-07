import assert from 'node:assert/strict';
import test from 'node:test';
import { activeChatTools, currentDateTimeToolName, localDateTimePluginId, runLocalTool } from '../packages/chat/src/localPlugins.ts';
import { normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { apiChatHostedMcp, hostedSearchProviders } from '../packages/gateway/src/hostedMcp.ts';
import { agentDateTimeTool, enableAgentBuiltInTool, patchAgentTool } from '../packages/chat/src/agentTools.ts';

test('Date time is opt-in and execution defaults to client without a model setting', () => {
  assert.equal(normalizeChatPreferences({ plugins: [localDateTimePluginId] }).dateTime, undefined);
  assert.deepEqual(normalizeChatPreferences({ plugins: [localDateTimePluginId] }).plugins, []);
  assert.deepEqual(normalizeChatPreferences({ dateTime: { enabled: true, model: 'unused' } }).dateTime, { enabled: true, execution: 'client' });
  assert.deepEqual(normalizeChatPreferences({ dateTime: { enabled: true, execution: 'hosted' } }).dateTime, { enabled: true, execution: 'hosted' });

  const original = [{ type: 'tool_search', model: 'existing' }];
  assert.equal(agentDateTimeTool(original), undefined);
  const enabled = enableAgentBuiltInTool(original, 'date_time', true);
  assert.deepEqual(agentDateTimeTool(enabled), { type: 'date_time' });
  const hosted = patchAgentTool(enabled, { type: 'date_time' }, { execution: 'server' });
  assert.deepEqual(agentDateTimeTool(hosted), { type: 'date_time', execution: 'server' });
  assert.deepEqual(enableAgentBuiltInTool(hosted, 'date_time', false), original);

  assert.deepEqual(apiChatHostedMcp({ type: 'date_time' }), { name: 'date_time', inputSchema: { type: 'object', date_time: {} } });
  assert.deepEqual(hostedSearchProviders([{ type: 'date_time' }]), []);
});

test('the client tool reads the clock per call, using the device offset at that instant', async t => {
  const savedTz = process.env.TZ;
  process.env.TZ = 'Europe/Amsterdam';
  t.after(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });
  const route = { mode: 'gateway', endpoint: '/api/chat' };
  assert.deepEqual(activeChatTools(route, [], false, []), []);
  const tools = activeChatTools(route, [localDateTimePluginId], false, []);
  assert.deepEqual(tools.map(tool => tool.definition.name), [currentDateTimeToolName]);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-29T00:59:59.999Z') });
  for (const [utcNow, localNow] of [
    ['2026-03-29T00:59:59.999Z', '2026-03-29T01:59:59.999+01:00'],
    ['2026-03-29T01:00:00.000Z', '2026-03-29T03:00:00.000+02:00'],
  ]) {
    t.mock.timers.setTime(Date.parse(utcNow));
    assert.deepEqual((await runLocalTool(tools[0], {}, {})).structuredContent, { utcNow, localNow });
    assert.equal(Date.parse(utcNow), Date.parse(localNow));
  }
  assert.equal((await runLocalTool(tools[0], { timezone: 'UTC' }, {})).isError, true);
});
