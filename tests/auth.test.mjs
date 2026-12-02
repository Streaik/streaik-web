import assert from 'node:assert/strict';
import test from 'node:test';
import { InteractionRequiredAuthError } from '@azure/msal-browser';
import { createVault, unlockVault } from '../samples/byok/src/vault.ts';
import { createEntraAuth } from '../samples/entra/src/auth.ts';
import { createGateway } from '../packages/gateway/src/index.ts';

test('vault authenticates its gateway scope and ciphertext, and uses a fresh IV for each save', async () => {
  const passphrase = 'a test-only passphrase';
  const scope = 'https://example.invalid/gateway/';
  const keys = { openai: 'test-provider-key' };
  const encrypt = await createVault(passphrase, scope);
  const encoded = await encrypt(keys);
  assert.ok(!encoded.includes(keys.openai) && !encoded.includes(passphrase));
  const record = JSON.parse(encoded);
  assert.notEqual(record.iv, JSON.parse(await encrypt(keys)).iv);
  const unlocked = await unlockVault(encoded, passphrase, scope);
  assert.deepEqual(unlocked.keys, keys);
  assert.deepEqual((await unlockVault(await unlocked.encrypt({}), passphrase, scope)).keys, {});
  await assert.rejects(unlockVault(encoded, 'not the passphrase', scope));
  await assert.rejects(unlockVault(encoded, passphrase, 'https://other.invalid/gateway/'));
  record.iv = (record.iv.startsWith('A') ? 'B' : 'A') + record.iv.slice(1);
  await assert.rejects(unlockVault(JSON.stringify(record), passphrase, scope));
});

test('Entra uses a delegated gateway scope, sends only the access token, and disarms on sign-out', async () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const clientId = '22222222-2222-2222-2222-222222222222';
  const scope = 'api://33333333-3333-3333-3333-333333333333/access_as_user';
  const account = { tenantId, homeAccountId: 'mock-account', username: 'test@example.invalid' };
  const site = new URL('https://streaik.example.invalid/chat/');
  let active = null;
  let completeRefresh;
  const auth = await createEntraAuth({ tenantId, clientId, scope }, site, (config) => {
    assert.equal(config.auth.authority, `https://login.microsoftonline.com/${tenantId}`);
    assert.equal(config.auth.redirectUri, `${site.href}auth-redirect.html`);
    assert.equal(config.cache.cacheLocation, 'sessionStorage');
    return {
      initialize: async () => {}, getAllAccounts: () => [], getActiveAccount: () => active,
      setActiveAccount: (item) => { active = item; },
      loginPopup: async (request) => { assert.deepEqual(request.scopes, [scope]); return { account }; },
      logoutPopup: async (request) => { assert.equal(request.account, account); },
      acquireTokenSilent: async (request) => {
        assert.equal(request.account, account);
        assert.deepEqual(request.scopes, [scope]);
        if (completeRefresh === null) await new Promise((resolve) => { completeRefresh = resolve; });
        return { accessToken: 'test-access-token', idToken: 'test-id-token' };
      },
    };
  });
  await assert.rejects(auth.headers(), /Sign in with Microsoft/);
  assert.equal(await auth.signIn(), account);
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
  await assert.rejects(pending, /Sign in again/);
  assert.equal(active, null);
  await assert.rejects(auth.headers(), /Sign in with Microsoft/);
});

test('Entra signs in with only the gateway scope and acquires separate tokens on demand', async () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const clientId = '22222222-2222-2222-2222-222222222222';
  const scope = 'api://33333333-3333-3333-3333-333333333333/access_as_user';
  const mcpScope = 'api://44444444-4444-4444-4444-444444444444/mcp_access';
  const agentScope = 'api://55555555-5555-5555-5555-555555555555/agent_access';
  const contentScopes = ['api://66666666-6666-6666-6666-666666666666/content_read', 'api://66666666-6666-6666-6666-666666666666/content_write'];
  const imagesScope = 'api://77777777-7777-7777-7777-777777777777/mcp_access';
  const account = { tenantId, homeAccountId: 'mock-account' };
  const silentRequests = [];
  const tokens = new Map([[scope, 'chat-token'], [mcpScope, 'mcp-token'], [agentScope, 'agent-token'], [imagesScope, 'images-token']]);
  let active = null;
  let releaseContent;
  const auth = await createEntraAuth({ tenantId, clientId, scope, mcpScope, agentScope, contentScopes, mcpScopes: { images: imagesScope } }, new URL('https://example.invalid/'), () => ({
    initialize: async () => {}, getAllAccounts: () => [], getActiveAccount: () => active,
    setActiveAccount: (item) => { active = item; },
    loginPopup: async (request) => { assert.deepEqual(request, { scopes: [scope], prompt: 'select_account' }); return { account }; },
    logoutPopup: async () => {},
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
  }));
  await assert.rejects(auth.mcpHeaders(), /Sign in/);
  await assert.rejects(auth.agentHeaders(), /Sign in/);
  await assert.rejects(auth.contentHeaders(auth.sessionVersion()), /Sign in/);
  assert.ok(auth.hasContentScopes);
  await auth.signIn();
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
  await auth.signIn();
  releaseContent();
  await assert.rejects(pending, /Could not obtain a content access token/);
  await assert.rejects(auth.contentHeaders(session), /Sign in/);
  await auth.signOut();
  await assert.rejects(auth.mcpHeaders(), /Sign in/);
  await assert.rejects(auth.agentHeaders(), /Sign in/);
});

test('missing consent for optional Entra APIs does not prompt or invalidate gateway sign-in', async () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const clientId = '22222222-2222-2222-2222-222222222222';
  const scope = 'api://gateway/gateway_access';
  const agentScope = 'api://agents/agent_access';
  const mcpScope = 'api://mcp/mcp_access';
  const contentScopes = ['api://content/content_read'];
  const account = { tenantId, homeAccountId: 'mock-account' };
  let popups = 0;
  const auth = await createEntraAuth({ tenantId, clientId, scope, agentScope, mcpScope, contentScopes }, new URL('https://example.invalid/'), () => ({
    initialize: async () => {}, getAllAccounts: () => [], getActiveAccount: () => null, setActiveAccount: () => {},
    loginPopup: async () => { popups++; return { account }; },
    acquireTokenSilent: async ({ scopes }) => {
      if (scopes.length === 1 && scopes[0] === scope) return { accessToken: 'chat-token' };
      throw new InteractionRequiredAuthError('consent_required');
    },
    acquireTokenPopup: async () => { popups++; assert.fail('Optional APIs must not open a popup'); },
  }));

  assert.equal(await auth.signIn(), account);
  const session = auth.sessionVersion();
  await assert.rejects(auth.agentHeaders(), /agent API permissions/);
  await assert.rejects(auth.mcpHeaders(), /MCP API permissions/);
  await assert.rejects(auth.contentHeaders(session), /cloud storage permissions/);
  assert.equal(popups, 1);
  assert.equal(auth.getAccount(), account);
  assert.equal(auth.sessionVersion(), session);
  assert.deepEqual(await auth.headers(), { Authorization: 'Bearer chat-token' });
});
