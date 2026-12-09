import assert from 'node:assert/strict';
import test from 'node:test';
import { InteractionRequiredAuthError } from '@azure/msal-browser';
import { createVault, unlockVault } from '../packages/chat/src/credentialVault.ts';
import { createEntraAuth } from '../samples/entra/src/auth.ts';
import { createGateway } from '../packages/gateway/src/index.ts';

const tenantId = '11111111-1111-1111-1111-111111111111';
const clientId = '22222222-2222-2222-2222-222222222222';
const scope = 'api://33333333-3333-3333-3333-333333333333/access_as_user';
const account = { tenantId, homeAccountId: 'mock-account', username: 'test@example.invalid' };
const site = new URL('https://streaik.example.invalid/chat/');
const config = { tenantId, clientId, scope };

function tabStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

function mockMsal(overrides = {}) {
  return {
    initialize: async () => {}, handleRedirectPromise: async () => null,
    getAllAccounts: () => [], getActiveAccount: () => null, setActiveAccount: () => {},
    loginRedirect: async () => assert.fail('Unexpected Microsoft login redirect'), logoutRedirect: async () => {},
    clearCache: async () => {}, acquireTokenSilent: async () => assert.fail('Unexpected silent token request'), ...overrides,
  };
}

test('vault authenticates its gateway scope and ciphertext, and uses a fresh IV for each save', async () => {
  const passphrase = 'a test-only passphrase';
  const scope = 'https://example.invalid/gateway/';
  const binding = JSON.stringify(['scope', 'maps', 'https://example.invalid/mcp/maps']);
  const data = { providers: { openai: 'test-provider-key' }, mcp: { [binding]: {
    fields: [['x-key:key', 'a dedicated MCP key'], ['x-secret:secret', 'another secret']], rows: [],
  } } };
  const encrypt = await createVault(passphrase, scope);
  const encoded = await encrypt(data);
  for (const value of ['test-provider-key', 'a dedicated MCP key', 'another secret', passphrase]) assert.ok(!encoded.includes(value));
  const record = JSON.parse(encoded);
  assert.notEqual(record.iv, JSON.parse(await encrypt(data)).iv);
  const unlocked = await unlockVault(encoded, passphrase, scope);
  assert.deepEqual(unlocked.data, data);
  const cleared = { ...data, mcp: {} };
  assert.deepEqual((await unlockVault(await unlocked.encrypt(cleared), passphrase, scope)).data, cleared);
  await assert.rejects(unlockVault(encoded, 'not the passphrase', scope));
  await assert.rejects(unlockVault(encoded, passphrase, 'https://other.invalid/gateway/'));
  record.iv = (record.iv.startsWith('A') ? 'B' : 'A') + record.iv.slice(1);
  await assert.rejects(unlockVault(JSON.stringify(record), passphrase, scope));
});

test('a version 1 provider-only vault opens without rewriting its data and can be upgraded on save', async () => {
  const password = 'legacy-fixture-password';
  const scope = 'https://gateway.example.test/';
  const enc = new TextEncoder();
  const salt = new Uint8Array(16).fill(42);
  const iv = new Uint8Array(12).fill(7);
  const secret = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' }, secret,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`streaik/provider-keys/1\n${scope}`) },
    key, enc.encode(JSON.stringify({ google: 'keep-this', xai: 'retired' })));
  const encode = value => Buffer.from(value).toString('base64');
  const legacy = JSON.stringify({ version: 1, salt: encode(salt), iv: encode(iv), ciphertext: encode(encrypted) });
  const { data, encrypt } = await unlockVault(legacy, password, scope);
  assert.deepEqual(data, { providers: { google: 'keep-this' }, mcp: {} });
  const binding = JSON.stringify(['profile', 'mcp', 'https://example.invalid/mcp']);
  const updated = { ...data, mcp: { [binding]: { fields: [], rows: [{ name: 'X-Api-Key', value: 'dedicated' }] } } };
  const upgraded = await encrypt(updated);
  assert.equal(JSON.parse(upgraded).version, 2);
  assert.deepEqual((await unlockVault(upgraded, password, scope)).data, updated);
});

