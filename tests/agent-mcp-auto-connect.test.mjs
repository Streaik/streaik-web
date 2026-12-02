import assert from 'node:assert/strict';
import test from 'node:test';
import { agentCatalogMcpAuth } from '../packages/chat/src/mcp.ts';
import { mcpDeclarations } from '../packages/chat/src/mcpConfiguration.ts';
import { withEntraGatewayMcpAuth } from '../samples/entra/src/gatewayMcpAuth.ts';
import { withEntraMcpAuth } from '../samples/entra/src/mcpAuth.ts';

const base = new URL('https://mcp.example.test/tools/');
const gateway = new URL('https://gateway.example.test/gateway/');
const endpoint = new URL('catalog-server', base).href;
const registryUrl = new URL('https://registry.example.test/v0.1/servers');
const app = { base, registryUrl };
const bearer = [{ name: 'Authorization', isRequired: true, isSecret: true, value: 'Bearer {access_token}',
  variables: { access_token: { isRequired: true, isSecret: true } } }];
const server = (headers, { url = endpoint, protectedRemote = false } = {}) => ({ name: 'example.test/catalog-server',
  title: 'Catalog server', icons: [], remotes: [{ endpoint: url, declarations: mcpDeclarations(headers), requiresEntra: protectedRemote || undefined }] });

test('agent MCP auto-connect requires an exact catalog match and can use public headers without profile secrets', () => {
  const options = { ...app, headersForRemote: () => assert.fail('Public remotes need no credential adapter') };
  const entry = server([{ name: 'x-client', value: 'streaik' }]);
  assert.equal(agentCatalogMcpAuth(options, entry, endpoint).auth, 'manual');
  for (const url of [endpoint + '/', endpoint + '-other', 'https://other.example.test/tools/catalog-server']) {
    assert.equal(agentCatalogMcpAuth(options, entry, url).state, 'unavailable');
  }
  assert.equal(agentCatalogMcpAuth(options, undefined, endpoint).state, 'unavailable');
});

test('silent Entra adapters are eligible only on trusted endpoints; no token is acquired during classification', () => {
  const auth = { getAccount: () => ({}), sessionVersion: () => 0,
    headers: () => assert.fail('Do not acquire a Gateway token during classification'),
    mcpHeaders: () => assert.fail('Do not acquire an MCP token during classification') };
  const options = withEntraGatewayMcpAuth(withEntraMcpAuth(app, auth, 'client'), gateway, auth);
  assert.equal(agentCatalogMcpAuth(options, server(bearer), endpoint).auth, 'app');
  const gatewayEndpoint = new URL('mcp/ai-images', gateway).href;
  assert.equal(agentCatalogMcpAuth(options, server(undefined, { url: gatewayEndpoint, protectedRemote: true }), gatewayEndpoint).auth, 'app');
  for (const url of [new URL('mcp/untrusted', gateway).href, 'https://other.example.test/tools/catalog-server']) {
    assert.equal(agentCatalogMcpAuth(options, server(bearer, { url, protectedRemote: true }), url).state, 'unavailable');
  }
  const signedOut = withEntraMcpAuth(app, { ...auth, getAccount: () => undefined }, 'client');
  assert.equal(agentCatalogMcpAuth(signedOut, server(bearer), endpoint).state, 'unavailable');
  assert.equal(agentCatalogMcpAuth(signedOut, server(undefined), endpoint).auth, 'manual');
});

test('manual header declarations and BYOK adapters never cause automatic credential use', () => {
  const manual = server([{ name: 'x-api-key', isRequired: true, isSecret: true, default: 'discarded' }]);
  const optedIn = { ...app, headersForRemote: () => assert.fail('A manual-only declaration must not invoke an app adapter') };
  assert.equal(agentCatalogMcpAuth(optedIn, manual, endpoint).state, 'credentials');
  const byok = { ...app, headersForRemote: () => ({ ready: true, headers: () => assert.fail('Do not use a BYOK secret') }) };
  assert.equal(agentCatalogMcpAuth(byok, server([{ name: 'x-api-key', isRequired: true, isSecret: true }]), endpoint).state, 'credentials');
});
