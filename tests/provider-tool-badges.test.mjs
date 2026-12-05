import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatProviderRequest } from '../packages/chat/src/providerChat/settings.ts';
import { chatProviderTools, removeNativeTool } from '../packages/chat/src/providerChat/tools.ts';

const model = (provider, name = 'fixture') => ({ provider, id: `${provider}/${name}` });

test('badges use native tool entries from active providers, without a list of supported tool types', () => {
  const settings = {
    together: { tools: [{ type: 'custom_future_tool' }, { nativeLookup: {} }, { type: 'function', function: { name: 'list_records' } }] },
    google: { tools: [{ type: 'google_search' }] },
  };
  assert.deepEqual(chatProviderTools(settings, []), []);
  assert.deepEqual(chatProviderTools(settings, [model('google')]).map(({ label }) => label), ['Google search']);
  const tools = chatProviderTools(settings, [model('together'), model('together', 'second')]);
  assert.deepEqual(tools.map(({ provider, label }) => [provider, label]), [
    ['together', 'Custom future tool'], ['together', 'Native Lookup'], ['together', 'List records'],
  ]);
});

test('badges preserve the source index when existing request preparation skips or normalizes tools', () => {
  const file = { type: 'file_search', vector_store_ids: [] };
  const shell = { type: 'shell', environment: { type: 'container_auto', skills: [{ type: 'skill_reference', skill_id: '' }] } };
  const search = { type: 'tool_search', execution: 'client' };
  const web = { type: 'web_search', search_context_size: 'low' };
  const secondWeb = { type: 'web_search', search_context_size: 'high' };
  const settings = { openai: { tools: [file, shell, search, web, secondWeb], seed: 0 }, google: { tools: [{ type: 'code_execution' }] } };
  const active = [model('openai')];
  const badges = chatProviderTools(settings, active);
  assert.deepEqual(badges.map(({ index }) => index), [1, 3, 4]);
  assert.deepEqual(chatProviderTools(settings, active, true).map(({ index }) => index), [1, 2, 3, 4]);
  assert.deepEqual(chatProviderRequest(settings, active[0].id)?.providerMetadata.openai.tools, [
    { type: 'shell', environment: { type: 'container_auto' } }, web, secondWeb,
  ]);
  const next = removeNativeTool(settings, badges[1]);
  assert.deepEqual(next.openai, { tools: [file, shell, search, secondWeb], seed: 0 });
  assert.equal(next.google, settings.google);
  assert.equal(next.openai.tools[1], shell);
  assert.equal(settings.openai.tools.length, 5);
  assert.equal(removeNativeTool(next, badges[1]), next); // A stale badge must not remove another entry.
  assert.deepEqual(removeNativeTool(settings, badges[0]).openai.tools, [file, search, web, secondWeb]);
});

test('removing the last tool clears only the native tools field (or an otherwise empty provider)', () => {
  const value = { type: 'future_tool' };
  const entry = { provider: 'example', index: 0, value };
  assert.deepEqual(removeNativeTool({ example: { tools: [value], other: false } }, entry), { example: { other: false } });
  assert.deepEqual(removeNativeTool({ example: { tools: [value] } }, entry), {});
});
