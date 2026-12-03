import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { readFile } from 'node:fs/promises';
import { exportPluginZip, importPluginZip, loadPlugin, pluginMcpSchema, pluginSchema } from '../packages/chat/src/agentPlugins';

async function openPluginSettings(page: Page) {
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tab', { name: 'Plugins', exact: true }).click();
  return dialog;
}

test('creates, edits, exports and imports a self-contained plugin ZIP', async ({ page, browser }) => {
  const skill = new ZipWriter(new BlobWriter('application/zip'));
  await skill.add('digest/SKILL.md', new TextReader('---\nname: digest\ndescription: Summarize notes\n---\nRead references/guide.md.'), { useWebWorkers: false });
  await skill.add('digest/references/guide.md', new TextReader('Use three bullets.'), { useWebWorkers: false });
  await page.goto('/skills');
  await page.getByLabel('Skill ZIP').setInputFiles({ name: 'digest.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await skill.close()).arrayBuffer()) });
  await expect(page.getByRole('article', { name: 'digest' })).toBeVisible();

  await page.goto('/plugins');
  await page.getByRole('button', { name: 'Add plugin', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Create plugin' });
  await create.getByLabel('Name', { exact: true }).fill('team-digest');
  await create.getByLabel('Description', { exact: true }).fill('An internal reporting bundle');
  await create.getByLabel('Local skill').selectOption({ label: 'digest' });
  await create.getByRole('button', { name: 'Add skill', exact: true }).click();
  await create.getByLabel('Server name').fill('reports');
  await create.getByLabel('Endpoint URL').fill('https://reports.example.test/mcp');
  await create.getByRole('button', { name: 'Create', exact: true }).click();
  const card = page.getByRole('article', { name: 'team-digest' });
  await expect(card).toContainText('Skills: 1');
  await expect(card).toContainText('MCP servers: 1');
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit plugin' });
  await edit.getByLabel('Version', { exact: true }).fill('1.2.0');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card).toContainText('1.2.0');
  const download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  const bytes = await readFile((await (await download).path())!);
  const portable = await importPluginZip(new Blob([new Uint8Array(bytes)]));
  expect(portable.manifest.version).toBe('1.2.0');
  expect(await portable.skills[0].files[0].data.text()).toBe('Use three bullets.');
  expect(portable.servers[0][1]).toEqual({ type: 'streamable-http', url: 'https://reports.example.test/mcp' });

  const fresh = await browser.newContext();
  try {
    const other = await fresh.newPage();
    await other.route('https://reports.example.test/mcp', route => route.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' } }));
    await other.goto(page.url());
    const transfer = await other.evaluateHandle(base64 => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], 'team-digest.zip', { type: 'application/zip' }));
      return data;
    }, bytes.toString('base64'));
    await other.getByRole('region', { name: 'Plugins' }).dispatchEvent('drop', { dataTransfer: transfer });
    await expect(other.getByRole('article', { name: 'team-digest' })).toContainText('Skills: 1');
    await other.getByRole('searchbox', { name: 'Search plugins' }).fill('missing');
    await expect(other.getByText('No matching plugins.')).toBeVisible();
    await other.goto(new URL('/', page.url()).href);
    let settings = await openPluginSettings(other);
    const enabled = settings.getByRole('switch', { name: 'team-digest', exact: true });
    await expect(enabled).not.toBeChecked();
    await enabled.check();
    await settings.getByRole('button', { name: 'Close chat settings' }).click();
    const viewContext = other.getByRole('button', { name: 'View context', exact: true });
    const context = other.getByRole('dialog', { name: 'Context', exact: true });
    const skills = context.getByRole('tab', { name: 'Skills', exact: true });
    await viewContext.click();
    await skills.click();
    await expect(context.getByRole('tabpanel', { name: 'Skills' }).getByRole('heading', { name: 'digest' })).toBeVisible();
    await context.getByRole('button', { name: 'Close', exact: true }).click();
    settings = await openPluginSettings(other);
    await settings.getByRole('switch', { name: 'team-digest', exact: true }).uncheck();
    await settings.getByRole('button', { name: 'Close chat settings' }).click();
    await viewContext.click();
    await expect(skills).toHaveCount(0);
  } finally { await fresh.close(); }
});

