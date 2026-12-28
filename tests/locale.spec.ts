import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { selectDropdown } from './settings-dropdown';

test.use({ locale: 'nl-NL' });

async function expectProtocolLinks(page: Page, title: string, protocol: string, urls: [website: string, specification: string]) {
  const heading = page.getByRole('heading', { name: title, level: 1, exact: true });
  await expect(heading).toBeVisible();
  const header = page.getByRole('main').locator('header').filter({ has: heading });
  const website = header.getByRole('link', { name: `Officiële website van ${protocol}`, exact: true });
  const specification = header.getByRole('link', { name: `Specificatie van ${protocol}`, exact: true });
  await expect(header.getByRole('link')).toHaveCount(2);
  for (const [link, href] of [[website, urls[0]], [specification, urls[1]]] as const) {
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveText('');
    await expect(link.locator('svg')).toBeVisible();
  }
  await website.press('Tab');
  await expect(specification).toBeFocused();
}

test('localizes the link dialog and the unselected agent picker', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.goto('/');
  await page.getByRole('button', { name: /^(Bijlagen toevoegen|Aan bericht toevoegen)$/ }).click();
  await page.getByRole('menuitem', { name: 'Link', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Link', exact: true });
  await expect(dialog.getByRole('button', { name: 'Toevoegen', exact: true })).toBeVisible();
  const type = dialog.getByLabel('Type link', { exact: true });
  await type.selectOption({ label: 'text/html' });
  await expect(type).toHaveValue('text/html');
  await dialog.getByRole('button', { name: 'Annuleren', exact: true }).click();

  await page.getByRole('button', { name: 'Agent chat', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Agent', exact: true })).toHaveText('Selecteer een agent');
});

test('uses the localized Agent title and Save label in the agent editor', async ({ page }) => {
  await page.goto('/agents');
  await expect(page.getByRole('searchbox', { name: 'Agents zoeken', exact: true })).toHaveAttribute('placeholder', 'Zoeken...');
  await page.getByRole('article', { name: 'ChatAgent', exact: true })
    .getByRole('button', { name: 'Bewerken', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await expect(editor.getByRole('heading', { name: 'Agent', exact: true })).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Opslaan', exact: true })).toBeVisible();
  await expect(editor.getByRole('tab', { name: 'Configuratie', exact: true })).toBeVisible();
});

test('localizes the Configuration tab and its Method choices in chat settings', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Chatinstellingen', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Instellingen', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Lokaal', exact: true }).click();
  await expect(settings.getByRole('switch', { name: 'Bestanden', exact: true })).toHaveCount(1);
  await expect(settings.getByRole('switch', { name: 'Geheugen', exact: true })).toBeVisible();
  await expect(settings.getByRole('switch', { name: 'Bestanden', exact: true })).not.toBeChecked();
  await settings.getByRole('switch', { name: 'Chatgeschiedenis', exact: true }).check();
  await settings.getByRole('tab', { name: 'Configuratie', exact: true }).click();
  const config = settings.getByRole('tabpanel', { name: 'Configuratie', exact: true });
  await expect(config.getByRole('columnheader', { name: 'Methode', exact: true })).toBeVisible();
  await expect(config.getByRole('switch', { name: 'Namespace', exact: true })).toBeVisible();
  await config.getByRole('button', { name: 'Methode voor Alle tools', exact: true }).click();
  await expect(config.getByRole('option')).toHaveText(['Direct', 'Code']);
  await expect(config.getByRole('searchbox')).toHaveCount(0);
});

test('localizes the Memory file tab and its empty state', async ({ page }) => {
  await page.goto('/files');
  await page.getByRole('tab', { name: 'Geheugen', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Geheugen', exact: true }).getByRole('status')).toHaveText('Nog geen geheugenbestanden.');
});

test('uses the Spanish provider category and Memory labels', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('streaik.language', 'es');
    localStorage.setItem('streaik.theme', 'html');
  });
  await page.goto('/providers');
  await page.getByRole('searchbox', { name: 'Buscar proveedores', exact: true }).fill('Brave');
  await page.getByRole('tab', { name: /^Búsqueda \(/ }).click();
  const brave = page.getByRole('tabpanel', { name: /^Búsqueda \(/ }).getByRole('article')
    .filter({ has: page.getByRole('heading', { name: 'Brave', exact: true }) });
  await expect(brave.locator('.catalog-type-badge')).toHaveText('Búsqueda');
  await page.goto('/files');
  await expect(page.getByRole('tab', { name: 'Memoria', exact: true })).toBeVisible();
});

test('localizes the Agent Model Context Method and wraps the access controls only when needed', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto('/agents');
  await page.getByRole('article', { name: 'ChatAgent', exact: true }).getByRole('button', { name: 'Bewerken', exact: true }).click();
  const agent = page.getByRole('dialog', { name: 'Agent', exact: true });
  await agent.getByRole('tab', { name: 'Model Context', exact: true }).click();
  const panel = agent.getByRole('tabpanel', { name: 'Model Context', exact: true });
  await panel.getByRole('button', { name: 'Toevoegen via URL', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'MCP-server toevoegen', exact: true });
  await add.getByLabel('Naam', { exact: true }).fill('Inventory');
  await add.getByLabel('URL', { exact: true }).fill(new URL('/mcp-inventory', page.url()).href);
  await add.getByRole('button', { name: 'MCP-server toevoegen', exact: true }).click();
  const card = panel.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Inventory', exact: true }) });
  await selectDropdown(page, card.getByRole('combobox', { name: 'Uitvoering', exact: true }), 'Gehost');
  const trigger = card.getByRole('button', { name: 'Methode', exact: true });
  await trigger.click();
  const method = card.getByRole('dialog', { name: 'Methode', exact: true });
  await expect(method.getByRole('option')).toHaveText(['Direct', 'Code']);
  await expect(method.getByRole('searchbox')).toHaveCount(0);
  await method.getByRole('option', { name: 'Direct', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveText('Code');

  const allowed = card.getByRole('button', { name: 'Toegestane tools', exact: true });
  const readOnly = card.getByRole('switch', { name: 'Alleen-lezen', exact: true });
  const approval = card.getByRole('combobox', { name: 'Goedkeuring vereisen', exact: true });
  const [allowedBox, readOnlyBox, approvalBox] = await Promise.all([allowed.boundingBox(), readOnly.boundingBox(), approval.boundingBox()]);
  expect(readOnlyBox!.x).toBeGreaterThan(allowedBox!.x + allowedBox!.width);
  expect(approvalBox!.x).toBeGreaterThan(readOnlyBox!.x + readOnlyBox!.width);
  expect(readOnlyBox!.y).toBeLessThan(allowedBox!.y + allowedBox!.height);
  expect(approvalBox!.y).toBeLessThan(allowedBox!.y + allowedBox!.height);

  await page.setViewportSize({ width: 390, height: 900 });
  const [narrowAllowed, narrowApproval] = await Promise.all([allowed.boundingBox(), approval.boundingBox()]);
  expect(narrowApproval!.y).toBeGreaterThan(narrowAllowed!.y + narrowAllowed!.height);
  expect(narrowApproval!.x + narrowApproval!.width).toBeLessThan(390);
});

test('localizes the Skills overview search placeholder', async ({ page }) => {
  await page.goto('/skills');
  await expect(page.getByRole('searchbox', { name: 'Skills zoeken', exact: true })).toHaveAttribute('placeholder', 'Zoeken...');
});

for (const [path, title, label] of [
  ['/models', 'Modellen', 'Modellen zoeken'],
  ['/providers', 'Providers', 'Providers zoeken'],
] as const) {
  test(`${title} overview has a left-aligned title and a localized search placeholder`, async ({ page }) => {
    await page.goto(path);
    const main = page.getByRole('main');
    const heading = page.getByRole('heading', { name: title, level: 1, exact: true });
    const header = main.locator('header').filter({ has: heading });
    const search = main.getByRole('searchbox', { name: label, exact: true });
    await expect(heading).toBeVisible();
    await expect(header).toHaveText(title);
    await expect(search).toHaveAttribute('placeholder', 'Zoeken...');
    expect((await heading.boundingBox())!.x).toBeCloseTo((await search.boundingBox())!.x, 0);
  });
}

test('localizes the provider tab count and the provider link tooltip', async ({ page }) => {
  await page.goto('/providers');
  const tabs = page.getByRole('tablist', { name: 'Beschikbaarheid van providers' });
  await expect(tabs.getByRole('tab', { name: 'Ingeschakeld (0)', exact: true })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Providers zoeken' }).fill('OpenAI');
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'OpenAI', exact: true }) });
  await card.getByRole('link', { name: 'Documentatie', exact: true }).hover();
  await expect(page.getByText('Documentatie', { exact: true })).toBeVisible();
});

test('localizes the API key editor labels for adding and replacing keys', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Accountmenu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Instellingen', exact: true }).click();
  await page.getByRole('tab', { name: 'API-sleutels', exact: true }).click();
  const panel = page.getByRole('tabpanel', { name: 'API-sleutels', exact: true });
  await panel.getByRole('button', { name: 'API-sleutel toevoegen', exact: true }).click();
  await panel.getByRole('button', { name: 'Provider', exact: true }).click();
  await panel.getByRole('combobox', { name: 'Providers zoeken', exact: true }).fill('OpenAI');
  await panel.getByRole('option', { name: 'OpenAI', exact: true }).click();
  const input = panel.getByLabel('API-sleutel', { exact: true });
  const save = panel.getByRole('button', { name: 'Opslaan', exact: true });
  await input.fill('fixture-openai-key');
  await save.click();

  await panel.getByRole('button', { name: 'Sleutel van OpenAI vervangen', exact: true }).click();
  await expect(panel.getByLabel('OpenAI API-sleutel', { exact: true })).toBeFocused();
  await expect(save).toBeVisible();
});

test('localizes provider card titles and compact labels in Dutch', { tag: '@provider-forms' }, async ({ page }) => {
  const models = [
    { id: 'openai/gpt-5.4-mini', name: 'GPT Fixture', type: 'language' },
    { id: 'anthropic/claude-example', name: 'Claude Fixture', type: 'language' },
    { id: 'google/gemini-3.8-flash', name: 'Gemini Fixture', type: 'language' },
  ];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: models } }));
  await page.addInitScript(() => {
    localStorage.setItem('streaik.color-mode', 'dark');
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik-chat-preferences:${scope}`, JSON.stringify({
      providerSettings: { anthropic: { container: 'container_fixture',
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: { type: 'object' } } } } },
    }));
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Accountmenu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Instellingen', exact: true }).click();
  await page.getByRole('tab', { name: 'API-sleutels', exact: true }).click();
  const keys = page.getByRole('tabpanel', { name: 'API-sleutels', exact: true });
  for (const provider of ['OpenAI', 'Anthropic', 'Google']) {
    await keys.getByRole('button', { name: 'API-sleutel toevoegen', exact: true }).click();
    await keys.getByRole('button', { name: 'Provider', exact: true }).click();
    await keys.getByRole('combobox', { name: 'Providers zoeken', exact: true }).fill(provider);
    await keys.getByRole('option', { name: provider, exact: true }).click();
    const input = keys.getByLabel('API-sleutel', { exact: true });
    await input.fill(`test-${provider.toLowerCase()}-key`);
    await keys.getByRole('button', { name: 'Opslaan', exact: true }).click();
    await expect(input).toHaveCount(0);
  }
  const settings = page.getByRole('dialog', { name: 'Instellingen', exact: true });
  const close = () => settings.getByRole('button', { name: 'Sluiten', exact: true }).click();
  await close();

  async function open(provider: string, model: string) {
    await page.getByRole('button', { name: 'Model', exact: true }).click();
    const option = page.getByRole('option', { name: model, exact: true });
    if (await option.getAttribute('aria-selected') !== 'true') await option.click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Chatinstellingen', exact: true }).click();
    await settings.getByRole('tab', { name: provider, exact: true }).click();
    return settings.getByRole('tabpanel', { name: provider, exact: true });
  }

  const openai = await open('OpenAI', 'GPT Fixture');
  await openai.getByRole('switch', { name: 'Redenering', exact: true }).check();
  for (const label of ['Inspanning', 'Samenvatting', 'Context', 'Modus']) await expect(openai.getByLabel(label, { exact: true })).toBeVisible();
  for (const title of ['Web doorzoeken', 'Afbeeldingen maken', 'Tools via code', 'Code uitvoeren', 'Teksteditor', 'Klok', 'Contextbeheer']) {
    await expect(openai.getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
  const images = openai.getByRole('region', { name: 'Afbeeldingen maken', exact: true });
  await images.getByRole('switch', { name: 'Afbeeldingen maken', exact: true }).check();
  for (const label of ['Model', 'Actie', 'Kwaliteit', 'Moderatie', 'Achtergrond', 'Grootte', 'Formaat', 'Tussenbeelden', 'Compressie', 'Complexiteit']) {
    await expect(images.getByLabel(label, { exact: true })).toBeVisible();
  }
  await settings.getByRole('button', { name: 'Annuleren', exact: true }).click();

  const anthropic = await open('Anthropic', 'Claude Fixture');
  await expect(anthropic.getByRole('heading', { name: 'Context comprimeren', exact: true })).toBeVisible();
  await anthropic.getByRole('switch', { name: 'Nadenken', exact: true }).check();
  await expect(anthropic.getByLabel('Weergave', { exact: true })).toBeVisible();
  const output = anthropic.getByRole('region', { name: 'Uitvoer', exact: true });
  await expect(output.getByLabel('Uitvoerformaat', { exact: true })).toHaveCount(0);
  await output.getByLabel('Taakbudget', { exact: true }).fill('5000');
  const container = anthropic.getByRole('region', { name: 'Container', exact: true });
  await expect(container.getByRole('switch', { name: 'Container', exact: true })).toBeChecked();
  await expect(container.getByLabel('Container ID', { exact: true })).toHaveCount(0);
  await container.getByRole('switch', { name: 'PDF', exact: true }).check();
  const skillId = container.getByRole('textbox', { name: 'Aangepaste skill-ID’s', exact: true });
  const addSkill = container.getByRole('button', { name: 'Skill toevoegen', exact: true });
  await expect(addSkill).toBeDisabled();
  await skillId.fill('skill_keep');
  await skillId.press('Enter');
  await skillId.fill('skill_keep');
  await expect(addSkill).toBeDisabled();
  await skillId.fill('skill_remove');
  await addSkill.click();
  await container.getByRole('button', { name: 'Skill skill_remove verwijderen', exact: true }).click();
  await expect(container.getByRole('listitem')).toHaveText(['skill_keep']);
  await anthropic.getByRole('switch', { name: 'Web lezen', exact: true }).check();
  const fetch = anthropic.getByRole('region', { name: 'Web lezen', exact: true });
  await expect(fetch.getByLabel('Versie', { exact: true })).toBeVisible();
  await expect(fetch.getByRole('button', { name: 'Methode', exact: true })).toBeVisible();
  for (const flag of ['Zoeken', 'Strikt']) await expect(fetch.getByRole('switch', { name: flag, exact: true })).not.toBeChecked();
  await settings.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    return JSON.parse(localStorage.getItem(`streaik-chat-preferences:${scope}`) ?? '{}').providerSettings?.anthropic;
  })).toMatchObject({ container: { id: 'container_fixture', skills: [
    { type: 'anthropic', skill_id: 'pdf', version: 'latest' }, { type: 'custom', skill_id: 'skill_keep' },
  ] },
    output_config: { format: { type: 'json_schema', schema: { type: 'object' } }, task_budget: { type: 'tokens', total: 5000 } } });

  const google = await open('Google', 'Gemini Fixture');
  await google.getByRole('switch', { name: 'Nadenken', exact: true }).check();
  await expect(google.getByLabel('Niveau', { exact: true })).toBeVisible();
  await expect(google.getByLabel('Samenvatting', { exact: true })).toBeVisible();
  await google.getByRole('switch', { name: 'Google Search', exact: true }).check();
  await expect(google.getByRole('switch', { name: 'Web doorzoeken', exact: true })).toBeChecked();
  await expect(google.getByRole('heading', { name: 'Code uitvoeren', exact: true })).toBeVisible();
  await google.getByRole('switch', { name: 'Google Maps', exact: true }).check();
  await expect(google.getByRole('switch', { name: 'Widget', exact: true })).toBeVisible();
  await expect(google.getByRole('switch', { name: 'Web lezen', exact: true })).toBeVisible();
});

test('localizes the MCP overview tabs and uses matching cards for registry and installed servers', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const description = 'Published server description';
  const endpoint = 'https://example.test/mcp';
  const alternate = 'https://example.test/mcp-alternate';
  const singleUrl = 'https://example.test/single';
  let requests = 0;
  await page.route('**/test-mcp-registry*', route => {
    requests++;
    return route.fulfill({ json: { servers: [
      { server: { name: 'example/tools', title: 'Fixture Tools', version: '1.2.3', description,
        remotes: [endpoint, alternate].map(url => ({ type: 'streamable-http', url })) } },
      { server: { name: 'example/single', title: 'Single Endpoint', remotes: [{ type: 'streamable-http', url: singleUrl }] } },
      { server: { name: 'example/unsupported' } },
    ] } });
  });
  await page.goto('http://localhost:15175/model-context');
  await expectProtocolLinks(page, 'Model Context', 'Model Context Protocol', ['https://modelcontextprotocol.io/', 'https://modelcontextprotocol.io/specification']);
  await expect(page.getByText(/^Installeer servers uit het register/)).toHaveCount(0);
  const tabs = page.getByRole('tablist', { name: 'Model Context' });
  await expect(tabs.getByRole('tab')).toHaveText(['Geïnstalleerd', 'Register']);
  const installedTab = tabs.getByRole('tab', { name: 'Geïnstalleerd', exact: true });
  const registryTab = tabs.getByRole('tab', { name: 'Register', exact: true });
  const installed = page.getByRole('tabpanel', { name: 'Geïnstalleerd', exact: true });
  const registry = page.getByRole('tabpanel', { name: 'Register', exact: true });
  const search = page.getByRole('searchbox', { name: 'MCP-servers zoeken' });
  await expect(search).toHaveAttribute('placeholder', 'Zoeken...');
  const empty = installed.getByText('Er zijn nog geen MCP-servers geïnstalleerd.');
  await expect(installedTab).toHaveAttribute('aria-selected', 'true');
  await expect(empty).toBeVisible();
  await expect(registry).toBeHidden();
  expect(requests).toBe(0);

  const add = page.locator('.chat-toolbar').getByRole('button', { name: 'Toevoegen via URL', exact: true });
  await expect(installed.getByRole('button', { name: 'Toevoegen via URL', exact: true })).toHaveCount(0);
  await expect(add).toHaveText('');
  await expect(add.locator('svg')).toBeVisible();
  await add.press('Enter');
  const editor = page.getByRole('dialog', { name: 'MCP-server toevoegen' });
  await expect(editor.getByLabel('Naam', { exact: true })).toBeVisible();
  await expect(editor.getByLabel('URL', { exact: true })).toBeVisible();
  const headers = editor.getByRole('group', { name: 'Headers', exact: true });
  await expect(headers.getByText(/Headerwaarden worden/)).toHaveCount(0);
  const addHeader = headers.getByRole('button', { name: 'Header toevoegen', exact: true });
  await expect(addHeader).toHaveCSS('align-items', 'center');
  await addHeader.click();
  await expect(headers.getByLabel('Headernaam')).toBeVisible();
  await expect(headers.getByLabel('Headerwaarde')).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Opslaan', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Annuleren' }).click();

  await installedTab.press('ArrowRight');
  await expect(registryTab).toBeFocused();
  await expect(registryTab).toHaveAttribute('aria-selected', 'true');
  await expect(installed).toBeHidden();
  await expect(add).toBeVisible();
  const card = registry.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Fixture Tools' }) });
  await expect(card).toHaveClass(/\bcatalog-card\b/);
  await expect(card.getByText('example/tools', { exact: true })).toHaveCount(0);
  await expect(card.getByText(description, { exact: true })).toBeVisible();
  await expect(card.getByRole('img', { name: 'Versie 1.2.3', exact: true })).toHaveText('v1.2.3');
  const copyLabel = 'Server-URL kopiëren';
  const copy = card.getByRole('button', { name: copyLabel, exact: true });
  const singleCard = registry.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Single Endpoint' }) });
  await expect(singleCard.getByRole('img')).toHaveCount(0);
  await expect(singleCard.getByText(singleUrl, { exact: true })).toHaveCount(0);
  await expect(singleCard.getByRole('button', { name: copyLabel, exact: true })).toBeVisible();
  const unsupportedCard = registry.getByRole('article').filter({ has: page.getByRole('heading', { name: 'example/unsupported', exact: true }) });
  await expect(unsupportedCard).toBeVisible();
  await expect(unsupportedCard.getByText('example/unsupported', { exact: true })).toHaveCount(1);
  await expect(unsupportedCard.getByRole('button', { name: copyLabel, exact: true })).toHaveCount(0);
  const refresh = page.getByRole('button', { name: 'Register vernieuwen', exact: true });
  const install = card.getByRole('button', { name: 'Fixture Tools installeren' });
  for (const button of [refresh, install]) {
    await expect(button).toHaveText('');
    await expect(button.locator('svg')).toBeVisible();
  }
  const beforeRefresh = requests;
  await refresh.press('Enter');
  await expect.poll(() => requests).toBeGreaterThan(beforeRefresh);
  await expect(refresh).toBeEnabled();
  await search.fill('example/tools');
  await expect(card).toBeVisible();
  await search.fill('Fixture');
  const urls = card.getByRole('combobox', { name: 'Server-URL' });
  await expect(urls).toHaveValue(endpoint);
  await urls.selectOption(alternate);
  await registryTab.press('Home');
  await expect(empty).toBeVisible();
  await installedTab.press('End');
  await expect(search).toHaveValue('Fixture');
  await expect(urls).toHaveValue(alternate);
  await copy.hover();
  await expect(page.getByRole('tooltip', { name: alternate, exact: true })).toBeVisible();
  await copy.click();
  await expect(card.getByRole('status')).toHaveText('Gekopieerd');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(alternate);
  await install.press('Enter');
  const remove = card.getByRole('button', { name: 'Fixture Tools verwijderen', exact: true });
  await expect(remove).toBeEnabled();
  await expect(remove).toHaveText('');
  await expect(remove.locator('svg')).toBeVisible();
  await expect(card.getByText('Geïnstalleerd', { exact: true })).toHaveCount(0);
  await expect(copy).toBeVisible();

  await installedTab.click();
  const installedCard = installed.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Fixture Tools' }) });
  await expect(installedCard).toHaveClass(/\bcatalog-card\b/);
  await expect(installedCard.getByText(alternate, { exact: true })).toHaveCount(0);
  await page.evaluate(url => navigator.clipboard.writeText(url), endpoint);
  const installedCopy = installedCard.getByRole('button', { name: copyLabel, exact: true });
  await installedCopy.hover();
  await expect(page.getByRole('tooltip', { name: alternate, exact: true })).toBeVisible();
  await installedCopy.click();
  await expect(installedCard.getByRole('status')).toHaveText('Gekopieerd');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(alternate);
  await installedCard.getByRole('button', { name: 'Fixture Tools configureren' }).click();
  const edit = page.getByRole('dialog', { name: 'Model Context Server', exact: true });
  await expect(edit.getByLabel('URL', { exact: true })).toHaveValue(alternate);
  await expect(edit.getByText(/Headers worden alleen naar/)).toHaveCount(0);
  await edit.getByRole('button', { name: 'Annuleren' }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await registryTab.click();
  await urls.selectOption(endpoint);
  await expect(install).toBeEnabled();
  await urls.selectOption(alternate);
  await remove.click();
  await expect(install).toBeVisible();
  await installedTab.click();
  await expect(empty).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Nieuw gesprek', exact: true }).click();
  await page.getByRole('button', { name: /^(Bijlagen toevoegen|Aan bericht toevoegen)$/ }).click();
  await page.getByRole('menuitem', { name: 'Model Context', exact: true }).press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Meer…', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Model Context', exact: true });
  await expect(picker.getByRole('link', { name: /Model Context Protocol/ })).toHaveCount(0);
  const pickerSearch = picker.getByRole('searchbox', { name: 'MCP-servers zoeken', exact: true });
  await expect(pickerSearch).toHaveAttribute('placeholder', 'Zoeken...');
  const pickerCard = picker.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Fixture Tools' }) });
  await expect(pickerCard.getByRole('img', { name: 'Versie 1.2.3', exact: true })).toHaveText('v1.2.3');
  const pickerCopy = pickerCard.getByRole('button', { name: copyLabel, exact: true });
  await pickerCopy.hover();
  await expect(picker.getByRole('tooltip', { name: endpoint, exact: true })).toBeVisible();
  await pickerCopy.click();
  await expect(pickerCard.getByRole('status')).toHaveText('Gekopieerd');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(endpoint);

  const pickerInstall = pickerCard.getByRole('button', { name: 'Fixture Tools installeren', exact: true });
  const pickerRemove = pickerCard.getByRole('button', { name: 'Fixture Tools verwijderen', exact: true });
  const pickerInstalledTab = picker.getByRole('tab', { name: 'Geïnstalleerd', exact: true });
  await pickerInstall.click();
  await expect(pickerRemove).toBeEnabled();
  await pickerSearch.fill(description);
  await pickerInstalledTab.click();
  await expect(pickerSearch).toHaveValue(description);
  await expect(picker.getByRole('switch', { name: 'Fixture Tools', exact: true })).toBeVisible();
  await expect(pickerCard.getByText(endpoint, { exact: true })).toHaveCount(0);
  await page.evaluate(url => navigator.clipboard.writeText(url), alternate);
  await pickerCopy.hover();
  await expect(picker.getByRole('tooltip', { name: endpoint, exact: true })).toBeVisible();
  await pickerCopy.click();
  await expect(pickerCard.getByRole('status')).toHaveText('Gekopieerd');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(endpoint);
  await expect(picker.getByText(/Schakel alleen servers in die u vertrouwt/)).toHaveCount(0);
  await picker.getByRole('tab', { name: 'Register', exact: true }).click();
  await pickerRemove.click();
  await expect(pickerInstall).toBeEnabled();
  await pickerInstalledTab.click();
  await expect(picker.getByText('Er zijn nog geen MCP-servers geïnstalleerd.')).toBeVisible();
});

test('uses Dutch single-word chat settings headings and composer menu labels', async ({ page }) => {
  await page.goto('/');
  const addLabel = /^(Bijlagen toevoegen|Aan bericht toevoegen)$/;
  await page.getByRole('button', { name: addLabel }).click();
  const menu = page.getByRole('menu', { name: addLabel });
  await expect(menu.getByRole('menuitem', { name: 'Link', exact: true })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Bestanden', exact: true }).click();
  const files = page.getByRole('menu', { name: 'Bestanden', exact: true });
  await expect(files.getByRole('menuitem', { name: 'Selecteren', exact: true })).toBeVisible();
  await expect(files.getByRole('menuitem', { name: 'Zoeken', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Chatinstellingen', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Instellingen', exact: true });
  await expect(settings.getByRole('heading', { name: 'Instellingen', exact: true })).toBeVisible();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  const sections = settings.getByRole('tablist', { name: 'Toolonderdelen', exact: true });
  await expect(sections.getByRole('tab')).toHaveText(['Gehost', 'Lokaal']);
  await sections.getByRole('tab', { name: 'Lokaal', exact: true }).click();
  await expect(settings.getByRole('tabpanel', { name: 'Lokaal', exact: true })).toBeVisible();
  await expect(settings.getByRole('tab', { name: 'Skills', exact: true })).toHaveCount(0);
});

test('hides transcription search and empty copy without saved results in Dutch', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Transcripties', exact: true }).click();
  const finished = page.getByRole('tabpanel', { name: 'Voltooid', exact: true });
  await expect(page.getByRole('tab', { name: 'Voltooid', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(finished).toHaveCount(1);
  await expect(finished.getByRole('searchbox')).toHaveCount(0);
  await expect(finished.getByRole('status')).toHaveCount(0);
});

test('translates the Dutch Skills overview and shows a simplified skill editor', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await expectProtocolLinks(page, 'Skills', 'Agent Skills', ['https://agentskills.io', 'https://agentskills.io/specification']);
  await expect(page.getByText('Maak Agent Skills in je browser of download ze bij providers en zet ze over.', { exact: true })).toHaveCount(0);
  const sources = page.getByRole('tablist', { name: 'Bronnen van skills', exact: true });
  await expect(sources.getByRole('tab')).toHaveText(['Alles', 'Lokaal', 'Centraal']);

  await page.getByRole('button', { name: 'Skill toevoegen', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Nieuw', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Skill', exact: true });
  const general = editor.getByRole('tabpanel', { name: 'Algemeen', exact: true });
  await expect(general.getByRole('textbox')).toHaveCount(5);
  await expect(general.locator('details')).toHaveCount(0);
  for (const [name, placeholder] of [
    ['Naam', 'bijv. weekoverzicht'],
    ['Beschrijving', 'Beschrijf wat de skill doet en wanneer je die gebruikt'],
    ['Licentie', 'bijv. MIT (optioneel)'],
    ['Compatibiliteit', 'bijv. internettoegang vereist (optioneel)'],
    ['Toegestane tools', 'bijv. Read Search (optioneel)'],
  ]) {
    const field = general.getByRole('textbox', { name, exact: true });
    await expect(field).toBeVisible();
    await expect(field).toHaveAttribute('placeholder', placeholder);
  }

  await editor.getByRole('tab', { name: 'SKILL.md', exact: true }).click();
  const instructions = editor.getByRole('tabpanel', { name: 'SKILL.md', exact: true });
  await expect(instructions.getByRole('textbox', { name: 'Instructies', exact: true })).toBeVisible();
  await expect(instructions.locator('p')).toHaveCount(0);
  await editor.getByRole('tab', { name: 'Bestanden', exact: true }).click();
  const files = editor.getByRole('tabpanel', { name: 'Bestanden', exact: true });
  await expect(files.getByRole('textbox', { name: 'Bestandspad', exact: true })).toBeVisible();
  await expect(files.locator('p')).toHaveCount(0);
  await editor.getByRole('tab', { name: 'Algemeen', exact: true }).click();
  await general.getByRole('textbox', { name: 'Naam', exact: true }).fill('weekoverzicht');
  await general.getByRole('textbox', { name: 'Beschrijving', exact: true }).fill('Vat de week samen.');
  await editor.getByRole('button', { name: 'Maken', exact: true }).click();
  const card = page.getByRole('article', { name: 'weekoverzicht', exact: true });
  await card.locator('footer').getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'weekoverzicht', exact: true });
  await expect(details.getByRole('button', { name: 'Zipbestand downloaden', exact: true })).toHaveText('');
});

test('detects Dutch, switches to Spanish without losing drafts, and remembers the language', async ({ page }) => {
  await page.goto('/');
  const appName = await page.title();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(page.getByRole('contentinfo')).toContainText(`${appName} kan fouten maken.`);
  const agents = page.getByRole('button', { name: 'Agents', exact: true });
  await expect(agents).toBeVisible();
  await page.getByRole('textbox', { name: 'Bericht', exact: true }).fill('Keep this draft');
  await page.getByRole('button', { name: 'Context bekijken', exact: true }).click();
  const dutchContext = page.getByRole('dialog', { name: 'Context', exact: true });
  await expect(dutchContext.getByRole('heading', { name: 'Systeemcontext', exact: true })).toBeVisible();
  await dutchContext.getByRole('button', { name: 'Sluiten', exact: true }).click();

  await page.getByRole('button', { name: 'Accountmenu' }).click();
  await page.getByRole('menuitem', { name: 'Instellingen' }).click();
  const settings = page.getByRole('dialog');
  await expect(settings.getByRole('tab', { name: 'Agents', exact: true })).toBeVisible();
  await expect(settings.getByRole('tabpanel', { name: 'Algemeen', exact: true })).toBeVisible();
  await expect(settings.getByRole('combobox', { name: 'Taal' })).toHaveText('Nederlands');
  await selectDropdown(page, settings.getByRole('combobox', { name: 'Taal' }), 'Español');
  await expect(settings).toHaveAccessibleName('Configuración');
  await expect(settings.getByRole('tab', { name: 'Agents', exact: true })).toBeVisible();
  await expect(settings.getByRole('combobox', { name: 'Modo de color' })).toBeVisible();
  await settings.getByRole('tab', { name: 'Claves de API' }).click();
  await expect(settings.getByRole('button', { name: 'Añadir clave de API' })).toBeVisible();
  const close = settings.getByRole('button', { name: 'Cerrar' });
  await expect(close).toHaveText('');
  await close.hover();
  await expect(settings.getByRole('tooltip', { name: 'Cerrar', exact: true })).toBeVisible();
  await close.press('Enter');
  await expect(settings).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Mensaje', exact: true })).toHaveValue('Keep this draft');
  await page.getByRole('button', { name: 'Ver contexto', exact: true }).click();
  const spanishContext = page.getByRole('dialog', { name: 'Contexto', exact: true });
  await expect(spanishContext.getByRole('heading', { name: 'Contexto del sistema', exact: true })).toBeVisible();
  await spanishContext.getByRole('button', { name: 'Cerrar', exact: true }).click();

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page).toHaveTitle(appName);
  await expect(page.getByRole('contentinfo')).toContainText(`${appName} puede cometer errores.`);
  await agents.click();
  await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Más páginas', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Proveedores', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Proveedores' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^sitio web de / }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Contexto del modelo', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Contexto del modelo', level: 1, exact: true })).toBeVisible();
  const tabs = page.getByRole('tablist', { name: 'Contexto del modelo', exact: true });
  await expect(tabs.getByRole('tab')).toHaveText(['Instalados', 'Registro']);
});

test('uses English when the browser language is unsupported', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ locale: 'fr-FR', baseURL });
  try {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('button', { name: 'New chat' })).toBeVisible();
  } finally { await page.close(); }
});
