import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRequestContext, requestContextText } from '../packages/chat/src/chatContext.ts';

test('user context serializes only the identity fields supplied by the host', () => {
  const preferences = { preferredLanguage: 'nl', darkMode: true };
  for (const identity of [undefined, { name: 'Taylor Smith', email: 'taylor@example.test', id: 'test-oid' }, { id: 'test-account' }]) {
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

test('theme is optional and independent of identity and dark mode', () => {
  const defaults = { preferredLanguage: 'nl', darkMode: false };
  for (const theme of [undefined, 'shadcn', 'Fluent', 'HTML', 'Bootstrap']) {
    const [, user] = requestContextText(buildRequestContext('Streaik', 'nl', false, [], [], undefined, theme)).map(JSON.parse);
    assert.deepEqual(user, { ...defaults, ...(theme && { theme }) });
  }
});
