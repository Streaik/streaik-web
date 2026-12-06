import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('an opt-in MCP OAuth install signs in through the popup and disconnects without persisting tokens', async ({ page, context }) => {
  const site = 'http://localhost:15175';
  const issuer = 'https://oauth-fixture.example.test';
  const endpoint = `${issuer}/mcp`;
  const callback = `${site}/mcp-oauth-callback.html`;
  let authorize: URL | undefined;
  let calls = 0;
  let redemptions = 0;
  await page.route('**/test-mcp-registry*', route => route.fulfill({ json: { servers: [] } }));
  await context.route(`${issuer}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { 'Access-Control-Allow-Origin': site, 'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Expose-Headers': 'WWW-Authenticate' };
    calls++;
    expect(request.headers()['authorization']).toBeUndefined();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    switch (url.pathname) {
      case '/mcp': return route.fulfill({ status: 401, headers: { ...headers,
        'WWW-Authenticate': `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp", scope="read"`,
      } });
      case '/.well-known/oauth-protected-resource/mcp': return route.fulfill({ headers, json: { resource: endpoint, authorization_servers: [issuer] } });
      case '/.well-known/oauth-authorization-server': return route.fulfill({ headers, json: { issuer,
        authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, registration_endpoint: `${issuer}/register`,
        code_challenge_methods_supported: ['S256'], response_types_supported: ['code'], token_endpoint_auth_methods_supported: ['none'],
        authorization_response_iss_parameter_supported: true,
      } });
      case '/register': {
        const registration = request.postDataJSON();
        expect(registration.redirect_uris).toEqual([callback]);
        return route.fulfill({ status: 201, headers, json: { ...registration, client_id: 'public-fixture' } });
      }
      case '/authorize': {
        authorize = url;
        expect(url.searchParams.get('resource')).toBe(endpoint);
        const result = new URL(callback);
        result.search = new URLSearchParams({ code: 'fixture-code', state: url.searchParams.get('state')!, iss: issuer }).toString();
        return route.fulfill({ status: 302, headers: { Location: result.href } });
      }
      case '/token': {
        const form = new URLSearchParams(request.postData()!);
        expect(form.get('code')).toBe('fixture-code');
        expect(form.get('resource')).toBe(endpoint);
        expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(authorize?.searchParams.get('code_challenge'));
        redemptions++;
        return route.fulfill({ headers, json: { access_token: 'fixture-browser-token', token_type: 'Bearer', expires_in: 300 } });
      }
      default: return route.fulfill({ status: 404, headers });
    }
  });
  await page.goto(`${site}/model-context`);
  await page.getByRole('button', { name: 'Add by URL', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server', exact: true });
  await editor.getByLabel('Name', { exact: true }).fill('OAuth fixture');
  await editor.getByLabel('URL', { exact: true }).fill(endpoint);
  await editor.getByRole('combobox', { name: 'Authentication', exact: true }).selectOption('oauth');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  expect(calls).toBe(0);
  await page.getByRole('button', { name: 'Sign in with OAuth', exact: true }).click();
  const disconnect = page.getByRole('button', { name: 'Disconnect OAuth', exact: true });
  await expect(disconnect).toBeVisible({ timeout: 15_000 });
  expect(redemptions).toBe(1);
  const stored = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
  expect(stored).not.toContain('fixture-browser-token');
  await disconnect.click();
  await expect(page.getByRole('button', { name: 'Sign in with OAuth', exact: true })).toBeVisible();
});
