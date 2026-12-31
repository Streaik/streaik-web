import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { readFile } from 'node:fs/promises';
import { exportPluginZip, importPluginZip, loadPlugin, pluginMcpSchema, pluginSchema } from '../packages/chat/src/agentPlugins';
import { selectKeyProvider } from './provider-key-picker';
import { openComposerPlugin } from './composer-context';

async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  return page.getByRole('dialog', { name: 'Settings', exact: true });
}

async function expectNoPluginShortcuts(page: Page) {
  await page.getByRole('button', { name: 'Add to message', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Plugins', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
}

test('gateway Hosted plugin execution in Chat Settings keeps archives out of browser execution and the context viewer', async ({ page }) => {
  const description = 'Summarize meeting notes.';
  const plugin = await loadPlugin([
    { path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name: 'hosted-digest', description })]) },
    { path: 'skills/digest/SKILL.md', data: new Blob(['---\nname: digest\ndescription: Summarize notes.\n---\nPrivate package content.']) },
  ]);
  const archive = Buffer.from(await (await exportPluginZip(plugin)).arrayBuffer());
  await page.goto('/');
  await expectNoPluginShortcuts(page);
  await page.goto('/plugins');
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: 'hosted-digest.zip', mimeType: 'application/zip', buffer: archive });
  await expect(page.getByRole('article', { name: 'hosted-digest' })).toContainText(description);
  await page.goto('/');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const general = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(general.getByRole('tab', { name: 'Plugins', exact: true })).toHaveCount(0);
  await general.getByRole('button', { name: 'Close', exact: true }).click();
  const chatSettings = await openSettings(page);
  await expect(chatSettings.getByRole('tab', { name: 'Plugins', exact: true })).toHaveCount(0);
  const tools = () => chatSettings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await tools();
  const execution = chatSettings.getByRole('tabpanel', { name: 'Hosted', exact: true })
    .getByRole('region', { name: 'Plugins', exact: true }).getByRole('combobox', { name: 'Execution', exact: true });
  await expect(execution).toHaveText('Default');
  await execution.click();
  await expect(page.getByRole('option')).toHaveText(['Default', 'Client', 'Hosted']);
  await page.getByRole('option', { name: 'Hosted', exact: true }).click();
  await expect(execution).toHaveText('Hosted');
  await chatSettings.getByRole('button', { name: 'Close chat settings' }).click();
  const toggle = await openComposerPlugin(page, 'hosted-digest');
  await expect(toggle).toBeVisible();
  await expect(toggle.locator('svg')).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'More…', exact: true })).toHaveCount(0);
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await toggle.press('Enter');
  await expectNoPluginShortcuts(page);
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  await expect(context.getByRole('tab', { name: 'Skills', exact: true })).toHaveCount(0);
  await context.getByRole('tab', { name: /^Tools/ }).click();
  const card = context.locator('.chat-tool-card').filter({ has: page.getByRole('heading', { name: 'Plugins', exact: true }) });
  await card.getByText('Tool contract', { exact: true }).click();
  await card.getByRole('button', { name: 'Expand all', exact: true }).click();
  await expect(card).toContainText('hosted-digest');
  await expect(card).not.toContainText(archive.toString('base64'));
  await expect(card).not.toContainText('Private package content.');
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  const badge = page.getByRole('button', { name: 'Remove hosted-digest', exact: true });
  await expect(badge).toBeVisible();
  await expectNoPluginShortcuts(page);
  await openSettings(page);
  await tools();
  await chatSettings.getByRole('button', { name: 'Defaults', exact: true }).click();
  await expect(execution).toHaveText('Default');
  await chatSettings.getByRole('button', { name: 'Close chat settings' }).click();
  await expectNoPluginShortcuts(page);
  await badge.click();
  await expect(await openComposerPlugin(page, 'hosted-digest')).toBeVisible();
});

