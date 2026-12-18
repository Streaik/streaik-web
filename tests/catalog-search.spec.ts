import { expect, test } from '@playwright/test';
import { faviconEndpoint, iconResponse } from './icon-fixtures';

test('Model Context navigation uses /model-context and /mcp is unavailable', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Model Context', exact: true }).click();
  await expect(page).toHaveURL(/\/model-context$/);
  const heading = page.getByRole('heading', { name: 'Model Context', level: 1, exact: true });
  await expect(heading).toBeVisible();
  await page.goto('/mcp');
  await expect(page.getByText('This page is not available.', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/mcp$/);
  await expect(heading).toHaveCount(0);
});

test('MCP search stays within the current tab and indexes loaded registry pages', async ({ page }) => {
  const cursors: (string | null)[] = [];
  await page.route('**/test-mcp-registry*', route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    cursors.push(cursor);
    const server = cursor ? { name: 'example/reports', title: 'Résumé Reports', description: 'Build monthly digests.',
      remotes: [{ type: 'streamable-http', url: 'https://reports.example.test/archive' }] }
      : { name: 'example/forecast', title: 'Weather Forecast', description: 'Look up local forecasts.' };
    return route.fulfill({ json: { servers: [{ server }], metadata: cursor ? {} : { nextCursor: 'page-2' } } });
  });
  await page.goto('http://localhost:15175/model-context');
  await expect(page.getByRole('heading', { name: 'Model Context', level: 1, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Model Context', exact: true }).hover();
  await expect(page.getByRole('tooltip', { name: 'Model Context', exact: true })).toBeVisible();
  const installedTab = page.getByRole('tab', { name: 'Installed', exact: true });
  const registryTab = page.getByRole('tab', { name: 'Registry', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search MCP servers', exact: true });
  await expect(search).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('searchbox')).toHaveCount(0);
  const searchBox = (await search.boundingBox())!;
  expect((await installedTab.boundingBox())!.y).toBeGreaterThan(searchBox.y + searchBox.height);
  await expect(installedTab).toHaveAttribute('aria-selected', 'true');
  await registryTab.click();
  await expect(page.getByRole('heading', { name: 'Weather Forecast' })).toBeVisible();
  await search.fill('archive resume');
  await expect(page.getByText('No matching MCP servers.')).toBeVisible();
  expect(cursors).toEqual([null]);
  await page.getByRole('button', { name: 'Load more servers' }).click();
  await expect(page.getByRole('heading', { name: 'Résumé Reports' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Weather Forecast' })).toHaveCount(0);
  expect(cursors).toEqual([null, 'page-2']);
  await page.getByRole('button', { name: 'Install Résumé Reports' }).click();

  await installedTab.click();
  await expect(search).toHaveValue('');
  const installedCard = page.getByRole('heading', { name: 'Résumé Reports' });
  await expect(installedCard).toBeVisible();
  await search.fill('reports archive');
  await expect(installedCard).toBeVisible();
  await search.fill('monthly');
  await expect(page.getByText('No matching MCP servers.')).toBeVisible();
  await search.clear();
  await expect(installedCard).toBeVisible();
  await registryTab.click();
  await expect(search).toHaveValue('archive resume');
  await search.clear();
  await expect(page.getByRole('tabpanel', { name: 'Registry', exact: true }).getByRole('heading')).toHaveText(['Weather Forecast', 'Résumé Reports']);
});

test('Entra discovers Gateway telemetry and other host-local MCPs alongside the standalone registry', async ({ page }) => {
  const site = 'http://localhost:15174';
  const bases = ['/gateway', '/entra-agents-fixture'];
  const localServers = [
    { server: { name: 'local/ai-telemetry', title: 'AI Telemetry',
      remotes: [{ type: 'streamable-http', url: `${site}${bases[0]}/ai-telemetry` }] } },
    { server: { name: 'local/sharepointruntime', title: 'Agent Framework SharePoint Runtime',
      remotes: [{ type: 'streamable-http', url: `${site}${bases[1]}/sharepointruntime` }] } },
  ];
  let agentsAvailable = true;
  await page.route(url => url.origin === site && url.pathname === '/src/auth.ts', route => route.fulfill({
    contentType: 'application/javascript', body: `export const readMcpScopes = () => undefined;
    export async function createEntraAuth() { return {
      getAccount: () => ({ homeAccountId: 'telemetry', environment: 'test', tenantId: 'test', name: 'Test User' }),
      sessionVersion: () => 0, hasAgentScope: false, headers: () => ({ Authorization: 'Bearer gateway-fixture' }),
    }; }`,
  }));
  await page.route(`${site}/gateway/v1/models`, route => route.fulfill({ json: { data: [] } }));
  await page.route(`${site}/entra-mcp-registry-fixture`, async route => {
    expect(await route.request().headerValue('authorization')).toBeNull();
    return route.fulfill({ json: { servers: [{ server: { name: 'local/standalone', title: 'Standalone Tools' } }, localServers[0]] } });
  });
  for (const [index, base] of bases.entries()) {
    await page.route(`${site}${base}/v0.1/servers`, async route => {
      expect(await route.request().headerValue('authorization')).toBeNull();
      return index === 1 && !agentsAvailable ? route.fulfill({ status: 503 }) : route.fulfill({ json: { servers: [localServers[index]] } });
    });
  }

  await page.goto(`${site}/model-context`);
  await page.getByRole('tab', { name: 'Registry', exact: true }).click();
  const registry = page.getByRole('tabpanel', { name: 'Registry', exact: true });
  const results = registry.getByRole('heading', { name: 'AI Telemetry', exact: true });
  const sharePoint = registry.getByRole('heading', { name: 'Agent Framework SharePoint Runtime', exact: true });
  await expect(results).toHaveCount(1);
  await expect(sharePoint).toBeVisible();
  await expect(registry.getByRole('heading', { name: 'Standalone Tools', exact: true })).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search MCP servers', exact: true });
  await search.fill('entra-agents-fixture');
  await expect(results).toHaveCount(0);
  await expect(sharePoint).toBeVisible();
  await search.clear();

  agentsAvailable = false;
  await page.getByRole('button', { name: 'Refresh registry', exact: true }).click();
  await expect(results).toHaveCount(1);
  await expect(sharePoint).toHaveCount(0);
  await expect(registry.getByRole('heading', { name: 'Standalone Tools', exact: true })).toBeVisible();
});

test('the Installed overview finds registry descriptions and logos on later pages without opening the Registry', async ({ page }) => {
  const endpoint = 'https://reports.example.test/archive';
  const description = 'Build monthly digests.';
  const icon = 'https://images.example.test/reports-dark.svg';
  const repositoryUrl = 'https://code.example.test/tools/reports';
  const cursors: (string | null)[] = [];
  const releaseSecondPage = Promise.withResolvers<void>();
  await page.route(icon, route => route.fulfill(iconResponse));
  await page.route('**/test-mcp-registry*', async route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    cursors.push(cursor);
    if (cursor === 'page-2') {
      await releaseSecondPage.promise;
      return route.fulfill({ json: { servers: [{ server: {
        name: 'example/reports', title: 'Published Reports', description, icons: [{ src: icon, theme: 'dark' }],
        repository: { url: repositoryUrl },
        remotes: ['https://reports.example.test/current', 'https://REPORTS.example.test:443/archive']
          .map(url => ({ type: 'streamable-http', url })),
      } }], metadata: { nextCursor: 'page-3' } } });
    }
    if (cursor === 'page-3') return route.fulfill({ json: { servers: [] } });
    return route.fulfill({ json: { servers: [{ server: { name: 'example/forecast', title: 'Weather Forecast' } }],
      metadata: { nextCursor: 'page-2' } } });
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('http://localhost:15175/model-context');

  async function addServer(title: string, url: string) {
    await page.getByRole('button', { name: 'Add by URL', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Add MCP server', exact: true });
    await editor.getByLabel('Name', { exact: true }).fill(title);
    await editor.getByLabel('URL', { exact: true }).fill(url);
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
  }

  const installed = page.getByRole('tabpanel', { name: 'Installed', exact: true });
  const installedCard = (title: string) => installed.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  const matched = installedCard('My Reports');
  await addServer('My Reports', endpoint);
  try {
    await expect.poll(() => cursors).toEqual([null, 'page-2']);
    await expect(matched.locator('.catalog-mark svg')).toBeVisible();
    await expect(matched.getByText(endpoint, { exact: true })).toHaveCount(0);
    await expect(matched.getByRole('button', { name: 'Copy server URL', exact: true })).toBeVisible();
  } finally {
    releaseSecondPage.resolve();
  }
  await expect(matched.getByText(description, { exact: true })).toBeVisible();
  await expect(matched.locator('.catalog-mark img')).toHaveAttribute('src', icon);
  await expect(matched.locator('.catalog-mark img')).toHaveJSProperty('naturalWidth', 32);
  await expect(matched.getByRole('link', { name: 'Repository', exact: true })).toHaveAttribute('href', repositoryUrl);
  await expect(matched.getByRole('button', { name: 'Configure My Reports' })).toBeVisible();
  await expect(matched.getByRole('button', { name: 'Remove My Reports' })).toBeVisible();
  expect(cursors).toEqual([null, 'page-2']);

  await addServer('Published Reports', `${endpoint}-other`);
  await expect.poll(() => cursors).toEqual([null, 'page-2', 'page-3']);
  const unmatched = installedCard('Published Reports');
  await expect(unmatched.locator('.catalog-mark svg')).toBeVisible();
  await expect(unmatched.locator('.catalog-mark img')).toHaveCount(0);
  await expect(unmatched.getByText(description, { exact: true })).toHaveCount(0);
  await expect(unmatched.getByRole('link')).toHaveCount(0);

  await page.getByRole('tab', { name: 'Registry', exact: true }).click();
  const registry = page.getByRole('tabpanel', { name: 'Registry', exact: true });
  await expect(registry.getByRole('heading')).toHaveText(['Weather Forecast']);
  await registry.getByRole('button', { name: 'Load more servers' }).click();
  await expect(registry.getByRole('heading')).toHaveText(['Weather Forecast', 'Published Reports']);
  expect(cursors).toEqual([null, 'page-2', 'page-3']);
});

test('composer Model Context search follows the active tab and enriches Installed cards independently', async ({ page }) => {
  const title = 'My Reports';
  const manualTitle = `Manual ${'LongName'.repeat(12)}`;
  const endpoint = 'https://reports.example.test/mcp';
  const manualEndpoint = `https://local.example.test/${'long-path'.repeat(12)}`;
  const description = 'Build monthly digests.';
  const icon = 'https://images.example.test/composer-reports.svg';
  const cursors: (string | null)[] = [];
  const releaseSecondPage = Promise.withResolvers<void>();
  let lookupEnabled = false;
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route(icon, route => route.fulfill(iconResponse));
  await page.route('**/test-mcp-registry*', async route => {
    if (!lookupEnabled) return route.fulfill({ status: 503, body: 'Registry unavailable' });
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    cursors.push(cursor);
    if (cursor === 'page-2') {
      await releaseSecondPage.promise;
      return route.fulfill({ json: { servers: [{ server: { name: 'example/reports', title: 'Published Reports', version: '2.0.0',
        description, icons: [{ src: icon }], remotes: [{ type: 'streamable-http', url: endpoint }] } }], metadata: { nextCursor: 'page-3' } } });
    }
    if (cursor === 'page-3') return route.fulfill({ status: 503, body: 'Registry unavailable' });
    return route.fulfill({ json: { servers: [{ server: { name: 'example/forecast', title: 'Weather Forecast' } }],
      metadata: { nextCursor: 'page-2' } } });
  });
  await page.goto('http://localhost:15175/');
  const dialog = page.getByRole('dialog', { name: 'Model Context', exact: true });
  async function openDialog() {
    await page.getByRole('button', { name: 'Add to message', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Model Context', exact: true }).press('ArrowRight');
    await page.getByRole('menuitem', { name: 'More…', exact: true }).click();
  }

  await openDialog();
  const installedTab = dialog.getByRole('tab', { name: 'Installed', exact: true });
  const registryTab = dialog.getByRole('tab', { name: 'Registry', exact: true });
  const installed = dialog.getByRole('tabpanel', { name: 'Installed', exact: true });
  const registry = dialog.getByRole('tabpanel', { name: 'Registry', exact: true });
  const tabsRow = dialog.locator('.mcp-dialog-tabs');
  const add = tabsRow.getByRole('button', { name: 'Add by URL', exact: true });
  const refresh = tabsRow.getByRole('button', { name: 'Refresh registry', exact: true });
  await installedTab.click();
  await expect(tabsRow.getByRole('tablist', { name: 'Model Context' })).toBeVisible();
  await expect(add.locator('svg')).toBeVisible();
  await expect(refresh).toHaveCount(0);
  await expect(installed.getByRole('heading', { name: 'Installed', exact: true })).toHaveCount(0);
  for (const [name, url] of [[title, endpoint], [manualTitle, manualEndpoint]]) {
    await add.click();
    const editor = page.getByRole('dialog', { name: 'Add MCP server', exact: true });
    await editor.getByLabel('Name', { exact: true }).fill(name);
    await editor.getByLabel('URL', { exact: true }).fill(url);
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor).toBeHidden();
  }
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  lookupEnabled = true;
  await openDialog();
  await expect(registryTab).toHaveAttribute('aria-selected', 'true');
  await installedTab.click();
  const search = dialog.getByRole('searchbox', { name: 'Search MCP servers', exact: true });
  await expect(search).toHaveCount(1);
  await expect(search).toHaveAttribute('placeholder', 'Search...');
  const searchAboveTabs = await search.evaluate(input => Boolean(input.compareDocumentPosition(
    input.closest('dialog')!.querySelector('[role=tablist]')!) & Node.DOCUMENT_POSITION_FOLLOWING));
  expect(searchAboveTabs).toBe(true);

  const card = (name: string) => installed.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const matched = card(title);
  const manual = card(manualTitle);
  try {
    await expect.poll(() => cursors).toEqual([null, 'page-2']);
    await expect(matched.locator('.catalog-mark svg')).toBeVisible();
    await search.fill('monthly digests');
    await expect(installed.getByText('No matching MCP servers.')).toBeVisible();
  } finally {
    releaseSecondPage.resolve();
  }
  await expect(matched.getByText(description, { exact: true })).toBeVisible();
  await expect(matched.locator('.catalog-mark img')).toHaveAttribute('src', icon);
  await expect(matched.getByText(endpoint, { exact: true })).toHaveCount(0);
  await expect(matched.locator('.mcp-card-footer').getByRole('button', { name: 'Copy server URL', exact: true })).toBeVisible();
  await expect(matched.getByRole('img', { name: 'Version 2.0.0' })).toHaveCount(0);
  await expect.poll(() => cursors).toEqual([null, 'page-2', 'page-3']);

  await registryTab.click();
  await expect(add).toHaveCount(0);
  await expect(refresh).toBeVisible();
  await expect(registry.getByRole('heading', { name: 'Registry', exact: true })).toHaveCount(0);
  await expect(search).toHaveValue('monthly digests');
  await expect(registry.getByText('No matching MCP servers.')).toBeVisible();
  await registry.getByRole('button', { name: 'Load more servers', exact: true }).click();
  await expect(registry.getByRole('heading', { name: 'Published Reports' })).toBeVisible();
  await search.fill('weather');
  await expect(registry.getByRole('heading', { name: 'Weather Forecast' })).toBeVisible();
  await installedTab.click();
  await expect(search).toHaveValue('weather');
  await expect(installed.getByText('No matching MCP servers.')).toBeVisible();
  await search.fill('local.example.test');
  await expect(manual).toBeVisible();
  await expect(matched).toHaveCount(0);
  await search.clear();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(manual.locator('.catalog-mark svg')).toBeVisible();
  await expect(manual.getByText(manualEndpoint, { exact: true })).toHaveCount(0);
  await expect(manual.getByRole('button', { name: 'Copy server URL', exact: true })).toBeVisible();
  await expect(manual.getByRole('switch', { name: manualTitle, exact: true })).toBeEnabled();
  await expect(manual.getByRole('button', { name: `Configure ${manualTitle}`, exact: true })).toBeVisible();
  await expect(installed.locator('.catalog-grid')).toHaveCSS('grid-template-columns', /^[\d.]+px$/);
  const hasHorizontalOverflow = await dialog.evaluate(element => element.scrollWidth > element.clientWidth);
  expect(hasHorizontalOverflow).toBe(false);
  await manual.getByRole('button', { name: `Remove ${manualTitle}`, exact: true }).click();
  await matched.getByRole('button', { name: `Remove ${title}`, exact: true }).click();
  await expect(installed.getByText('No MCP servers installed yet.')).toBeVisible();
});

test('composer Model Context enables installed servers from Registry and the submenu', async ({ page }) => {
  const site = 'http://localhost:15175';
  const endpoint = `${site}/quick-context`;
  const alternate = `${endpoint}-alternate`;
  const title = 'Quick Context';
  const icon = 'https://images.example.test/quick-context.svg';
  let discoveries = 0;
  await page.route(icon, route => route.fulfill(iconResponse));
  await page.route('**/test-mcp-registry*', route => route.fulfill({ json: { servers: [{ server: {
    name: 'example/quick-context', title, icons: [{ src: icon }],
    remotes: [endpoint, alternate].map(url => ({ type: 'streamable-http', url })),
  } }] } }));
  await page.route(endpoint, async route => {
    const { id, method } = route.request().postDataJSON();
    expect(method).toBe('server/discover');
    discoveries++;
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: { supportedVersions: ['2026-07-28'], capabilities: {},
      serverInfo: { name: 'quick-context', version: '1' } } } });
  });
  await page.goto(site);

  const plus = page.getByRole('button', { name: 'Add to message', exact: true });
  const trigger = page.getByRole('menuitem', { name: 'Model Context', exact: true });
  const more = page.getByRole('menuitem', { name: 'More…', exact: true });
  const quick = page.getByRole('menuitem', { name: title, exact: true });
  const dialog = page.getByRole('dialog', { name: 'Model Context', exact: true });
  const registry = dialog.getByRole('tabpanel', { name: 'Registry', exact: true });
  const card = registry.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  const toggle = card.locator('.mcp-card-header').getByRole('switch', { name: title, exact: true });
  const close = () => dialog.getByRole('button', { name: 'Close', exact: true }).click();
  const openMenu = async () => { await plus.click(); await trigger.press('ArrowRight'); };

  await openMenu();
  await expect(more).toBeFocused();
  await more.press('Enter');
  await expect(registry).toBeVisible();
  await expect(toggle).toHaveCount(0);
  await card.getByRole('button', { name: `Install ${title}`, exact: true }).click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  expect(discoveries).toBe(0);
  const remote = card.getByRole('combobox', { name: 'Server URL', exact: true });
  await remote.selectOption(alternate);
  await expect(toggle).toHaveCount(0);
  await remote.selectOption(endpoint);
  await toggle.click();
  await expect.poll(() => discoveries).toBe(1);
  await close();

  await openMenu();
  await expect(trigger).toHaveText(/^Model Context\s*›$/);
  await expect(quick).toHaveCount(0);
  await more.click();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await close();
  await openMenu();
  await expect(quick.locator('img')).toHaveAttribute('src', icon);
  await expect(more).toBeVisible();
  await quick.click();
  await expect.poll(() => discoveries).toBe(2);
  await openMenu();
  await expect(quick).toHaveCount(0);
  await expect(more).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await openMenu();
  await expect(quick).toBeVisible();
});

test('MCP card footers link only to valid published websites and repositories', async ({ page }) => {
  const websiteUrl = 'https://reports.example.test/about?tab=overview#start';
  const repository = { source: 'git', url: 'https://code.example.test/tools/reports' };
  const items = [
    { name: 'example/both', title: 'Published Reports', websiteUrl, repository,
      remotes: [{ type: 'streamable-http', url: 'https://reports.example.test/mcp' }] },
    { name: 'example/website', title: 'Website Only', websiteUrl, repository: { url: 'https://user@code.example.test/tools/reports' } },
    { name: 'example/repository', title: 'Repository Only', websiteUrl: 'mailto:owner@example.test', repository },
    { name: 'example/none', title: 'No Links' },
    { name: 'example/malformed', title: 'Malformed Metadata', websiteUrl: '/relative', repository: repository.url },
  ];
  await page.route(faviconEndpoint, route => route.fulfill(iconResponse));
  await page.route('**/test-mcp-registry*', route => route.fulfill({ json: { servers: items.map(server => ({ server })) } }));
  await page.goto('http://localhost:15175/model-context');
  await page.getByRole('tab', { name: 'Registry', exact: true }).click();
  const footer = (title: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).locator('.mcp-card-footer');
  for (const [label, href] of [['Website', websiteUrl], ['Repository', repository.url]]) {
    const link = footer('Published Reports').getByRole('link', { name: label, exact: true });
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  await expect(footer('Published Reports').getByRole('button', { name: 'Copy server URL', exact: true })).toBeVisible();
  await expect(footer('Published Reports').getByRole('button', { name: 'Install Published Reports', exact: true })).toBeVisible();
  await expect(footer('Website Only').getByRole('link')).toHaveAccessibleName('Website');
  await expect(footer('Repository Only').getByRole('link')).toHaveAccessibleName('Repository');
  await expect(footer('No Links')).toBeVisible();
  await expect(footer('No Links').getByRole('link')).toHaveCount(0);
  await expect(footer('Malformed Metadata').getByRole('link')).toHaveCount(0);
});

test('MCP registry icons prefer themed external images, then website favicons, then the tool glyph', async ({ page }) => {
  const iconHost = 'https://images.example.test';
  const items = [
    { name: 'example/themed', title: 'Themed server', websiteUrl: 'https://themed.example.test', icons: [
      { src: `${iconHost}/neutral.svg` }, { src: `${iconHost}/light.svg`, theme: 'light' }, { src: `${iconHost}/dark.svg`, theme: 'dark' },
    ] },
    { name: 'example/broken', title: 'Broken icon server', websiteUrl: 'https://broken.example.test/about?private=example#about',
      icons: [{ src: `${iconHost}/broken.svg` }] },
    { name: 'example/website', title: 'Website only server', websiteUrl: 'https://website.example.test' },
    { name: 'example/none', title: 'Generic server' },
  ];
  await page.route('**/test-mcp-registry*', route => route.fulfill({ json: { servers: items.map(server => ({ server })) } }));
  await page.route(`${iconHost}/**`, async route => {
    expect(await route.request().headerValue('referer')).toBeNull();
    return route.request().url().endsWith('/broken.svg') ? route.abort() : route.fulfill(iconResponse);
  });
  const lookups: (string | null)[] = [];
  await page.route(faviconEndpoint, route => {
    lookups.push(new URL(route.request().url()).searchParams.get('url'));
    return route.fulfill(iconResponse);
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('http://localhost:15175/model-context');
  await page.getByRole('tab', { name: 'Registry', exact: true }).click();
  const mark = (title: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).locator('.catalog-mark');
  const themed = mark('Themed server').locator('img');
  await expect(themed).toHaveAttribute('src', `${iconHost}/light.svg`);
  await expect(themed).toHaveJSProperty('naturalWidth', 32);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(themed).toHaveAttribute('src', `${iconHost}/dark.svg`);
  await expect(themed).toHaveJSProperty('naturalWidth', 32);
  for (const title of ['Broken icon server', 'Website only server']) {
    const icon = mark(title).locator('img');
    await expect(icon).toHaveAttribute('src', faviconEndpoint);
    await expect(icon).toHaveJSProperty('naturalWidth', 32);
  }
  expect(lookups.sort()).toEqual(['https://broken.example.test/about', 'https://website.example.test/']);
  const generic = mark('Generic server');
  await expect(generic.locator('svg')).toBeVisible();
  await expect(generic.locator('img')).toHaveCount(0);
});
