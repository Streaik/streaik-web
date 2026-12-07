import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRequestContext, requestContextText, withUserLocation } from '../packages/chat/src/chatContext.ts';

test('user context serializes only the identity fields supplied by the host', () => {
  const preferences = { preferredLanguage: 'nl', darkMode: true };
  for (const identity of [undefined, { name: 'Taylor Smith', email: 'taylor@example.test' }, { accountId: 'test-account' }]) {
    const config = buildRequestContext('Streaik', 'nl', true, [], [], identity);
    const [system, user] = requestContextText(config).map(JSON.parse);
    assert.ok(system.systemInformation);
    assert.deepEqual(user, { ...preferences, ...identity });
  }
});

test('system information contains static metadata only', () => {
  const [system] = requestContextText(buildRequestContext('Streaik', 'nl', true)).map(JSON.parse);
  assert.deepEqual(system, { systemInformation: { appName: 'Streaik', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
});

test('a context without system information serializes only the supplied instructions', () => {
  assert.deepEqual(requestContextText({ chatInstructions: 'Keep it concise.' }), ['Keep it concise.']);
});

test('coordinates augment only the user context for the request with a fresh fix', () => {
  const base = { user: { preferredLanguage: 'nl', darkMode: true } };
  const location = { latitude: 52.25, longitude: 5.125, accuracy: 30 };
  assert.strictEqual(withUserLocation(base, undefined), base);
  assert.equal(withUserLocation(undefined, undefined), undefined);
  assert.deepEqual(requestContextText(withUserLocation(undefined, location)).map(JSON.parse), [{ location }]);
  assert.deepEqual(requestContextText(withUserLocation(base, location)).map(JSON.parse), [{ ...base.user, location }]);
  assert.deepEqual(base.user, { preferredLanguage: 'nl', darkMode: true });
});
