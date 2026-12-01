import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { discoverMcpServer, mcpAppAuth, mcpAppDescriptorHeaders, McpDescriptorAuthUnsupported } from '../packages/chat/src/mcp.ts';
import { mcpDeclarations } from '../packages/chat/src/mcpConfiguration.ts';
import { withEntraGatewayMcpAuth } from '../samples/entra/src/gatewayMcpAuth.ts';

const registryUrl = new URL('https://registry.example.test/v0.1/servers');
const bearerForm = mcpDeclarations([{ name: 'Authorization', value: 'Bearer {access_token}', isRequired: true, isSecret: true,
  variables: { access_token: { isRequired: true, isSecret: true, format: 'string' } } }]);
const record = (endpoint, declarations = []) => ({ endpoint, source: 'registry', declarations, auth: 'app' });

test('only exact configured Gateway MCP endpoints can request the Gateway JWT', async () => {
  const base = new URL('https://gateway.example.test/api/');
  let version = 0;
  let race = false;
  const auth = { getAccount: () => ({}), sessionVersion: () => version, headers: async () => {
    if (race) ++version;
    return { Authorization: 'Bearer gateway-fixture' };
  } };
  const options = withEntraGatewayMcpAuth({ registryUrl }, base, auth);
  const endpoint = `${base}mcp/ai-responses`;
  const allowed = mcpAppAuth(options, record(endpoint));
  assert.ok(allowed.ready && allowed.challengeOnly);
  assert.deepEqual(await allowed.headers(), { Authorization: 'Bearer gateway-fixture' });
  const advertised = mcpAppAuth(options, record(endpoint, bearerForm));
  assert.ok(advertised.ready && advertised.challengeOnly);
  assert.deepEqual(await advertised.headers(), { Authorization: 'Bearer gateway-fixture' });
  assert.throws(() => mcpAppDescriptorHeaders(options, record(endpoint, bearerForm)), McpDescriptorAuthUnsupported);
  for (const target of [endpoint + '/', endpoint + '?other=1', endpoint + '/other', endpoint.replace('ai-responses', 'other'),
    endpoint.replace('/api/', '/'), endpoint.replace('gateway.example.test', 'other.example.test')]) {
    assert.equal(mcpAppAuth(options, record(target)), undefined);
    assert.equal(mcpAppAuth(options, record(target, bearerForm)), undefined);
  }
  assert.equal(mcpAppAuth(options, { ...record(endpoint), source: 'manual' }), undefined);
  assert.equal(mcpAppAuth(options, { ...record(endpoint), declarations: [{ name: 'Authorization' }] }), undefined);
  assert.equal(mcpAppAuth(options, record(endpoint, [{ ...bearerForm[0], value: 'Bearer {provider_api_key}' }])), undefined);
  const doubleSlash = withEntraGatewayMcpAuth({ registryUrl }, new URL('https://gateway.example.test//other.example.test/'), auth);
  assert.equal(mcpAppAuth(doubleSlash, record('https://other.example.test/mcp/ai-responses')), undefined);
  race = true;
  await assert.rejects(allowed.headers(), /sign-in changed/);
});

test('Gateway JWT is sent only after a challenge and never follows a redirect', async t => {
  const calls = [];
  const server = createServer((request, response) => {
    request.resume();
    calls.push([request.url, request.headers.authorization]);
    if (request.url !== '/mcp/ai-images') return response.writeHead(500).end();
    if (!request.headers.authorization) return response.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
    return response.writeHead(307, { Location: '/mcp/ai-messages' }).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = new URL(`http://127.0.0.1:${server.address().port}/`);
  const endpoint = new URL('mcp/ai-images', base).href;
  const options = withEntraGatewayMcpAuth({ registryUrl }, base, {
    getAccount: () => ({}), sessionVersion: () => 0, headers: () => ({ Authorization: 'Bearer gateway-fixture' }),
  });
  const adapter = mcpAppAuth(options, record(endpoint, bearerForm));
  await assert.rejects(discoverMcpServer({ id: 'images', title: 'Images', endpoint,
    challengeOnly: adapter.challengeOnly, requestHeaders: adapter.headers }, new AbortController().signal));
  assert.deepEqual(calls, [['/mcp/ai-images', undefined], ['/mcp/ai-images', 'Bearer gateway-fixture']]);
});