test('Entra uses a delegated gateway scope, sends only the access token, and disarms on sign-out', async () => {
  let active = null;
  let completeRefresh;
  let leavePage;
  const storage = tabStorage();
  const signedOut = await createEntraAuth(config, site, options => {
    assert.equal(options.auth.authority, `https://login.microsoftonline.com/${tenantId}`);
    assert.equal(options.auth.redirectUri, `${site.href}auth-redirect.html`);
    assert.equal(options.cache.cacheLocation, 'sessionStorage');
    return mockMsal({ loginRedirect: request => {
      assert.deepEqual(request, { scopes: [scope] });
      return new Promise(resolve => { leavePage = resolve; });
    } });
  }, storage);
  await assert.rejects(signedOut.headers(), /Sign in with Microsoft/);
  const navigation = signedOut.signIn();

  const auth = await createEntraAuth(config, site, () => {
    let initialized = false;
    return mockMsal({
      initialize: async () => { initialized = true; },
      handleRedirectPromise: async () => { assert.ok(initialized); return { account }; },
      getAllAccounts: () => [account, { tenantId, homeAccountId: 'old-account' }],
      getActiveAccount: () => ({ tenantId, homeAccountId: 'old-account' }),
      setActiveAccount: (item) => { active = item; },
      logoutRedirect: async (request) => { assert.deepEqual(request, { account, postLogoutRedirectUri: site.href }); },
      acquireTokenSilent: async (request) => {
        assert.equal(request.account, account);
        assert.deepEqual(request.scopes, [scope]);
        if (completeRefresh === null) await new Promise((resolve) => { completeRefresh = resolve; });
        return { accessToken: 'test-access-token', idToken: 'test-id-token' };
      },
    });
  }, storage);
  leavePage();
  await navigation;
  assert.equal(auth.getAccount(), account);
  assert.equal(active, account);
  const gateway = createGateway(new URL('https://streaik.example.invalid/gateway/'), auth.headers, async (url, init) => {
    assert.equal(url, 'https://streaik.example.invalid/gateway/v1/models');
    assert.deepEqual([...init.headers], [['authorization', 'Bearer test-access-token']]);
    return Response.json({ data: [] });
  });
  await gateway.listModels();
  completeRefresh = null;
  const pending = auth.headers();
  await auth.signOut();
  completeRefresh();
  await assert.rejects(pending, /Reload the app to sign in again/);
  assert.equal(active, null);
  await assert.rejects(auth.headers(), /Sign in with Microsoft/);
  const logoutLanding = await createEntraAuth(config, site, () => mockMsal({ getAllAccounts: () => [account] }), storage);
  assert.ok(logoutLanding.signedOut);
  assert.equal(logoutLanding.getAccount(), null);
  const newVisit = await createEntraAuth(config, site, () => mockMsal(), storage);
  assert.equal(newVisit.signedOut, false);
});

test('Entra quietly reuses a cached gateway session, but not an expired or out-of-tenant session', async () => {
  const foreign = { ...account, tenantId: 'other-tenant' };
  for (const expired of [false, true]) {
    const auth = await createEntraAuth(config, site, () => mockMsal({
      getAllAccounts: () => [account, foreign], getActiveAccount: () => foreign,
      acquireTokenSilent: async request => {
        assert.deepEqual(request, { account, scopes: [scope] });
        if (expired) throw new InteractionRequiredAuthError('login_required');
        return { accessToken: 'cached-token' };
      },
    }), tabStorage());
    assert.equal(auth.getAccount(), expired ? null : account);
  }
});

test('Entra does not loop after missing, rejected or out-of-tenant redirect responses', async () => {
  for (const [handleRedirectPromise, message] of [
    [async () => null, /sign-in did not complete/],
    [async () => { throw new Error('access_denied'); }, /sign-in did not complete/],
    [async () => ({ account: { ...account, tenantId: 'other-tenant' } }), /configured Microsoft Entra tenant/],
  ]) {
    const storage = tabStorage();
    let leavePage;
    const auth = await createEntraAuth(config, site, () => mockMsal({
      loginRedirect: () => new Promise(resolve => { leavePage = resolve; }),
    }), storage);
    const navigation = auth.signIn();
    await assert.rejects(createEntraAuth(config, site, () => mockMsal({ handleRedirectPromise }), storage), message);
    assert.equal((await createEntraAuth(config, site, () => mockMsal(), storage)).getAccount(), null);
    leavePage();
    await navigation;
  }
});