test('saves and reopens an agent with a portable plugin selection', async ({ page }) => {
  const plugin = await loadPlugin([{ path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name: 'agent-digest' })]) }]);
  const archive = Buffer.from(await (await exportPluginZip(plugin)).arrayBuffer());
  await page.goto('/plugins');
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: 'agent-digest.zip', mimeType: 'application/zip', buffer: archive });
  await expect(page.getByRole('article', { name: 'agent-digest', exact: true })).toBeVisible();
  await page.goto('/agents');
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByLabel('Name', { exact: true }).fill('Digest Agent');
  await editor.getByLabel('Description', { exact: true }).fill('Summarizes notes.');
  await editor.getByLabel('Instructions', { exact: true }).fill('Write short digests.');
  const openPlugins = () => editor.getByRole('tab', { name: 'Plugins', exact: true }).click();
  await openPlugins();
  const search = editor.getByRole('searchbox', { name: 'Search plugins', exact: true });
  const toggle = editor.getByRole('switch', { name: 'agent-digest', exact: true });
  const execution = editor.getByRole('combobox', { name: 'Execution', exact: true });
  await expect(execution).toHaveText('Default');
  await expect(toggle).toBeVisible();
  await search.fill('not-an-installed-plugin');
  await expect(toggle).toHaveCount(0);
  await search.clear();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await execution.click();
  await page.getByRole('option', { name: 'Hosted', exact: true }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  await page.reload();
  await page.getByRole('article', { name: 'Digest Agent', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  await openPlugins();
  await expect(execution).toHaveText('Hosted');
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
});

for (const execution of ['client', 'server'] as const) test(`the ${execution} agent attachment wins over a same-name installed plugin on turn one`, async ({ page }) => {
  test.setTimeout(60_000);
  const app = 'http://localhost:15175';
  const model = 'openai/gpt-6-luna';
  const name = 'shared-notes';
  const agent = 'Plugin precedence fixture';
  const zip = async (skill: string) => {
    const plugin = await loadPlugin([
      { path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name })]) },
      { path: `skills/${skill}/SKILL.md`, data: new Blob([`---\nname: ${skill}\ndescription: Fixture for ${skill}.\n---\nWrite notes.`]) },
    ]);
    return Buffer.from(await (await exportPluginZip(plugin)).arrayBuffer());
  };
  const libraryZip = await zip('library-notes');
  const attachment = { type: 'base64', media_type: 'application/zip', data: (await zip('agent-notes')).toString('base64') };
  await page.addInitScript(definition => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik.agents.v1:${scope}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, assignments: {}, overrides: [],
      local: [{ id: 'plugin-precedence', definition }] }));
  }, { name: agent, description: 'Checks which plugin is active.', instructions: 'Write notes.', models: [{ id: model, type: 'language' }],
    tools: [{ type: 'plugins', execution, plugins: [attachment] }] });
  const requests: { tools?: { name: string; inputSchema?: { plugins?: { plugins: unknown[] } } }[] }[] = [];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, type: 'language', name: 'Plugin model' }] } }));
  await page.route('**/gateway/v1/skills*', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/test-agents/v1/models', route => route.abort());
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    const user = body.messages?.findLast(({ role }: { role: string }) => role === 'user');
    const number = /^Request (\d+)$/.exec(user?.parts?.[0]?.text ?? '')?.[1];
    if (number) requests.push(body);
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: [{ type: 'start', messageId: `answer-${number ?? 'auxiliary'}` }, { type: 'start-step' },
        { type: 'text-start', id: 'answer' }, { type: 'text-delta', id: 'answer', delta: number ? `Reply ${number}` : 'Fixture' },
        { type: 'text-end', id: 'answer' }, { type: 'finish-step' }, { type: 'finish', finishReason: 'stop' }]
        .map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto(`${app}/plugins`);
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: `${name}.zip`, mimeType: 'application/zip', buffer: libraryZip });
  await expect(page.getByRole('article', { name, exact: true })).toBeVisible();
  await page.goto(app);
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'API keys', exact: true }).click();
  const keys = settings.getByRole('tabpanel', { name: 'API keys', exact: true });
  await keys.getByRole('button', { name: 'Add API key', exact: true }).click();
  await selectKeyProvider(keys, 'OpenAI');
  await keys.getByLabel('API key', { exact: true }).fill('plugin-fixture-key');
  await keys.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(keys.getByRole('status')).toHaveText('Provider key saved.');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  if (execution === 'client') {
    await openSettings(page);
    await settings.getByRole('tab', { name: 'Tools', exact: true }).click();
    await settings.getByRole('region', { name: 'Plugins', exact: true }).getByRole('combobox', { name: 'Execution' }).click();
    await page.getByRole('option', { name: 'Hosted', exact: true }).click();
    await settings.getByRole('button', { name: 'Close chat settings' }).click();
  }
  await (await openComposerPlugin(page, name)).click();
  const badge = (label: string) => page.getByRole('button', { name: `Remove ${label}`, exact: true });
  await expect(badge(name)).toBeVisible();
  await page.getByRole('button', { name: 'Agent chat', exact: true }).click();
  const picker = page.locator('.chat-picker-bar').getByRole('button', { name: /^Agents?$/ });
  await picker.click();
  await page.getByRole('option', { name: agent, exact: true }).click();
  if (await picker.getAttribute('aria-expanded') === 'true') await page.keyboard.press('Escape');

  const send = async (number: number) => {
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(`Request ${number}`);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await composer.press('Enter');
    await expect(page.getByText(`Reply ${number}`, { exact: true })).toBeVisible();
  };
  const archives = (index: number) => requests[index]?.tools?.filter(tool => tool.name === 'plugins').flatMap(tool => tool.inputSchema?.plugins?.plugins ?? []) ?? [];
  await send(1);
  await expect(badge(`${name} · library-notes`)).toHaveCount(0);
  await expectNoPluginShortcuts(page);
  if (execution === 'server') {
    expect(archives(0)).toEqual([attachment]);
  } else {
    expect(archives(0)).toEqual([]);
    await expect(badge(`${name} · agent-notes`)).toBeVisible();
    await badge(name).click();
    await send(2);
    expect(archives(1)).toEqual([]);
    await expect(badge(name)).toHaveCount(0);
    await expect(await openComposerPlugin(page, name)).toBeVisible();
  }
});

