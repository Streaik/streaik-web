import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isRemoteSkillOff, loadProviderOverrides, parseProviderDefaults, providerEnabled, providerTypes, remoteSkillProvider,
  saveProviderOverrides, setProviderEnabled, visibleProviderChoices,
} from '../packages/chat/src/providerSelection.ts';

test('provider defaults distinguish a missing type from an empty list and use provider IDs', () => {
  const defaults = parseProviderDefaults('{"language":["OpenAI", " openai ", "anthropic"],"skills":[],"invalid":["test"],"speech":false}');
  assert.deepEqual(defaults, { language: ['openai', 'anthropic'], skills: [] });
  assert.equal(parseProviderDefaults('not JSON'), undefined);
  assert.equal(parseProviderDefaults(), undefined);
  assert.equal(providerEnabled(defaults, {}, 'language', 'openai'), true);
  assert.equal(providerEnabled(defaults, {}, 'language', 'google'), false);
  assert.equal(providerEnabled(defaults, {}, 'skills', 'openai'), false);
  assert.equal(providerEnabled(defaults, {}, 'speech', 'openai'), true);
});

test('overrides are sparse and scoped, so a new BYOK provider is enabled for every discovered type', t => {
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  let overrides = setProviderEnabled({}, 'language', 'openai', false);
  overrides = setProviderEnabled(overrides, 'skills', 'anthropic', true);
  saveProviderOverrides('byok', overrides);
  saveProviderOverrides(undefined, overrides);
  assert.deepEqual(loadProviderOverrides('byok'), overrides);
  assert.deepEqual(loadProviderOverrides('entra'), {});
  assert.deepEqual(loadProviderOverrides(), {});
  assert.equal(storage.size, 1);
  assert.equal(providerEnabled({ language: ['openai'] }, overrides, 'language', 'openai'), false);
  assert.equal(providerEnabled({ skills: [] }, overrides, 'skills', 'anthropic'), true);
  assert.equal(providerEnabled(undefined, overrides, 'realtime', 'openai'), true);
  for (const type of providerTypes) assert.equal(providerEnabled(undefined, overrides, type, 'google'), true);
});

test('a provider filter retains the selected skill until removed and does not change the full catalog', () => {
  const catalog = ['openai/skill_selected', 'openai/skill_other', 'anthropic/skill_available'].map(id => ({ id }));
  const defaults = { skills: ['anthropic'] };
  const isOff = ({ id }) => isRemoteSkillOff((type, provider) => providerEnabled(defaults, {}, type, provider), id);
  assert.equal(remoteSkillProvider('anthropic/skill_available'), 'anthropic');
  assert.equal(remoteSkillProvider('unqualified'), undefined);
  assert.deepEqual(visibleProviderChoices(catalog, [catalog[0].id], isOff), [catalog[0], catalog[2]]);
  assert.deepEqual(visibleProviderChoices(catalog, [], isOff), [catalog[2]]);
  assert.equal(catalog.length, 3);
});