async function legacyMcp(route: Route, auth?: string) {
  if (auth && route.request().headers().authorization !== auth) {
    return route.fulfill({ status: 401, headers: { 'WWW-Authenticate': 'Bearer' }, body: '' });
  }
  if (route.request().method() === 'GET') return route.fulfill({ status: 405 });
  if (route.request().method() === 'DELETE') return route.fulfill({ status: 204 });
  const request = route.request().postDataJSON();
  const reply = { jsonrpc: '2.0', id: request.id };
  if (request.method === 'server/discover') return route.fulfill({ json: { ...reply, error: { code: -32601, message: 'Method not found' } } });
  if (request.method === 'initialize') return route.fulfill({ headers: { 'Mcp-Session-Id': 'plugin-test-session' }, json: {
    ...reply, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'reports', version: '1' } },
  } });
  if (request.method === 'notifications/initialized') return route.fulfill({ status: 202 });
  if (request.method === 'tools/list') return route.fulfill({ json: { ...reply, result: { tools: [{ name: 'get_report', inputSchema: { type: 'object' } }] } } });
  return route.fulfill({ json: { ...reply, error: { code: -32601, message: 'Method not found' } } });
}

test('MCP discovers on enable, offers auth only for a challenged server, and stays out of exports', async ({ page, baseURL }) => {
  const seen: { name: string; method: string; credential?: string; tenant?: string }[] = [];
  for (const name of ['anonymous', 'private', 'offline']) await page.route(`**/plugin-mcp-fixture/${name}`, async route => {
    const request = route.request();
    seen.push({ name, method: request.method() === 'POST' ? request.postDataJSON().method : request.method(),
      credential: request.headers().authorization, tenant: request.headers()['x-tenant'] });
    if (name === 'offline') return route.fulfill({ status: 503 });
    return legacyMcp(route, name === 'private' ? 'Bearer supplied-in-chat' : undefined);
  });
  const json = (path: string, value: unknown) => ({ path, data: new Blob([JSON.stringify(value)]) });
  const plugin = await loadPlugin([json('plugin.json', { $schema: pluginSchema, name: 'reports-bundle' }), json('mcp.json', {
    $schema: pluginMcpSchema, mcpServers: Object.fromEntries(['anonymous', 'private', 'offline'].map(name => [name,
      { type: 'streamable-http', url: `${baseURL}/plugin-mcp-fixture/${name}`, headers: { 'X-Tenant': '${PLUGIN_ROOT}' } }])),
  })]);
  const zip = Buffer.from(await (await exportPluginZip(plugin)).arrayBuffer());
  await page.goto('/plugins');
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: 'reports.zip', mimeType: 'application/zip', buffer: zip });
  await expect(page.getByRole('article', { name: 'reports-bundle' })).toBeVisible();
  await page.goto('/');
  const settings = await openPluginSettings(page);
  const toggle = settings.getByRole('switch', { name: 'reports-bundle', exact: true });
  await expect(toggle).not.toBeChecked();
  expect(seen).toHaveLength(0);
  await toggle.check();
  await expect.poll(() => seen.some(entry => entry.name === 'anonymous' && entry.method === 'tools/list')).toBe(true);
  await expect(settings.getByText('private requires credentials.')).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Add credentials', exact: true })).toHaveCount(1);
  await expect(settings.getByText('MCP connection diagnostics', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Add credentials', exact: true }).click();
  await settings.getByLabel('Header value').fill('Bearer supplied-in-chat');
  await settings.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect.poll(() => seen.some(entry => entry.name === 'private' && entry.method === 'tools/list')).toBe(true);
  expect(seen.filter(entry => entry.credential).every(entry => entry.name === 'private')).toBe(true);
  expect(seen.filter(entry => entry.name === 'anonymous').every(entry => entry.tenant === '${PLUGIN_ROOT}')).toBe(true);
  await expect(settings.getByRole('button', { name: 'Add credentials', exact: true })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Close chat settings' }).click();
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  await expect(context.getByRole('tab', { name: 'Tools (2)', exact: true })).toBeVisible();
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await openPluginSettings(page);
  await toggle.uncheck();
  await settings.getByRole('button', { name: 'Close chat settings' }).click();
  await page.goto('/plugins');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download ZIP' }).click();
  const bytes = await readFile((await (await download).path())!);
  const imported = await importPluginZip(new Blob([new Uint8Array(bytes)]));
  expect(await imported.files.find(file => file.path === 'mcp.json')!.data.text()).not.toContain('supplied-in-chat');
});