test('Dutch chat settings keep the local tool names consistent without a Plugins tab', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('streaik.language', 'nl'));
  const plugin = await loadPlugin([
    { path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name: 'placeholder-fixture' })]) },
    { path: 'skills/digest/SKILL.md', data: new Blob(['---\nname: digest\ndescription: Summarize notes\n---\nWrite a short summary.']) },
  ]);
  await page.goto('/plugins');
  await page.locator('input[type="file"][accept*=".zip"]').first().setInputFiles({ name: 'placeholder.zip', mimeType: 'application/zip',
    buffer: Buffer.from(await (await exportPluginZip(plugin)).arrayBuffer()) });
  await expect(page.getByRole('article', { name: 'placeholder-fixture', exact: true })).toBeVisible();
  await page.goto('/');
  await page.getByRole('button', { name: 'Chatinstellingen', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Instellingen', exact: true });
  await expect(settings.getByRole('tab', { name: 'Plugins', exact: true })).toHaveCount(0);
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Lokaal', exact: true }).click();
  for (const name of ['Skill editor', 'Agent editor', 'Agent runtime', 'Chatgeschiedenis']) {
    await expect(settings.getByRole('switch', { name, exact: true })).toBeVisible();
  }
});

test('creates, edits, exports and imports a self-contained plugin ZIP', async ({ page, browser }) => {
  const skill = new ZipWriter(new BlobWriter('application/zip'));
  await skill.add('digest/SKILL.md', new TextReader('---\nname: digest\ndescription: Summarize notes\n---\nRead references/guide.md.'), { useWebWorkers: false });
  await skill.add('digest/references/guide.md', new TextReader('Use three bullets.'), { useWebWorkers: false });
  await page.goto('/skills');
  await page.getByLabel('Skill ZIP').setInputFiles({ name: 'digest.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await skill.close()).arrayBuffer()) });
  await expect(page.getByRole('article', { name: 'digest' })).toBeVisible();

  await page.goto('/plugins');
  const add = page.getByRole('button', { name: 'Add plugin', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search plugins', exact: true });
  await expect(add).toBeEnabled();
  await expect(search).toHaveCount(0);
  await expect(page.getByText('No plugins installed.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Agent Plugins official website', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Agent Plugins specification', exact: true })).toBeVisible();
  await expect(page.getByText('Drop a plugin ZIP here or use the add menu.')).toHaveCount(0);
  await add.click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Plugin', exact: true });
  await expect(create.getByRole('tab').locator('svg')).toHaveCount(0);
  const nameField = create.getByLabel('Name', { exact: true });
  await nameField.blur();
  await expect(nameField).toHaveCSS('border-top-width', '1px');
  const idleBorder = await nameField.evaluate(field => getComputedStyle(field).borderTopColor);
  await nameField.focus();
  await expect(nameField).not.toHaveCSS('border-top-color', idleBorder);
  const tab = (name: string) => create.getByRole('tab', { name, exact: true });
  await expect(create.getByRole('tab')).toHaveText(['General', 'Author', 'Keywords', 'Skills', 'Model Context', 'Files']);
  await expect(tab('General')).toHaveAttribute('aria-selected', 'true');
  await create.getByLabel('Name', { exact: true }).fill('team-digest');
  await create.getByRole('textbox', { name: 'Description', exact: true }).fill('An internal reporting bundle');
  await create.getByLabel('Homepage').fill('https://docs.example.test');
  await create.getByLabel('Repository').fill('https://code.example.test/team-digest');
  await tab('General').press('ArrowRight');
  await expect(tab('Author')).toBeFocused();
  await tab('Author').press('Enter');
  await create.getByLabel('Author name').fill('Reporting Team');
  await create.getByLabel('Author email').fill('reports@example.test');
  await tab('Keywords').click();
  await create.getByLabel('Keyword', { exact: true }).fill('reporting');
  await create.getByLabel('Keyword', { exact: true }).press('Enter');
  await expect(create.getByRole('button', { name: 'Remove reporting' })).toBeVisible();
  await tab('Skills').click();
  await create.getByLabel('Local skill').selectOption({ label: 'digest' });
  await expect(create.getByLabel('Skill version')).toHaveValue('1');
  await create.getByRole('button', { name: 'Add skill', exact: true }).click();
  await tab('Model Context').click();
  await expect(create.getByLabel('MCP servers JSON')).toHaveCount(0);
  await create.getByLabel('Server name').fill('reports');
  await create.getByLabel('Endpoint URL').fill('https://reports.example.test/mcp?api_key=not-portable');
  await tab('Files').click();
  await create.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(tab('Model Context')).toHaveAttribute('aria-selected', 'true');
  await expect(create.getByRole('alert')).toContainText('Do not include credentials');
  await create.getByLabel('Endpoint URL').fill('https://reports.example.test/mcp');
  await tab('Files').click();
  await create.getByLabel('Destination folder (optional)').fill('docs');
  await create.getByLabel('Package attachments').setInputFiles({ name: 'usage.txt', mimeType: 'text/plain', buffer: Buffer.from('How to use this bundle') });
  await expect(create.getByText('docs/usage.txt', { exact: true })).toBeVisible();
  await tab('General').click();
  await expect(create.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('An internal reporting bundle');
  await tab('Files').click();
  await create.getByRole('button', { name: 'Create', exact: true }).click();
  const card = page.getByRole('article', { name: 'team-digest' });
  const badges = card.locator('header .catalog-badges > span');
  await expect(badges).toHaveText(['1 skill', '1 Model Context']);
  await expect(badges.locator('svg')).toHaveCount(2);
  const footer = card.locator('footer');
  for (const [label, href] of [['Homepage', 'https://docs.example.test/'], ['Repository', 'https://code.example.test/team-digest']]) {
    const link = footer.getByRole('link', { name: label, exact: true });
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toHaveAttribute('target', '_blank');
  }
  await expect(search).toBeVisible();
  await footer.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Plugin', exact: true });
  await edit.getByLabel('Version', { exact: true }).fill('1.2.0');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card).toContainText('1.2.0');
  const download = page.waitForEvent('download');
  await footer.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  const bytes = await readFile((await (await download).path())!);
  const portable = await importPluginZip(new Blob([new Uint8Array(bytes)]));
  expect(portable.manifest.version).toBe('1.2.0');
  expect(portable.manifest.homepage).toBe('https://docs.example.test');
  expect(portable.manifest.author).toEqual({ name: 'Reporting Team', email: 'reports@example.test' });
  expect(portable.manifest.keywords).toEqual(['reporting']);
  expect(await portable.files.find(file => file.path === 'docs/usage.txt')?.data.text()).toBe('How to use this bundle');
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
    await expect(other.getByRole('article', { name: 'team-digest' }).locator('header .catalog-badges > span')).toHaveText(['1 skill', '1 Model Context']);
    await other.getByRole('searchbox', { name: 'Search plugins' }).fill('missing');
    await expect(other.getByText('No matching plugins.')).toBeVisible();
    await other.goto(new URL('/', page.url()).href);
    const enabled = await openComposerPlugin(other, 'team-digest');
    await expect(enabled).toBeVisible();
    await enabled.click();
    const navigation = other.getByRole('navigation', { name: 'Chat navigation' });
    await navigation.getByRole('button', { name: 'More pages', exact: true }).press('Enter');
    const pluginIcon = await other.getByRole('menuitem', { name: 'Plugins', exact: true }).locator('svg').innerHTML();
    const mcpIcon = await navigation.getByRole('button', { name: 'Model Context', exact: true }).locator('svg').innerHTML();
    expect(pluginIcon).not.toBe(mcpIcon);
    await other.keyboard.press('Escape');
    const removePlugin = other.getByRole('button', { name: 'Remove team-digest', exact: true });
    const badgeIcon = other.locator('.chat-attachment').filter({ has: removePlugin }).locator(':scope > svg');
    await expect(badgeIcon).toHaveJSProperty('innerHTML', pluginIcon);
    const viewContext = other.getByRole('button', { name: 'View context', exact: true });
    const context = other.getByRole('dialog', { name: 'Context', exact: true });
    const skills = context.getByRole('tab', { name: 'Skills', exact: true });
    await viewContext.click();
    await skills.click();
    await expect(context.getByRole('tabpanel', { name: 'Skills' }).getByRole('heading', { name: 'digest' })).toBeVisible();
    await context.getByRole('button', { name: 'Close', exact: true }).click();
    await removePlugin.click();
    await expect(removePlugin).toHaveCount(0);
    await expect(await openComposerPlugin(other, 'team-digest')).toBeVisible();
    await other.keyboard.press('Escape');
    await other.keyboard.press('Escape');
    await viewContext.click();
    await expect(skills).toHaveCount(0);
  } finally { await fresh.close(); }
});

test('the legacy editor preserves 1.0.0 when saving a 1.0.0 package', async ({ page }) => {
  const metadata = { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'legacy', version: 'beta' };
  const mcp = { $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: {} };
  const source = await loadPlugin([{ path: 'plugin.json', data: new Blob([JSON.stringify(metadata)]) },
    { path: 'mcp.json', data: new Blob([JSON.stringify(mcp)]) }, { path: 'hooks.json', data: new Blob(['legacy data']) }]);
  await page.goto('/plugins');
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: 'legacy.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await exportPluginZip(source)).arrayBuffer()) });
  const card = page.getByRole('article', { name: 'legacy' });
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Plugin', exact: true });
  await expect(editor.getByLabel('Display name')).toHaveCount(0);
  await expect(editor.getByLabel('Plugin icon')).toHaveCount(0);
  await editor.getByLabel('Description', { exact: true }).fill('Edited');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  const download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download ZIP' }).click();
  const restored = await importPluginZip(new Blob([new Uint8Array(await readFile((await (await download).path())!))]));
  expect(restored.manifest).toEqual({ ...metadata, description: 'Edited' });
  expect(JSON.parse(await restored.files.find(file => file.path === 'mcp.json')!.data.text())).toEqual(mcp);
  expect(await restored.files.find(file => file.path === 'hooks.json')!.data.text()).toBe('legacy data');
});

test('edits 1.1 publisher metadata and a single PNG draft, including replacement, cancellation and removal', async ({ page }) => {
  await page.goto('/plugins');
  await page.getByRole('button', { name: 'Add plugin', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Plugin', exact: true });
  await editor.getByLabel('Name', { exact: true }).fill('portable-id');
  await editor.getByLabel('Display name').fill('Friendly Tools');
  const input = editor.getByLabel('Plugin icon', { exact: true });
  const png = async (color: string) => Buffer.from(await page.evaluate(fill => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    const context = canvas.getContext('2d')!;
    context.fillStyle = fill; context.fillRect(0, 0, 2, 2);
    return canvas.toDataURL().split(',')[1];
  }, color), 'base64');
  const upload = (buffer: Buffer) => input.setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer });
  await upload(await png('red'));
  await expect(editor.getByRole('button', { name: 'Replace PNG' })).toBeVisible();
  await expect(editor.locator('img')).toBeVisible();
  const first = await editor.locator('img').getAttribute('src');
  await upload(Buffer.from('<svg/>'));
  await expect(editor.getByRole('alert')).toContainText('valid PNG');
  await expect(editor.locator('img')).toHaveAttribute('src', first!);
  const second = await png('blue');
  await upload(second);
  await expect(editor.locator('img')).not.toHaveAttribute('src', first!);
  await editor.getByRole('tab', { name: 'Files' }).click();
  await expect(editor.getByText('assets/icon.png', { exact: true })).toHaveCount(1);
  await editor.getByRole('tab', { name: 'Author' }).click();
  await editor.getByLabel('Privacy policy').fill('https://publisher.example/privacy');
  await editor.getByLabel('Terms of service').fill('javascript:ignored');
  await editor.getByRole('button', { name: 'Create', exact: true }).click();
  const card = page.getByRole('article', { name: 'Friendly Tools' });
  await expect(card.locator('img')).toBeVisible();
  await expect(card.getByRole('link', { name: 'Publisher privacy policy' })).toHaveAttribute('href', 'https://publisher.example/privacy');
  await expect(card.getByRole('link', { name: 'Publisher terms of service' })).toHaveCount(0);
  const download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download ZIP' }).click();
  const archive = await download;
  expect(archive.suggestedFilename()).toBe('portable-id.zip');
  const restored = await importPluginZip(new Blob([new Uint8Array(await readFile((await archive.path())!))]));
  expect(restored.manifest).toMatchObject({ $schema: pluginSchema, name: 'portable-id', termsOfServiceUrl: 'javascript:ignored' });
  expect(Buffer.from(await restored.files.find(file => file.path === 'assets/icon.png')!.data.arrayBuffer())).toEqual(second);
  for (const action of ['Cancel', 'Save']) {
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
    await editor.getByRole('button', { name: 'Remove icon' }).click();
    await expect(editor.getByRole('button', { name: 'Upload PNG' })).toBeVisible();
    await editor.getByRole('button', { name: action, exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(card.locator('img')).toHaveCount(action === 'Cancel' ? 1 : 0);
  }
});

test('edits imported endpoints and attachments without dropping unexposed package settings', async ({ page }) => {
  const extensions = { 'com.example.settings': { color: 'blue' } };
  const server = { type: 'streamable-http', url: 'https://example.test/mcp', headers: { 'X-Tenant': 'demo' }, extensions };
  const sse = { type: 'sse', url: 'https://example.test/events' };
  const stdio = { type: 'stdio', command: './bin/tool', args: ['--demo'] };
  const plugin = await loadPlugin([
    { path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name: 'portable', extensions })]) },
    { path: 'mcp.json', data: new Blob([JSON.stringify({ $schema: pluginMcpSchema, mcpServers: { remote: server, legacy: sse, local: stdio } })]) },
    { path: 'instructions.txt', data: new Blob(['Download this']) },
  ]);
  await page.goto('/plugins');
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: 'portable.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await exportPluginZip(plugin)).arrayBuffer()) });
  const card = page.getByRole('article', { name: 'portable' });
  await expect(card.locator('header .catalog-badges > span')).toHaveText(['0 skills', '3 Model Context']);
  await expect(card.locator('footer').getByRole('link')).toHaveCount(0);
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Plugin', exact: true });
  await edit.getByRole('tab', { name: 'Model Context' }).click();
  await expect(edit.getByText('stdio is not supported in the browser.')).toBeVisible();
  await edit.getByRole('button', { name: 'Edit remote' }).click();
  await edit.getByLabel('Endpoint URL').fill('https://example.test/mcp/v2');
  await edit.getByRole('button', { name: 'Update server' }).click();
  await edit.getByRole('tab', { name: 'Files' }).click();
  await expect(edit.getByRole('listitem')).toHaveText('instructions.txt');
  const attachment = page.waitForEvent('download');
  await edit.getByRole('button', { name: 'Download instructions.txt' }).click();
  expect(await readFile((await (await attachment).path())!, 'utf8')).toBe('Download this');
  await edit.getByRole('button', { name: 'Remove instructions.txt' }).click();
  await expect(edit.getByText('No package attachments.')).toBeVisible();
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toBeHidden();
  const download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download ZIP' }).click();
  const bytes = await readFile((await (await download).path())!);
  const imported = await importPluginZip(new Blob([new Uint8Array(bytes)]));
  expect(imported.manifest.extensions).toEqual(extensions);
  expect(Object.fromEntries(imported.servers)).toEqual({ remote: { ...server, url: 'https://example.test/mcp/v2' }, legacy: sse, local: stdio });
  expect(imported.files.map(file => file.path)).not.toContain('instructions.txt');

  const search = page.getByRole('searchbox', { name: 'Search plugins', exact: true });
  await search.fill('port');
  await expect(card.locator('footer').getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  const more = card.getByRole('button', { name: 'More actions for portable', exact: true });
  const remove = page.getByRole('menuitem', { name: 'Delete', exact: true });
  const confirm = page.getByRole('dialog', { name: 'Delete plugin' });
  await more.press('Enter');
  await remove.press('Enter');
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(more).toBeFocused();
  await more.click();
  await remove.click();
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(search).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add plugin', exact: true })).toBeFocused();
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: 'portable.zip', mimeType: 'application/zip', buffer: bytes });
  await expect(card).toBeVisible();
  await expect(search).toHaveValue('');
});

test('plugin badge counts and links fit a narrow localized card', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.addInitScript(() => localStorage.setItem('streaik.language', 'es'));
  const plugin = await loadPlugin([
    { path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name: 'narrow',
      homepage: 'https://docs.example.test', repository: 'https://code.example.test/narrow' })]) },
    ...['review', 'summarize'].map(name => ({ path: `skills/${name}/SKILL.md`,
      data: new Blob([`---\nname: ${name}\ndescription: Example skill\n---\nExample instructions.`]) })),
  ]);
  await page.goto('/plugins');
  await page.locator('.plugin-library input[type="file"][multiple]').setInputFiles({ name: 'narrow.zip', mimeType: 'application/zip',
    buffer: Buffer.from(await (await exportPluginZip(plugin)).arrayBuffer()) });
  const card = page.getByRole('article', { name: 'narrow' });
  await expect(card.locator('header .catalog-badges > span')).toHaveText(['2 habilidades', '0 Contexto del modelo']);
  await expect(card.getByRole('link', { name: 'Sitio web', exact: true })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Repositorio', exact: true })).toBeVisible();
  expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

const reportToolName = 'get_report';
const reportResult = { content: [{ type: 'text', text: 'Report found' }] };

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
  if (request.method === 'tools/list') return route.fulfill({ json: { ...reply, result: { tools: [{ name: reportToolName, inputSchema: { type: 'object' } }] } } });
  if (request.method === 'tools/call') return route.fulfill({ json: { ...reply, result: reportResult } });
  return route.fulfill({ json: { ...reply, error: { code: -32601, message: 'Method not found' } } });
}