test('Entra acquires separate optional API tokens on demand', async () => {
  const mcpScope = 'api://44444444-4444-4444-4444-444444444444/mcp_access';
  const agentScope = 'api://55555555-5555-5555-5555-555555555555/agent_access';
  const contentScopes = ['api://66666666-6666-6666-6666-666666666666/content_read', 'api://66666666-6666-6666-6666-666666666666/content_write'];
  const imagesScope = 'api://77777777-7777-7777-7777-777777777777/mcp_access';
  const silentRequests = [];
  const tokens = new Map([[scope, 'chat-token'], [mcpScope, 'mcp-token'], [agentScope, 'agent-token'], [imagesScope, 'images-token']]);
  let releaseContent;
  const auth = await createEntraAuth({ ...config, mcpScope, agentScope, contentScopes, mcpScopes: { images: imagesScope } }, site, () => mockMsal({
    handleRedirectPromise: async () => ({ account }),
    acquireTokenSilent: async (request) => {
      assert.equal(request.account, account);
      silentRequests.push(request.scopes);
      if (request.scopes[0] === contentScopes[0]) {
        assert.deepEqual(request.scopes, contentScopes);
        if (releaseContent === null) await new Promise(resolve => { releaseContent = resolve; });
        return { accessToken: 'content-token' };
      }
      assert.equal(request.scopes.length, 1);
      return { accessToken: tokens.get(request.scopes[0]) };
    },
  }), tabStorage());
  assert.ok(auth.hasContentScopes);
  assert.deepEqual(silentRequests, []);
  const session = auth.sessionVersion();
  assert.deepEqual(await auth.contentHeaders(session), { Authorization: 'Bearer content-token' });
  assert.deepEqual(await auth.headers(), { Authorization: 'Bearer chat-token' });
  assert.deepEqual(await auth.mcpHeaders(), { Authorization: 'Bearer mcp-token' });
  assert.deepEqual(await auth.mcpHeaders('images'), { Authorization: 'Bearer images-token' });
  assert.deepEqual(await auth.agentHeaders(), { Authorization: 'Bearer agent-token' });
  assert.deepEqual(silentRequests, [contentScopes, [scope], [mcpScope], [imagesScope], [agentScope]]);
  releaseContent = null;
  const pending = auth.contentHeaders(session);
  await auth.signOut();
  releaseContent();
  await assert.rejects(pending, /Could not obtain a content access token/);
  await assert.rejects(auth.contentHeaders(session), /Sign in/);
  await assert.rejects(auth.mcpHeaders(), /Sign in/);
  await assert.rejects(auth.agentHeaders(), /Sign in/);
});

test('missing consent for optional Entra APIs does not prompt or invalidate gateway sign-in', async () => {
  const agentScope = 'api://agents/agent_access';
  const mcpScope = 'api://mcp/mcp_access';
  const contentScopes = ['api://content/content_read'];
  const auth = await createEntraAuth({ ...config, agentScope, mcpScope, contentScopes }, site, () => mockMsal({
    handleRedirectPromise: async () => ({ account }),
    acquireTokenSilent: async ({ scopes }) => {
      if (scopes.length === 1 && scopes[0] === scope) return { accessToken: 'chat-token' };
      throw new InteractionRequiredAuthError('consent_required');
    },
    acquireTokenPopup: async () => assert.fail('Optional APIs must not open a popup'),
    acquireTokenRedirect: async () => assert.fail('Optional APIs must not redirect'),
  }), tabStorage());

  const session = auth.sessionVersion();
  await assert.rejects(auth.agentHeaders(), /agent API permissions/);
  await assert.rejects(auth.mcpHeaders(), /MCP API permissions/);
  await assert.rejects(auth.contentHeaders(session), /cloud storage permissions/);
  assert.equal(auth.getAccount(), account);
  assert.equal(auth.sessionVersion(), session);
  assert.deepEqual(await auth.headers(), { Authorization: 'Bearer chat-token' });
});
