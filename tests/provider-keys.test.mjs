import assert from 'node:assert/strict';
import test from 'node:test';
import directory from '../packages/chat/src/provider-directory.json' with { type: 'json' };
import { agentProviderHeaders, catalogKeyProviders, providerHeaders } from '../samples/byok/src/providerKeys.ts';
import { createVault, unlockVault } from '../packages/chat/src/credentialVault.ts';
import { createGateway } from '../packages/gateway/src/index.ts';

test('the BYOK Echo demo opts in only on the configured gateway model-list request', async () => {
  const keys = { openai: 'demo-openai-key' };
  assert.equal(providerHeaders(keys, { kind: 'models' }).get('x-echo-key'), null);
  assert.equal(providerHeaders(keys, { kind: 'chat', provider: 'echo' }, true).get('x-echo-key'), null);
  assert.equal(agentProviderHeaders(keys, ['echo/echo']).get('x-echo-key'), null);
  const calls = [];
  const gateway = createGateway(new URL('https://gateway.example/gateway/'), request => providerHeaders(keys, request, true), async (url, init) => {
    calls.push([new URL(url).pathname, init.headers.get('x-echo-key'), init.headers.get('x-openai-key')]);
    assert.equal(new URL(url).origin, 'https://gateway.example');
    return Response.json({ data: [] });
  });
  await gateway.listModelCatalog();
  await gateway.listSkills();
  assert.deepEqual(calls, [['/gateway/v1/models', 'demo', keys.openai], ['/gateway/v1/skills', null, keys.openai]]);
  assert.deepEqual(keys, { openai: 'demo-openai-key' });
});

test('BYOK uses the canonical provider IDs and names from the bundled catalog', () => {
  const providers = catalogKeyProviders(directory.providers);
  assert.equal(providers.size, directory.providers.length - 1); // Echo is keyless.
  assert.equal(providers.get('mistral'), 'Mistral');
  assert.equal(providers.get('spacexsi'), 'SpaceXSI');
  assert.equal(providers.get('google'), 'Google');
  assert.equal(providers.has('xai'), false);
  assert.equal(providers.has('spacexai'), false);
  assert.equal(providers.has('echo'), false);
});

test('BYOK sends the canonical credentials and never sends retired keys', () => {
  const keys = { mistral: 'fixture-mistral', spacexsi: 'fixture-spacexsi', xai: 'old-key', spacexai: 'other-old-key' };
  assert.deepEqual(Object.fromEntries(providerHeaders(keys, { kind: 'models' })), {
    'x-mistral-key': 'fixture-mistral', 'x-spacexsi-key': 'fixture-spacexsi',
  });
  for (const kind of ['chat', 'decision', 'image', 'video', 'transcription', 'speech', 'realtime', 'skill']) {
    assert.deepEqual([...providerHeaders(keys, { kind, provider: 'mistral' })], [['x-mistral-key', 'fixture-mistral']]);
    assert.deepEqual([...providerHeaders(keys, { kind, provider: 'spacexsi' })], [['x-spacexsi-key', 'fixture-spacexsi']]);
    assert.deepEqual([...providerHeaders(keys, { kind, provider: 'xai' })], []);
    assert.deepEqual([...providerHeaders(keys, { kind, provider: 'spacexai' })], []);
  }
  assert.deepEqual([...agentProviderHeaders(keys, ['spacexsi/grok-4.7', 'xai/grok-4', 'spacexai/grok-4'])], [['x-spacexsi-key', 'fixture-spacexsi']]);
});

test('OpenCode Console and Go use separate Gateway credentials', () => {
  const former = 'opencode' + 'zen';
  const byId = new Map(directory.providers.map(provider => [provider.id, provider]));
  assert.equal(byId.get('opencodeconsole').name, 'OpenCode Console');
  assert.equal(byId.get('opencodego').name, 'OpenCode Go');
  assert.equal(byId.get('opencodeconsole').apiBaseUrl, undefined);
  assert.equal(byId.get('opencodego').apiBaseUrl, undefined);
  assert.equal(byId.has(former), false);
  const keys = { opencodeconsole: 'console-key', opencodego: 'go-key' };
  assert.deepEqual(Object.fromEntries(providerHeaders(keys, { kind: 'models' })), {
    'x-opencodeconsole-key': 'console-key', 'x-opencodego-key': 'go-key',
  });
});

test('BYOK sends only catalog-declared settings with their eligible provider key', () => {
  const keys = { cloudflare: 'fixture-cloudflare', byteplus: 'fixture-byteplus', speechmatics: 'legacy-key' };
  const settings = { cloudflare: { AccountId: '0123456789abcdef0123456789abcdef', Unknown: 'never-send' },
    byteplus: { Region: 'eu-west' }, gradium: { Region: 'us' } };
  assert.deepEqual(Object.fromEntries(providerHeaders(keys, { kind: 'models' }, false, settings)), {
    'x-cloudflare-key': keys.cloudflare, 'x-cloudflare-accountid': settings.cloudflare.AccountId,
    'x-byteplus-key': keys.byteplus, 'x-byteplus-region': 'eu-west',
  });
  assert.deepEqual(Object.fromEntries(providerHeaders(keys, { kind: 'chat', provider: 'cloudflare' }, false, settings)), {
    'x-cloudflare-key': keys.cloudflare, 'x-cloudflare-accountid': settings.cloudflare.AccountId,
  });
  assert.deepEqual(Object.fromEntries(agentProviderHeaders(keys, ['byteplus/test', 'speechmatics/test'], settings)), {
    'x-byteplus-key': keys.byteplus, 'x-byteplus-region': 'eu-west',
  });
});

test('provider settings round trip in the existing credential vault; older key-only vaults still load', async () => {
  const password = 'test-only-passphrase';
  const scope = 'byok-settings-test';
  const encrypt = await createVault(password, scope);
  const legacy = { providers: { cloudflare: 'fixture-key' }, mcp: {} };
  assert.deepEqual((await unlockVault(await encrypt(legacy), password, scope)).data, legacy);
  const current = { ...legacy, providerSettings: { cloudflare: { AccountId: '0123456789abcdef0123456789abcdef' } } };
  assert.deepEqual((await unlockVault(await encrypt(current), password, scope)).data, current);
});

test('the encrypted vault keeps active and additional provider IDs, even beyond the old 14 KB limit', async () => {
  const keys = { spacexsi: 'fixture-spacexsi', mistral: 'fixture-mistral', openai: 'fixture-openai',
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`fixture-${i}`, 'a'.repeat(4096)])),
  };
  const passphrase = 'test-only-passphrase';
  const scope = 'https://gateway.example.test/';
  const encrypt = await createVault(passphrase, scope);
  const raw = await encrypt({ providers: keys, mcp: {} });
  assert.ok(raw.length > 14_000);
  assert.ok(!raw.includes('fixture-mistral'));
  assert.deepEqual((await unlockVault(raw, passphrase, scope)).data.providers, keys);
});