test('client plugin connections use standard Model Context fields and support partial and whole-plugin removal', async ({ page, baseURL }) => {
  const notesEndpoint = 'https://notes.example.test/client-plugin-fixture/notes';
  await page.route('**/client-plugin-fixture/*', route => legacyMcp(route));
  const model = 'openai/gpt-4.1-mini';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, type: 'language', name: 'Plugin settings fixture model' }] } }));
  await page.route('**/gateway/v1/skills*', route => route.fulfill({ json: { data: [] } }));
  const requests: { tools?: unknown[] }[] = [];
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: [{ type: 'start', messageId: `answer-${requests.length}` }, { type: 'start-step' },
        { type: 'text-start', id: 'answer' }, { type: 'text-delta', id: 'answer', delta: `Reply ${requests.length}` },
        { type: 'text-end', id: 'answer' }, { type: 'finish-step' }, { type: 'finish', finishReason: 'stop' }]
        .map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  const json = (path: string, value: unknown) => ({ path, data: new Blob([JSON.stringify(value)]) });
  const plugin = await loadPlugin([
    json('plugin.json', { $schema: pluginSchema, name: 'desk' }),
    json('mcp.json', { $schema: pluginMcpSchema, mcpServers: Object.fromEntries(['reports', 'notes'].map(name => [name,
      { type: 'streamable-http', url: name === 'notes' ? notesEndpoint : `${baseURL}/client-plugin-fixture/${name}`,
        ...(name === 'notes' && { headers: { 'X-Tenant': 'fixture-notes' } }) }])) }),
    { path: 'skills/digest/SKILL.md', data: new Blob(['---\nname: digest\ndescription: Summarize notes\n---\nWrite a short summary.']) },
  ]);
  await page.goto('/plugins');
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: 'desk.zip', mimeType: 'application/zip',
    buffer: Buffer.from(await (await exportPluginZip(plugin)).arrayBuffer()) });
  await expect(page.getByRole('article', { name: 'desk', exact: true })).toBeVisible();
  await page.goto('/');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const general = page.getByRole('dialog', { name: 'Settings', exact: true });
  await general.getByRole('tab', { name: 'API keys', exact: true }).click();
  const keys = general.getByRole('tabpanel', { name: 'API keys', exact: true });
  await keys.getByRole('button', { name: 'Add API key', exact: true }).click();
  await selectKeyProvider(keys, 'OpenAI');
  await keys.getByLabel('API key', { exact: true }).fill('plugin-fixture-key');
  await keys.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(keys.getByRole('status')).toHaveText('Provider key saved.');
  await general.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('option', { name: /Plugin settings fixture model/ }).click();

  const pluginToggle = () => openComposerPlugin(page, 'desk');
  await (await pluginToggle()).click();
  const settings = await openSettings(page);
  const close = () => settings.getByRole('button', { name: 'Close chat settings' }).click();
  const badge = (name: string) => page.getByRole('button', { name: `Remove ${name}`, exact: true });
  const send = async (turn: number) => {
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(`Request ${turn}`);
    await composer.press('Enter');
    await expect(page.getByText(`Reply ${turn}`, { exact: true })).toBeVisible();
  };
  await settings.getByRole('tab', { name: 'Model Context (2)', exact: true }).click();
  const panel = settings.getByRole('tabpanel', { name: /^Model Context/ });
  const card = (name: string) => panel.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
  await expect(panel.getByRole('switch', { name: 'Enabled', exact: true })).toHaveCount(0);
  const notes = card('notes');
  await expect(notes.getByRole('combobox', { name: 'Execution' })).toBeVisible();
  await expect(card('reports').getByRole('switch', { name: 'Elicitation' })).toBeVisible();
  await notes.getByRole('switch', { name: 'Read-only', exact: true }).check();
  const mode = async (name: string) => {
    await notes.getByRole('combobox', { name: 'Execution' }).click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  await mode('Hosted');
  await settings.getByRole('tab', { name: 'Configuration', exact: true }).click();
  await expect(settings.getByRole('tabpanel', { name: 'Configuration', exact: true })).toContainText('notes');
  await close();
  for (const name of ['desk', 'desk · digest', 'reports', 'notes']) await expect(badge(name)).toBeVisible();
  await send(1);
  expect(requests[0].tools).toContainEqual(expect.objectContaining({ name: 'mcp', inputSchema: expect.objectContaining({ mcp: expect.objectContaining({
    server_url: notesEndpoint, allowed_tools: { read_only: true }, headers: { 'x-tenant': 'fixture-notes' },
  }) }) }));

  await openSettings(page);
  await settings.getByRole('tab', { name: 'Model Context (2)', exact: true }).click();
  await mode('Provider');
  await close();
  await send(2);
  expect(requests[1].tools).toContainEqual(expect.objectContaining({ name: 'mcp', inputSchema: expect.objectContaining({ mcp: expect.objectContaining({
    server_url: notesEndpoint, execution: 'server', allowed_tools: { read_only: true }, headers: { 'x-tenant': 'fixture-notes' },
  }) }) }));

  await badge('reports').click();
  await expect(badge('desk')).toBeVisible();
  await expect(badge('notes')).toBeVisible();
  await expect(badge('desk · digest')).toBeVisible();
  await expectNoPluginShortcuts(page);
  await openSettings(page);
  await settings.getByRole('tab', { name: 'Model Context (1)', exact: true }).click();
  await expect(card('reports')).toHaveCount(0);
  await close();
  await badge('notes').click();
  await expect(badge('notes')).toHaveCount(0);
  await expect(badge('desk · digest')).toBeVisible();
  await send(3);
  expect(JSON.stringify(requests[2].tools)).not.toContain(notesEndpoint);

  await badge('desk').click();
  await expect(badge('desk · digest')).toHaveCount(0);
  await (await pluginToggle()).click();
  for (const name of ['desk', 'desk · digest', 'reports', 'notes']) await expect(badge(name)).toBeVisible();

  await badge('desk · digest').click();
  await expect(badge('desk')).toBeVisible();
  await expect(badge('reports')).toBeVisible();
  await badge('desk').click();
  for (const name of ['desk', 'desk · digest', 'reports', 'notes']) await expect(badge(name)).toHaveCount(0);
});

