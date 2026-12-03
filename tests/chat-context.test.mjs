import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRequestContext, requestContextText, snapshotRequestContext, withUserLocation } from '../packages/chat/src/chatContext.ts';

test('user context serializes only the identity fields supplied by the host', () => {
  const preferences = { preferredLanguage: 'nl', darkMode: true };
  for (const identity of [undefined, { name: 'Taylor Smith', email: 'taylor@example.test' }, { accountId: 'test-account' }]) {
    const config = buildRequestContext('Streaik', 'nl', true, [], [], identity);
    const [system, user] = requestContextText(snapshotRequestContext(config)).map(JSON.parse);
    assert.ok(system.systemInformation);
    assert.deepEqual(user, { ...preferences, ...identity });
  }
});

test('system timestamps describe the same instant in UTC and the reported time zone', () => {
  const config = { system: { systemInformation: { appName: 'Streaik', timezone: 'Europe/Amsterdam' } },
    user: { preferredLanguage: 'nl', darkMode: true } };
  for (const [utcNow, localNow] of [
    ['2026-12-01T18:31:17.829Z', '01/12/2026, 19:31:17'],
    ['2026-12-31T23:00:00.000Z', '01/01/2027, 00:00:00'],
    ['2026-03-29T00:59:59.999Z', '29/03/2026, 01:59:59'],
    ['2026-03-29T01:00:00.000Z', '29/03/2026, 03:00:00'],
  ]) {
    const snapshot = snapshotRequestContext(config, new Date(utcNow));
    const system = { systemInformation: { appName: 'Streaik', timezone: 'Europe/Amsterdam', utcNow, localNow } };
    assert.deepEqual(snapshot, { ...config, system });
    assert.deepEqual(requestContextText(snapshot).map(text => JSON.parse(text)), [system, config.user]);
  }
  assert.deepEqual(config.system.systemInformation, { appName: 'Streaik', timezone: 'Europe/Amsterdam' });
});

test('snapshotting does not add system information to a context without it', () => {
  const config = { chatInstructions: 'Keep it concise.' };
  assert.deepEqual(snapshotRequestContext(config), config);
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
