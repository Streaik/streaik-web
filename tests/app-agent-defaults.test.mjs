import assert from 'node:assert/strict';
import test from 'node:test';
import { appAgents } from '../samples/shared/appAgents.ts';
import { agentModels } from '../packages/chat/src/agentDefinition.ts';
import { appAgentProviderDefaults } from '../packages/chat/src/agentProviderSettings.ts';
import { agentChatToolDefaults } from '../packages/chat/src/agentTools.ts';
import { normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { chatProviderRequest } from '../packages/chat/src/providerChat/settings.ts';

test('bundled Chat declares the tool and the same cache document on its three answer models', () => {
  const { definition } = appAgents.defaults.find(({ id }) => id === 'chat');
  const models = agentModels(definition);
  const ids = models.map(({ id }) => id);
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(agentChatToolDefaults(definition.tools).dateTime, { enabled: true, execution: 'client' });
  assert.deepEqual(appAgentProviderDefaults(models, ids), { openai: { prompt_cache_options: { mode: 'implicit', ttl: '30m' } } });
  assert.deepEqual(appAgentProviderDefaults(models, [ids[0], 'openai/unconfigured']), {});
});

test('other declared tools and metadata use existing client settings without inventing defaults', () => {
  const tools = agentChatToolDefaults([
    { type: 'resource_read', execution: 'client' },
    { type: 'resource_search', execution: 'server', require_approval: 'always', model: 'anthropic/selector' },
    { type: 'date_time', allowed_callers: ['programmatic'] },
  ]);
  assert.deepEqual(tools.resourceRead, { enabled: true, execution: 'client' });
  assert.deepEqual(tools.search.resourceSearch, { enabled: true, execution: 'hosted', require_approval: 'always', model: 'anthropic/selector' });
  assert.equal(tools.dateTime, undefined);

  const id = 'anthropic/answer';
  const metadata = { temperature: 0, future_field: { flag: false, items: [null] } };
  const models = [{ id, providerMetadata: metadata }, { id: 'anthropic/other', providerMetadata: { temperature: 1 } }];
  const defaults = appAgentProviderDefaults(models, [id]);
  assert.deepEqual(defaults, { anthropic: metadata });
  const native = chatProviderRequest(defaults, id)?.providerMetadata.anthropic;
  assert.equal(native.temperature, 0);
  assert.deepEqual(native.future_field, metadata.future_field);
  assert.deepEqual(appAgentProviderDefaults(models, [id, 'anthropic/other']), {});
  assert.deepEqual(appAgentProviderDefaults(models, ['openai/other']), {});
  const saved = normalizeChatPreferences(JSON.parse(JSON.stringify({ providerSettings: { anthropic: {} }, resourceRead: { enabled: false } })));
  assert.equal((saved.resourceRead ?? tools.resourceRead).enabled, false);
  assert.deepEqual({ ...defaults, ...saved.providerSettings }, { anthropic: {} });
});
