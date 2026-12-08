import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSkillDiscovery } from '../packages/chat/src/skillDiscovery.ts';
import { normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { activeChatTools } from '../packages/chat/src/localPlugins.ts';

test('migrates legacy Skill search to a client discovery preference without keeping the Local toggle', () => {
  const migrated = normalizeChatPreferences({ plugins: ['skill-search'] });
  assert.deepEqual(migrated.search.skillDiscovery, { enabled: true, execution: 'client' });
  assert.deepEqual(migrated.plugins, []);
  assert.equal(normalizeChatPreferences({}).search.skillDiscovery, undefined);
  const disabled = normalizeChatPreferences({ plugins: ['skill-search'], search: { skillDiscovery: { enabled: false, execution: 'hosted', model: 'fixture/selector' } } });
  assert.deepEqual(disabled.search.skillDiscovery, { enabled: false, execution: 'hosted', model: 'fixture/selector' });
});

test('client discovery prefers Decisions without loading an archive or trusting output as an ID', async () => {
  let modelCalls = 0;
  const signal = new AbortController().signal;
  const discovery = createSkillDiscovery([], {
    readCatalog: async () => ({ skills: [
      { id: 'fixture/notes', name: 'Note taker', description: 'Summarize notes.' },
      { id: 'fixture/planner', name: 'Plan a day', description: 'Create daily tasks.' },
    ], incomplete: false }),
    download: () => assert.fail('search must not download skill data'),
  }, { decision: { model: 'fixture/selector', endpoint: '/api/decisions', instructions: 'Choose relevant skills.', gateway: {
    async decideSearch(endpoint, model, state, questions) {
      modelCalls++;
      assert.equal(model, 'fixture/selector');
      assert.equal(endpoint, '/api/decisions');
      assert.deepEqual(JSON.parse(state), { goal: 'Plan a schedule' });
      assert.equal(questions.length, 2);
      return [.1, .97];
    },
  } } });
  assert.equal((await discovery.search('', 20, signal)).skills.length, 2);
  assert.equal(modelCalls, 0);
  const result = await discovery.search('Plan a schedule', 20, signal);
  assert.deepEqual(result.skills.map(skill => skill.skill_id), ['fixture/planner']);
  assert.equal(modelCalls, 1);
  assert.equal(await discovery.resolve('fixture/not-offered', true, signal), undefined);
  await assert.rejects(discovery.resolve('fixture/planner', false, signal), /activate_discovered_skill/);
});

test('read-only discovery keeps catalog search, hides activation, and refuses a direct activation attempt', async () => {
  const saved = normalizeChatPreferences({
    dateTime: { enabled: true, execution: 'hosted', require_approval: 'never' },
    search: { skillDiscovery: { enabled: true, execution: 'hosted', require_approval: 'always', allowed_tools: { read_only: true } },
      resourceSearch: { enabled: true, execution: 'hosted', require_approval: true, allowed_tools: { read_only: true } } },
  });
  assert.equal(saved.dateTime.require_approval, 'never');
  assert.deepEqual(saved.search.skillDiscovery, { enabled: true, execution: 'hosted', require_approval: 'always', allowed_tools: { read_only: true } });
  assert.deepEqual(saved.search.resourceSearch, { enabled: true, execution: 'hosted' });
  const tools = activeChatTools({ mode: 'gateway' }, ['skill-search'], false, [], true, undefined, true, undefined, true);
  assert.deepEqual(tools.map(tool => tool.definition.name), ['activate_skill', 'read_skill_resource', 'discover_skills']);
  const signal = new AbortController().signal;
  const discovery = createSkillDiscovery([], {
    readCatalog: async () => ({ skills: [{ id: 'fixture/notes', name: 'Notes', description: 'Summarize notes.' }], incomplete: false }),
    download: () => assert.fail('read-only discovery must not download an archive'),
  }, undefined, true);
  assert.equal((await discovery.search('', 10, signal)).skills[0].skill_id, 'fixture/notes');
  await assert.rejects(discovery.resolve('fixture/notes', true, signal), /read-only/);
  await assert.rejects(discovery.resolve('fixture/notes', false, signal), /read-only/);
});
