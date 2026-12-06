import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { callMcpTool, discoverMcpServer, mcpOAuthEligible, probeMcpOAuth } from '../packages/chat/src/mcp.ts';
import { createMcpOAuthConnections, finishMcpOAuth, prepareMcpOAuth, relayMcpOAuthCallback } from '../packages/chat/src/mcpOAuth.ts';

const resource = 'https://mcp.example.test/team/work';
const issuer = 'https://auth.example.test/tenant';
const metadataUrl = 'https://mcp.example.test/oauth-info';
const issuerMetadata = 'https://auth.example.test/.well-known/oauth-authorization-server/tenant';
const redirectUri = 'https://web.example.test/mcp-oauth-callback.html';
const options = { redirectUri };
const state = 'a'.repeat(64);
const signal = () => AbortSignal.timeout(10_000);
const challenge = () => new Response(null, { status: 401, headers: {
  'WWW-Authenticate': `Bearer resource_metadata="${metadataUrl}", scope="items:read"`,
} });

function fixture(t, { metadata = {}, protectedResource = resource, useFallback = false } = {}) {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls = [];
  let authorization;
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const form = req.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded') ? new URLSearchParams(await req.clone().text()) : undefined;
    calls.push({ url: req.url, method: req.method, form, bearer: req.headers.get('authorization') });
    assert.equal(req.redirect, 'error');
    assert.equal(req.credentials, 'omit');
    if (req.url === metadataUrl || useFallback && req.url === 'https://mcp.example.test/.well-known/oauth-protected-resource/team/work')
      return Response.json({ resource: protectedResource, authorization_servers: [issuer], scopes_supported: ['items:read', 'items:write'] });
    if (req.url === issuerMetadata) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
      registration_endpoint: `${issuer}/register`, response_types_supported: ['code'], token_endpoint_auth_methods_supported: ['none'],
      grant_types_supported: ['authorization_code', 'refresh_token'], authorization_response_iss_parameter_supported: true,
      code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true, ...metadata,
    });
    if (req.url === `${issuer}/register`) {
      const registration = await req.json();
      assert.deepEqual(registration.redirect_uris, [redirectUri]);
      assert.equal(registration.token_endpoint_auth_method, 'none');
      return Response.json({ ...registration, client_id: 'registered-browser' }, { status: 201 });
    }
    if (req.url === `${issuer}/token`) {
      assert.equal(form.get('resource'), resource);
      assert.equal(form.get('client_id'), 'registered-browser');
      assert.equal(req.headers.get('authorization'), null);
      if (form.get('grant_type') === 'refresh_token') {
        assert.equal(form.get('refresh_token'), 'refresh-1');
        return Response.json({ access_token: 'renewed-access', refresh_token: 'refresh-2', expires_in: 120, token_type: 'Bearer' });
      }
      assert.equal(form.get('grant_type'), 'authorization_code');
      assert.equal(form.get('redirect_uri'), redirectUri);
      assert.equal(form.get('code'), 'local-code');
      assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), authorization.searchParams.get('code_challenge'));
      return Response.json({ access_token: 'initial-access', refresh_token: 'refresh-1', expires_in: 20, token_type: 'bearer' });
    }
    if (req.url !== resource) return new Response(null, { status: 404 });
    const bearer = req.headers.get('authorization');
    if (req.method === 'DELETE') return new Response(null, { status: 204 });
    if (req.method === 'GET') return new Response(null, { status: 405 });
    const { method, id } = await req.json();
    if (method === 'server/discover') return new Response(null, { status: 405 });
    if (!bearer) return challenge();
    assert.equal(bearer, 'Bearer renewed-access');
    const headers = { 'Mcp-Session-Id': 'fixture-session' };
    if (method === 'initialize') return Response.json({ jsonrpc: '2.0', id, result: {
      protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' },
    } }, { headers });
    assert.equal(req.headers.get('Mcp-Session-Id'), 'fixture-session');
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (method === 'tools/list') return Response.json({ jsonrpc: '2.0', id, result: { tools: [{ name: 'read_item', inputSchema: { type: 'object' } }] } });
    assert.equal(method, 'tools/call');
    return Response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'fixture item' }] } });
  };
  return { calls, authorize: url => { authorization = new URL(url); } };
}