test('Plugin MCP discovers on enable, uses model-safe aliases, and keeps credentials out of exports', async ({ page, baseURL }) => {
  const seen: { name: string; method: string; params?: unknown; credential?: string; tenant?: string }[] = [];
  for (const name of ['anonymous', 'private', 'offline']) await page.route(`**/plugin-mcp-fixture/${name}`, async route => {
    const request = route.request();
    const rpc = request.method() === 'POST' ? request.postDataJSON() : undefined;
    seen.push({ name, method: rpc?.method ?? request.method(), params: rpc?.params,
      credential: request.headers().authorization, tenant: request.headers()['x-tenant'] });
    if (name === 'offline') return route.fulfill({ status: 503 });
    return legacyMcp(route, name === 'private' ? 'Bearer supplied-in-chat' : undefined);
  });
  const model = 'openai/gpt-4.1-mini';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, type: 'language', name: 'Report fixture model' }] } }));
  const toolCallId = 'plugin-report-call', input = { report: 'quarterly' };
  const answer = 'Report lookup complete.';
  let alias: string | undefined;
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    const reply = (frames: object[]) => route.fulfill({
      headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
    });
    expect(body.model).toBe(model);
    if (!alias) {
      const names: string[] = body.tools.map((tool: { name: string }) => tool.name);
      expect(names.toSorted()).toEqual([`${reportToolName}_anonymous`, `${reportToolName}_private`]);
      alias = `${reportToolName}_anonymous`;
      return reply([{ type: 'start', messageId: 'plugin-answer' }, { type: 'start-step' },
        { type: 'tool-input-available', toolCallId, toolName: alias, input, dynamic: true, providerExecuted: false },
        { type: 'tool-approval-request', toolCallId, approvalId: 'plugin-report-approval', signature: 'fixture-signature' },
        { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' }]);
    }
    const result = body.messages.flatMap((message: { parts: { toolCallId?: string }[] }) => message.parts)
      .find((part: { toolCallId?: string }) => part.toolCallId === toolCallId);
    expect(result).toMatchObject({ toolName: alias, output: reportResult });
    return reply([{ type: 'start-step' }, { type: 'text-start', id: 'report-answer' },
      { type: 'text-delta', id: 'report-answer', delta: answer }, { type: 'text-end', id: 'report-answer' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'stop' }]);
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
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const general = page.getByRole('dialog', { name: 'Settings', exact: true });
  await general.getByRole('tab', { name: 'API keys', exact: true }).click();
  const keys = general.getByRole('tabpanel', { name: 'API keys', exact: true });
  await keys.getByRole('button', { name: 'Add API key', exact: true }).click();
  await selectKeyProvider(keys, 'OpenAI');
  await keys.getByLabel('API key', { exact: true }).fill('plugin-fixture-key');
  await keys.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(keys.getByRole('status')).toHaveText('Provider key saved.');
  await general.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('option', { name: /Report fixture model/ }).click();
  const toggle = await openComposerPlugin(page, 'reports-bundle');
  await expect(toggle).toBeVisible();
  expect(seen).toHaveLength(0);
  await toggle.click();
  await expect.poll(() => seen.some(entry => entry.name === 'anonymous' && entry.method === 'tools/list')).toBe(true);
  await expect(page.getByText('private requires credentials.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add credentials', exact: true })).toHaveCount(1);
  await page.getByText('MCP connection diagnostics', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Retry connection', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add credentials', exact: true }).click();
  await page.getByLabel('Header value').fill('Bearer supplied-in-chat');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect.poll(() => seen.some(entry => entry.name === 'private' && entry.method === 'tools/list')).toBe(true);
  expect(seen.filter(entry => entry.credential).every(entry => entry.name === 'private')).toBe(true);
  expect(seen.filter(entry => entry.name === 'anonymous').every(entry => entry.tenant === '${PLUGIN_ROOT}')).toBe(true);
  await expect(page.getByRole('button', { name: 'Add credentials', exact: true })).toHaveCount(0);
  const settings = await openSettings(page);
  await settings.getByRole('tab', { name: 'Configuration', exact: true }).click();
  for (const source of ['anonymous', 'private'])
    await expect(settings.getByRole('rowheader', { name: `${reportToolName} ${source}`, exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Close chat settings' }).click();
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  await expect(context.getByRole('tab', { name: 'Tools (2)', exact: true })).toBeVisible();
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Look up the quarterly report');
  await composer.press('Enter');
  const approval = page.getByRole('dialog', { name: 'Tool', exact: true });
  await expect(approval).toContainText('quarterly');
  const calls = () => seen.filter(entry => entry.method === 'tools/call');
  expect(calls()).toHaveLength(0);
  await approval.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
  expect(calls().map(call => call.params)).toMatchObject([{ name: reportToolName, arguments: input }]);

  await page.getByRole('button', { name: 'Remove reports-bundle', exact: true }).click();
  await page.goto('/plugins');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download ZIP' }).click();
  const bytes = await readFile((await (await download).path())!);
  const imported = await importPluginZip(new Blob([new Uint8Array(bytes)]));
  expect(await imported.files.find(file => file.path === 'mcp.json')!.data.text()).not.toContain('supplied-in-chat');
});