test('OAuth connects explicitly, redeems PKCE, refreshes once and runs a negotiated MCP tool without leaking credentials', async t => {
  const { calls, authorize } = fixture(t);
  const savedWindow = globalThis.window;
  const savedLocation = globalThis.location;
  t.after(() => { globalThis.window = savedWindow; globalThis.location = savedLocation; });
  let popupClosed = false;
  const popup = { opener: {}, closed: false, close: () => { popupClosed = true; }, location: { replace: value => {
    const url = new URL(value);
    authorize(url);
    assert.equal(popup.opener, null);
    assert.equal(url.origin + url.pathname, `${issuer}/authorize`);
    assert.equal(url.searchParams.get('scope'), 'items:read');
    assert.equal(url.searchParams.get('resource'), resource);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    relayMcpOAuthCallback(new URLSearchParams({ code: 'local-code', state: url.searchParams.get('state'), iss: issuer }));
  } } };
  globalThis.location = new URL(redirectUri);
  globalThis.window = { open: () => popup };
  const oauth = createMcpOAuthConnections(options);
  await oauth.connect(resource, signal => probeMcpOAuth(resource, signal));
  assert.ok(popupClosed && oauth.connected(resource));
  assert.equal(await oauth.authorization(resource + '/other', signal()), undefined);
  const tokens = await Promise.all([oauth.authorization(resource, signal()), oauth.authorization(resource, signal())]);
  assert.deepEqual(tokens, ['Bearer renewed-access', 'Bearer renewed-access']);
  assert.equal(calls.filter(call => call.form?.get('grant_type') === 'refresh_token').length, 1);
  const server = { id: 'fixture', title: 'Fixture', endpoint: resource, portable: { manualAuth: true },
    requestHeaders: async signal => ({ Authorization: await oauth.authorization(resource, signal) }) };
  const discovered = await discoverMcpServer(server, signal());
  assert.equal(discovered.anonymous, false);
  assert.equal(discovered.tools[0].remoteName, 'read_item');
  await callMcpTool(discovered.tools[0], {}, signal());
  assert.ok(calls.some(call => call.bearer === 'Bearer renewed-access'));
  assert.ok(calls.every(call => !call.bearer || call.url === resource));
  oauth.disconnect(resource);
  assert.equal(await oauth.authorization(resource, signal()), undefined);
});

test('OAuth rejects stale callbacks, issuer mismatches, mismatched resources and non-S256 providers before sending credentials', async t => {
  const { calls } = fixture(t, { useFallback: true });
  const start = await prepareMcpOAuth(resource, new Response(null, { status: 401 }), {
    ...options, publicClients: { [issuer]: 'preconfigured-client' },
  }, state, signal());
  assert.equal(start.authorizationUrl.searchParams.get('client_id'), 'preconfigured-client');
  const params = new URLSearchParams({ code: 'must-not-send', state, iss: 'https://wrong.example.test' });
  await assert.rejects(finishMcpOAuth(start, params, signal()));
  params.set('iss', issuer); params.append('state', state);
  await assert.rejects(finishMcpOAuth(start, params, signal()));
  assert.ok(calls.every(call => call.method === 'GET' && call.bearer === null));
});

test('OAuth refuses a protected-resource document for another URL', async t => {
  const { calls } = fixture(t, { protectedResource: `${resource}/other` });
  await assert.rejects(prepareMcpOAuth(resource, challenge(), options, state, signal()));
  assert.ok(calls.every(call => call.method === 'GET'));
});

test('OAuth rejects a provider that does not advertise S256', async t => {
  const { calls } = fixture(t, { metadata: { code_challenge_methods_supported: ['plain'] } });
  await assert.rejects(prepareMcpOAuth(resource, challenge(), options, state, signal()));
  assert.ok(calls.every(call => call.method === 'GET'));
});

test('CIMD does not trigger DCR; manual and managed connection defaults stay outside the opt-in path', async t => {
  const { calls } = fixture(t);
  const document = 'https://web.example.test/oauth-client.json';
  const start = await prepareMcpOAuth(resource, challenge(), { ...options, clientMetadataUrl: document }, state, signal());
  assert.equal(start.authorizationUrl.searchParams.get('client_id'), document);
  assert.ok(calls.every(call => call.method === 'GET'));
  const record = { endpoint: resource, source: 'manual', declarations: [] };
  assert.equal(mcpOAuthEligible({}, record), false);
  assert.equal(mcpOAuthEligible({ oauth: options }, record), true);
  assert.equal(mcpOAuthEligible({ oauth: options, base: new URL(resource) }, record), false);
  assert.equal(mcpOAuthEligible({ oauth: options }, { ...record, requiresEntra: true }), false);
});
