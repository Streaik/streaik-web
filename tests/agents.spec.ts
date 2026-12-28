import { expect, test } from '@playwright/test';
import type { Locator, Page, Route } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { appAgents } from '../samples/shared/appAgents';
import { exportSkillZip } from '../packages/chat/src/skillBundles';
import { faviconEndpoint, iconResponse, openAiFavicon } from './icon-fixtures';
import { selectKeyProvider } from './provider-key-picker';
import { selectDropdown, selectTheme } from './settings-dropdown';

test.beforeEach(async ({ page }) => {
  await page.route(faviconEndpoint, route => route.fulfill(iconResponse));
});

const agents = (page: Page) => page.getByRole('button', { name: 'Agents', exact: true });
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true });
const actions = (page: Page, name: string) => card(page, name).getByRole('button', { name: `More actions for ${name}`, exact: true });
const welcome = 'WelcomeMessageAgent';
const baseDescription = 'Creates short welcome messages.';

async function settings(page: Page, tab = 'Agents') {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: tab, exact: true }).click();
  return dialog;
}

async function create(page: Page, name: string) {
  const add = page.getByRole('banner').getByRole('button', { name: 'Add agent', exact: true });
  await expect(add).toHaveText('');
  await add.click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByLabel('Name', { exact: true }).fill(name);
  await editor.getByLabel('Description', { exact: true }).fill('A local definition.');
  await editor.getByLabel('Instructions', { exact: true }).fill('Write something helpful.');
  return editor;
}

test('agent Structure is stored by value, survives library deletion, and can be cleared', async ({ page }) => {
  const name = 'Structured agent';
  const format = { type: 'json_schema', name: 'answer', description: 'An answer', strict: true,
    schema: { type: 'object', additionalProperties: false, properties: { answer: { type: 'string' } }, required: ['answer'] } };
  await page.goto('/structure');
  const add = page.getByRole('button', { name: 'Add structure', exact: true });
  await expect(add).toBeEnabled();
  await add.press('Enter');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
  await (await chooser).setFiles({ name: 'answer.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(format)) });
  const item = card(page, format.name);
  await expect(item).toBeVisible();

  await page.goto('/agents');
  const editor = await create(page, name);
  const structure = editor.getByRole('combobox', { name: 'Structure', exact: true });
  await expect(editor.getByRole('textbox', { name: 'Input hint', exact: true })).toBeVisible();
  await expect(structure).toHaveValue('');
  await structure.selectOption({ label: format.name });
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).not.toBeVisible();
  const agent = card(page, name);
  async function download() {
    const event = page.waitForEvent('download');
    await agent.getByRole('button', { name: 'Download', exact: true }).click();
    return JSON.parse(await readFile(await (await event).path(), 'utf8'));
  }
  expect((await download()).responseFormat).toEqual(format);

  await page.goto('/structure');
  await item.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(item).toHaveCount(0);
  await page.goto('/agents');
  await agent.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(structure.locator('option:checked')).toHaveText(format.name);
  await structure.selectOption('');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).not.toBeVisible();
  expect(await download()).not.toHaveProperty('responseFormat');
});

test('legacy agent JSON file opens a converted draft and saves canonical tools', async ({ page }) => {
  const archive = { type: 'base64', media_type: 'application/zip', data: 'UEsDBA==' };
  const name = 'Imported fixture';
  const definition = { name, description: 'Imported from JSON.', instructions: 'Summarize reports.',
    mcpServers: { reports: { type: 'http', url: 'https://example.test/mcp' } },
    skills: [{ type: 'skill_reference', skill_id: 'anthropic/report' }], plugins: [archive] };
  await page.goto('/');
  await agents(page).click();
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['New', 'Import']);
  const chooseFile = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
  await (await chooseFile).setFiles({ name: 'agent.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(definition)) });
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue(name);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add agent', exact: true })).toBeFocused();
  await expect(card(page, name)).toBeVisible();
  const saved = await page.evaluate(agentName => Object.entries(localStorage).filter(([key]) => key.startsWith('streaik.agents.v1:'))
    .flatMap(([, value]) => JSON.parse(value).local).find(item => item.definition.name === agentName)?.definition, name);
  expect(saved.tools).toEqual([
    { type: 'mcp', server_label: 'reports', server_url: 'https://example.test/mcp' },
    { type: 'skills', skills: [{ type: 'skill_reference', skill_id: 'anthropic/report' }] },
    { type: 'plugins', plugins: [archive] },
  ]);
  for (const key of ['mcpServers', 'skills', 'plugins']) expect(saved).not.toHaveProperty(key);
});

test('Agents saves dropped JSON immediately, converts legacy tools and reports individual failures', async ({ page }) => {
  const archive = { type: 'base64', media_type: 'application/zip', data: 'UEsDBA==' };
  const legacy = { name: 'Dropped legacy', description: 'From a legacy agent file.', instructions: 'Review reports.',
    model: { id: 'openai/drop-model' }, tags: ['imported'], mcpServers: { reports: { url: 'https://example.test/mcp' } },
    skills: [{ skill_id: 'anthropic/report' }], plugins: [{ data: archive.data }] };
  const canonical = { name: 'Dropped canonical', description: 'From a current agent file.', instructions: 'Review notes.',
    tools: [{ type: 'web_search_preview' }] };
  await page.goto('/');
  await agents(page).click();
  const main = page.getByRole('main', { name: 'Agents', exact: true });
  async function drop(...files: [string, string][]) {
    const dataTransfer = await page.evaluateHandle(entries => {
      const data = new DataTransfer();
      for (const [name, contents] of entries) data.items.add(new File([contents], name, { type: 'application/json' }));
      return data;
    }, files);
    await main.dispatchEvent('dragenter', { dataTransfer });
    await expect(main).toHaveAttribute('data-file-drag', 'true');
    await main.dispatchEvent('dragover', { dataTransfer });
    await main.dispatchEvent('drop', { dataTransfer });
    await expect(main).not.toHaveAttribute('data-file-drag');
    await dataTransfer.dispose();
  }
  await drop(['legacy.json', `\uFEFF${JSON.stringify(legacy)}`]);
  await expect(card(page, legacy.name)).toContainText('Local agent');
  await expect(card(page, legacy.name)).toContainText('imported');
  await expect(card(page, legacy.name)).not.toContainText(legacy.model.id);
  await expect(page.getByRole('dialog', { name: 'Agent', exact: true })).toHaveCount(0);
  const search = page.getByRole('searchbox', { name: 'Search agents' });
  await search.fill(legacy.model.id);
  await expect(card(page, legacy.name)).toBeVisible();
  await search.clear();

  const second = { ...canonical, name: 'Dropped after errors' };
  await drop(['canonical.json', JSON.stringify(canonical)], ['broken.json', '{'],
    ['same-name.json', JSON.stringify({ ...legacy, description: 'Cannot replace the original.' })],
    ['bad-tool.json', JSON.stringify({ ...second, mcpServers: { bad: { url: 'not a URL' } } })], ['after.json', JSON.stringify(second)]);
  await expect(main.getByRole('alert')).toContainText('broken.json');
  await expect(main.getByRole('alert')).toContainText('bad-tool.json');
  await expect(main.getByRole('alert')).toContainText('same-name.json: An agent with this name already exists.');
  await expect(card(page, canonical.name)).toBeVisible();
  await expect(card(page, second.name)).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Agent', exact: true })).toHaveCount(0);

  await page.reload();
  const local = card(page, legacy.name);
  await expect(local).toContainText(legacy.description);
  await expect(card(page, second.name)).toBeVisible();
  const event = page.waitForEvent('download');
  await local.locator('footer').getByRole('button', { name: 'Download', exact: true }).click();
  const download = await event;
  expect(download.suggestedFilename()).toBe(`${legacy.name}.json`);
  expect(JSON.parse(await readFile(await download.path(), 'utf8'))).toEqual({
    name: legacy.name, description: legacy.description, instructions: legacy.instructions, model: legacy.model, tags: legacy.tags,
    tools: [{ type: 'mcp', server_label: 'reports', server_url: 'https://example.test/mcp' },
      { type: 'skills', skills: [{ type: 'skill_reference', skill_id: 'anthropic/report' }] },
      { type: 'plugins', plugins: [archive] }],
  });

  await actions(page, legacy.name).click();
  await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue(`${legacy.name} copy`);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card(page, `${legacy.name} copy`)).toContainText('Local agent');
  await expect(local).toContainText(legacy.description);
});

test('a sample agent downloads its definition without a model label on the card', async ({ page }) => {
  const sample = appAgents.defaults.find(({ definition }) => definition.name === welcome)!.definition;
  await page.goto('/');
  await agents(page).click();
  const item = card(page, welcome);
  await expect(item.locator('.agent-hint')).toHaveCount(0);
  const event = page.waitForEvent('download');
  await item.locator('footer').getByRole('button', { name: 'Download', exact: true }).click();
  const download = await event;
  expect(download.suggestedFilename()).toBe(`${welcome}.json`);
  expect(JSON.parse(await readFile(await download.path(), 'utf8'))).toEqual(sample);
});

test('agent Details shows raw routes and saves or clears transport', async ({ page }) => {
  const name = 'Routed agent';
  await page.goto('/');
  await agents(page).click();
  const editor = await create(page, name);
  const openRoute = async (dialog: Locator) => {
    await dialog.getByRole('tab', { name: 'Details', exact: true }).click();
    return dialog.getByRole('combobox', { name: 'Route', exact: true });
  };
  const route = await openRoute(editor);
  await expect(route).toHaveText('Default');
  await route.click();
  await expect(page.getByRole('option')).toHaveText(['Default', '/v1/responses', '/v1/messages', '/v1/chat/completions']);
  await page.getByRole('option', { name: '/v1/messages', exact: true }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();

  await page.reload();
  await card(page, name).getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Agent', exact: true });
  const reopened = await openRoute(dialog);
  await expect(reopened).toHaveText('/v1/messages');
  await reopened.click();
  await page.getByRole('option', { name: 'Default', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
  const definition = await page.evaluate(name => {
    const key = Object.keys(localStorage).find(key => key.startsWith('streaik.agents.v1:'))!;
    return JSON.parse(localStorage.getItem(key)!).local.find(({ definition }: { definition: { name: string } }) => definition.name === name).definition;
  }, name);
  expect(definition).not.toHaveProperty('transport');
});

test('agent Skills keeps Local copies and Central links separate and saves only on submit', async ({ page }) => {
  const remote = { id: 'openai/skill_notes', name: 'provider-notes', description: 'A Central skill.', default_version: '1', latest_version: '2' };
  const zip = await exportSkillZip({ metadata: { name: remote.name, description: remote.description }, instructions: 'Use the provider template.', files: [] });
  let downloads = 0;
  let rejectDownload = true;
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: 'openai/gpt-6-luna' }] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [remote], has_more: false } }));
  await page.route('**/gateway/v1/skills/openai/skill_notes/versions/2/content', route => {
    downloads++;
    return rejectDownload ? route.fulfill({ status: 500, body: '' }) : zip.arrayBuffer().then(bytes =>
      route.fulfill({ contentType: 'application/zip', body: Buffer.from(bytes) }));
  });
  await page.goto('/');
  await enableOpenAI(page);
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const skillEditor = page.getByRole('dialog', { name: 'Skill', exact: true });
  await skillEditor.getByLabel('Name', { exact: true }).fill('local-notes');
  await skillEditor.getByLabel('Description', { exact: true }).fill('A local skill.');
  await skillEditor.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(skillEditor).toBeHidden();

  await agents(page).click();
  const editor = await create(page, 'Skill Agent');
  const openSkills = async (dialog = editor) => {
    await dialog.getByRole('tab', { name: 'Skills', exact: true }).click();
    const panel = dialog.getByRole('tabpanel', { name: 'Skills', exact: true });
    const list = panel.getByRole('region', { name: 'Skills', exact: true });
    await expect(panel.getByRole('region')).toHaveCount(1);
    return { panel, central: list, local: list };
  };
  const { panel, central, local } = await openSkills();
  const localSkill = local.getByRole('switch', { name: 'local-notes', exact: true });
  const providerSkill = central.getByRole('switch', { name: remote.name, exact: true });
  const search = panel.getByRole('searchbox', { name: 'Search skills', exact: true });
  await expect(panel.getByRole('searchbox')).toHaveCount(1);
  await expect(localSkill).toBeEnabled();
  await expect(providerSkill).toBeEnabled();
  await expect(panel).not.toContainText(/A local skill\.|A Central skill\.|Attach a copy of a skill|Link to a catalog skill/);

  await search.fill(' PROVIDER ');
  await expect(providerSkill).toBeVisible();
  await expect(localSkill).toHaveCount(0);
  await search.press('Enter');
  await expect(editor).toBeVisible();
  await search.fill('local-notes');
  await expect(localSkill).toBeVisible();
  await expect(providerSkill).toHaveCount(0);
  await search.fill('no-match');
  await expect(panel.getByText('No matching skills.', { exact: true })).toHaveCount(1);
  await search.fill('local-notes');
  await localSkill.click();
  await expect(localSkill).toBeChecked();
  await search.fill('provider');
  await expect(localSkill).toBeChecked();
  await providerSkill.check();
  const attachment = central.getByLabel(`Attachment for ${remote.name}`, { exact: true });
  await expect(attachment).toHaveValue('reference');
  await expect(central.getByLabel(`Version for ${remote.name}`, { exact: true })).toHaveValue('latest');
  expect(downloads).toBe(0);
  await attachment.selectOption('inline');
  await expect(panel.getByRole('alert')).toContainText('No selection was changed');
  await expect(attachment).toHaveValue('reference');
  rejectDownload = false;
  await attachment.selectOption('inline');
  await expect(attachment).toHaveValue('inline');
  expect(downloads).toBe(2);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card(page, 'Skill Agent')).toBeVisible();

  await page.reload();
  await expect(card(page, 'Skill Agent')).toBeVisible();
  const dialog = page.getByRole('dialog', { name: 'Agent', exact: true });
  await card(page, 'Skill Agent').getByRole('button', { name: 'Edit', exact: true }).click();
  const reopened = await openSkills(dialog);
  const reopenedLocal = reopened.local.getByRole('switch', { name: 'local-notes', exact: true });
  await expect(reopenedLocal).toBeChecked();
  await expect(reopened.central.getByLabel(`Attachment for ${remote.name}`, { exact: true })).toHaveValue('inline');
  // Local search still works when the BYOK connection is locked after reload.
  await expect(reopened.central.getByText('Connect to a Gateway to browse Central skills.')).toBeVisible();
  const offlineSearch = reopened.panel.getByRole('searchbox', { name: 'Search skills', exact: true });
  await offlineSearch.fill('no-match');
  await reopenedLocal.click();
  await expect(reopenedLocal).toHaveCount(0);
  await offlineSearch.clear();
  await expect(reopenedLocal).not.toBeChecked();
  // Removing the disconnected Central attachment also removes its row.
  const centralSkill = reopened.central.getByRole('switch', { name: remote.name, exact: true });
  await centralSkill.click();
  await expect(centralSkill).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await card(page, 'Skill Agent').getByRole('button', { name: 'Edit', exact: true }).click();
  await openSkills(dialog);
  await expect(reopened.central.getByRole('switch', { name: remote.name, exact: true })).toBeChecked();
  await reopened.central.getByLabel(`Attachment for ${remote.name}`, { exact: true }).selectOption('reference');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  const saved = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith('streaik.agents.v1:'))!;
    const tools = JSON.parse(localStorage.getItem(key)!).local[0].definition.tools as { type: string; skills?: unknown }[];
    return tools.find(tool => tool.type === 'skills')?.skills;
  });
  expect(saved).toEqual([{ type: 'inline', name: 'local-notes', description: 'A local skill.', source: {
    type: 'base64', media_type: 'application/zip', data: expect.any(String),
  } }, { type: 'skill_reference', skill_id: remote.id, version: 'latest' }]);
});

test('agent tool configuration preserves portable fields and auto-attaches only after MCP installation', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: replyModel, name: 'Answer model', type: 'language' }] } }));
  let discoveries = 0;
  await page.route('**/mcp-agent-inventory', route => {
    const { id, method } = route.request().postDataJSON();
    const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    if (method === 'server/discover') {
      discoveries++;
      return reply({ supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
    }
    expect(method).toBe('tools/list');
    return reply({ resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: ['lookup', 'excluded'].map(name => ({ name,
      inputSchema: { type: 'object', properties: {} } })) });
  });
  await page.goto('/');
  const url = new URL('/mcp-agent-inventory', page.url()).href;
  await enableOpenAI(page);
  await agents(page).click();
  const editor = await create(page, 'Inventory helper');
  await editor.getByRole('tab', { name: 'Tools', exact: true }).click();
  const tools = editor.getByRole('tabpanel', { name: 'Tools', exact: true });
  await expect(tools.getByRole('button', { name: 'Add by URL' })).toHaveCount(0);
  await expect(tools.getByRole('heading', { level: 3 }).first()).toHaveText('Date time');
  const clock = tools.getByRole('region', { name: 'Date time', exact: true });
  const clockToggle = clock.getByRole('switch');
  await expect(clockToggle).not.toBeChecked();
  await clockToggle.check();
  await expect(clock.getByRole('combobox', { name: 'Execution', exact: true })).toHaveText('Client');
  await expect(clock.getByRole('combobox', { name: 'Model', exact: true })).toHaveCount(0);
  await clockToggle.uncheck();
  const toolSearch = tools.getByRole('switch', { name: 'Tool search', exact: true });
  const resourceSearch = tools.getByRole('switch', { name: 'Resource search', exact: true });
  await expect(toolSearch).toBeEnabled();
  await resourceSearch.check();
  await resourceSearch.uncheck();
  await toolSearch.check();
  await expect(tools.getByRole('combobox', { name: 'Execution', exact: true })).toHaveText('Default');
  await editor.getByRole('tab', { name: 'Model Context', exact: true }).click();
  const contextPanel = editor.getByRole('tabpanel', { name: 'Model Context', exact: true });
  const addByUrl = contextPanel.getByRole('button', { name: 'Add by URL' });
  await expect(addByUrl).toHaveText('');
  await addByUrl.click();
  const addServer = page.getByRole('dialog', { name: 'Add MCP server', exact: true });
  await addServer.getByLabel('Name', { exact: true }).fill('Inventory');
  await addServer.getByLabel('URL', { exact: true }).fill(url);
  await addServer.getByRole('button', { name: 'Add MCP server' }).click();
  await expect(addServer).toBeHidden();
  const server = contextPanel.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Inventory', exact: true }) });
  await expect(server.getByRole('switch', { name: 'Search', exact: true })).toHaveCount(0);
  await expect(server.getByRole('button', { name: 'Method', exact: true })).toHaveCount(0);
  await expect(server.getByRole('button', { name: 'Allowed', exact: true })).toBeDisabled();
  await expect(server.getByRole('textbox')).toHaveCount(0);
  const configTab = editor.getByRole('tab', { name: 'Configuration', exact: true });
  const configuration = editor.getByRole('tabpanel', { name: 'Configuration', exact: true });
  const serverSearch = configuration.getByRole('switch', { name: 'Search for Inventory', exact: true });
  const serverMethod = configuration.getByRole('button', { name: 'Method for Inventory', exact: true });
  await configTab.click();
  await expect(configuration.getByRole('button', { name: 'Method for lookup', exact: true })).toHaveCount(0);
  await expect(serverSearch).not.toBeChecked();
  await serverSearch.check();
  await expect(serverMethod).toHaveText('');
  await serverMethod.click();
  const methodOptions = configuration.getByRole('listbox', { name: 'Method for Inventory', exact: true });
  const serverDirect = methodOptions.getByRole('option', { name: 'Direct', exact: true });
  const serverCode = methodOptions.getByRole('option', { name: 'Code', exact: true });
  await serverDirect.click();
  await serverCode.click();
  await expect(methodOptions.getByRole('option', { selected: true })).toHaveCount(2);
  await serverDirect.click();
  await serverCode.click();
  await expect(methodOptions.getByRole('option', { selected: true })).toHaveCount(0);
  await expect(serverMethod).toHaveText('');
  await serverCode.click();
  await page.keyboard.press('Escape');
  await expect(serverMethod).toHaveText('Code');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card(page, 'Inventory helper')).toBeVisible();

  const roles = await settings(page);
  await roles.getByRole('combobox', { name: 'Chat', exact: true }).click();
  await page.getByRole('option', { name: 'Inventory helper', exact: true }).click();
  await roles.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const picker = page.getByRole('button', { name: 'Model', exact: true });
  await picker.click();
  await page.getByRole('option', { name: 'Answer model', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Look up inventory');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  expect(discoveries).toBe(0);

  await page.getByRole('button', { name: 'Add to message', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Model Context', exact: true }).press('ArrowRight');
  await page.getByRole('menuitem', { name: 'More…', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Model Context', exact: true });
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL' }).click();
  const install = page.getByRole('dialog', { name: 'Add MCP server' });
  await install.getByLabel('Name', { exact: true }).fill('Authorized Inventory');
  await install.getByLabel('URL', { exact: true }).fill(url);
  await install.getByRole('button', { name: 'Save', exact: true }).click();
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(() => discoveries).toBeGreaterThan(0);

  await agents(page).click();
  const item = card(page, 'Inventory helper');
  const reopened = page.getByRole('dialog', { name: 'Agent', exact: true });
  const openModelContext = async (): Promise<Locator> => {
    await item.getByRole('button', { name: 'Edit', exact: true }).click();
    await reopened.getByRole('tab', { name: 'Model Context', exact: true }).click();
    return reopened.getByRole('tabpanel', { name: 'Model Context', exact: true });
  };
  const reopenedPanel = await openModelContext();
  const footer = reopenedPanel.locator('.mcp-card-footer');
  const connect = footer.getByRole('button', { name: 'Connect Model Context', exact: true });
  await expect(connect).toHaveText('');
  await connect.click();
  const connected = footer.getByRole('button', { name: 'Connected', exact: true });
  await expect(connected).toBeDisabled();
  await expect(connected).toHaveText('');
  await reopenedPanel.getByRole('combobox', { name: 'Execution', exact: true }).click();
  await page.getByRole('option', { name: 'Client', exact: true }).click();
  const selected = reopenedPanel.getByRole('button', { name: 'Allowed', exact: true });
  await expect(selected).toHaveText('All tools');
  await selected.click();
  await expect(reopenedPanel.getByRole('dialog', { name: 'Allowed', exact: true }).getByRole('searchbox')).toBeFocused();
  const options = page.getByRole('listbox', { name: 'Allowed', exact: true });
  await expect(options.getByRole('option')).toHaveText(['All tools', 'No tools', 'excluded', 'lookup']);
  await options.getByRole('option', { name: 'No tools' }).click();
  await expect(selected).toHaveText('No tools');
  await options.getByRole('option', { name: 'All tools' }).click();
  await page.getByRole('option', { name: 'lookup', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(selected).toHaveText('lookup');
  await configTab.click();
  await expect(serverSearch).toBeChecked();
  await expect(serverMethod).toHaveText('Code');
  await configuration.getByRole('switch', { name: 'Search for lookup', exact: true }).uncheck();
  const callers = configuration.getByRole('button', { name: 'Method for lookup', exact: true });
  await expect(callers).toHaveText('Code');
  await callers.click();
  await expect(configuration.getByRole('searchbox')).toHaveCount(0);
  const direct = configuration.getByRole('option', { name: 'Direct', exact: true });
  await direct.click();
  await expect(direct).toHaveAttribute('aria-selected', 'true');
  await configuration.getByRole('option', { name: 'Code', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(callers).toHaveText('Direct');
  await reopened.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(reopened).toBeHidden();
  const saved = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(value => value.startsWith('streaik.agents.v1:'));
    return key ? JSON.parse(localStorage.getItem(key)!).local.find((item: { definition: { name: string } }) => item.definition.name === 'Inventory helper')?.definition : undefined;
  });
  expect(saved).toMatchObject({ tools: [{ type: 'tool_search' },
    { type: 'mcp', server_label: 'Inventory', server_url: url, allowed_tools: ['lookup'], allowed_callers: ['programmatic'], defer_loading: true, execution: 'client' },
    { type: 'function', name: 'lookup', allowed_callers: ['direct'], defer_loading: false }] });
  expect(saved).not.toHaveProperty('mcpServers');

  await openModelContext();
  await expect(selected).toBeDisabled();
  await expect(selected).toHaveText('lookup');
  await reopened.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await picker.click();
  await page.getByRole('option', { name: 'Answer model', exact: true }).click();
  await composer.fill('Look up inventory');

  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    expect(body).not.toHaveProperty('clientToolResultApproval');
    const lookup = body.tools.find((tool: { name: string }) => /lookup$/.test(tool.name));
    expect(lookup).toMatchObject({ name: expect.stringMatching(/lookup$/), allowed_callers: ['direct'], defer_loading: false });
    expect(body.tools.some((tool: { name: string }) => /excluded$/.test(tool.name))).toBe(false);
    return finishText(route, 'Inventory attached');
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Inventory attached', { exact: true })).toBeVisible();
  expect(discoveries).toBeGreaterThan(0);
});

test('agent Model Context saves portable settings and catalog selections only on agent save', async ({ page }) => {
  const endpoint = 'https://inventory.example.test/mcp';
  await page.route('**/test-mcp-registry*', route => route.fulfill({ json: { servers: [{ server: {
    name: 'example/catalog-inventory', title: 'Catalog Inventory', description: 'Find inventory in a catalog.',
    remotes: [{ type: 'streamable-http', url: endpoint, headers: [{ name: 'Authorization', isRequired: true, isSecret: true }] }],
  } }] } }));
  await page.goto('http://localhost:15175/');
  await agents(page).click();
  const editor = await create(page, 'Model Context sample');
  await editor.getByRole('tab', { name: 'Model Context', exact: true }).click();
  const panel = editor.getByRole('tabpanel', { name: 'Model Context', exact: true });
  await expect(panel.getByRole('heading', { name: 'Policy', exact: true })).toHaveCount(0);

  const entryActions = panel.locator('.agent-mcp-actions').getByRole('button');
  await expect(entryActions.first()).toHaveAccessibleName('Add by URL');
  await expect(entryActions.last()).toHaveAccessibleName('Catalog');
  await expect(entryActions).toHaveText(['', '']);
  await entryActions.last().click();
  const catalog = page.getByRole('dialog', { name: 'MCP catalog', exact: true });
  await expect(catalog.getByText('Find inventory in a catalog.', { exact: true })).toBeVisible();
  await catalog.getByRole('button', { name: 'Add Catalog Inventory to agent', exact: true }).click();
  await expect(catalog.getByRole('button', { name: 'Already on this agent', exact: true })).toBeDisabled();
  await catalog.getByRole('button', { name: 'Close', exact: true }).click();
  const server = panel.getByRole('article').filter({ hasText: 'Catalog Inventory' });
  await expect(server.getByText('Find inventory in a catalog.', { exact: true })).toHaveCount(0);
  const namespace = server.getByRole('switch', { name: 'Namespace', exact: true });
  const elicitation = server.getByRole('switch', { name: 'Elicitation', exact: true });
  const execution = server.getByRole('combobox', { name: 'Execution', exact: true });
  const readOnly = server.getByRole('switch', { name: 'Read-only', exact: true });
  const allowed = server.getByRole('button', { name: 'Allowed', exact: true });
  const approval = server.getByRole('combobox', { name: 'Approval', exact: true });
  await expect(execution).toHaveText('Default');
  await expect(readOnly).not.toBeChecked();
  await readOnly.check();
  await execution.click();
  await page.getByRole('option', { name: 'Hosted', exact: true }).click();
  await expect(readOnly).toBeChecked();
  await namespace.check();
  await elicitation.check();
  await expect(allowed).toHaveText('All tools');
  await expect(approval).toHaveText('Default');
  const [namespaceBox, elicitationBox, approvalBox] = await Promise.all([namespace.boundingBox(), elicitation.boundingBox(), approval.boundingBox()]);
  expect(namespaceBox!.y).toBeCloseTo(elicitationBox!.y, 0);
  expect(namespaceBox!.y).toBeGreaterThan(approvalBox!.y + approvalBox!.height);
  await approval.click();
  await page.getByRole('option', { name: 'Always', exact: true }).click();
  const configTab = editor.getByRole('tab', { name: 'Configuration', exact: true });
  const configuration = editor.getByRole('tabpanel', { name: 'Configuration', exact: true });
  const serverSearch = configuration.getByRole('switch', { name: 'Search for Catalog Inventory', exact: true });
  const serverMethod = configuration.getByRole('button', { name: 'Method for Catalog Inventory', exact: true });
  const bulkMethod = configuration.getByRole('button', { name: 'Method for All tools', exact: true });
  await configTab.click();
  await configuration.getByRole('switch', { name: 'Search for All tools', exact: true }).check();
  await expect(serverSearch).toBeChecked();
  await bulkMethod.click();
  await configuration.getByRole('option', { name: 'Direct', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(serverMethod).toHaveText('Direct');
  const saved = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find(value => value.startsWith('streaik.agents.v1:'));
    return key ? JSON.parse(localStorage.getItem(key)!).local[0]?.definition : undefined;
  });
  expect(await saved()).toBeUndefined();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  const item = card(page, 'Model Context sample');
  await expect(item).toBeVisible();
  expect(await saved()).not.toHaveProperty('mcpClient');
  expect(await saved()).toMatchObject({ tools: [{
    type: 'mcp', server_label: 'Catalog Inventory', server_url: endpoint, namespace: true, require_approval: 'always', execution: 'server',
    server_description: 'Find inventory in a catalog.',
    allowed_tools: { read_only: true }, capabilities: { elicitation: { form: {} } }, allowed_callers: ['direct'], defer_loading: true,
  }] });
  expect((await saved()).tools[0]).not.toHaveProperty('headers');

  await item.getByRole('button', { name: 'Edit', exact: true }).click();
  const reopened = page.getByRole('dialog', { name: 'Agent', exact: true });
  await reopened.getByRole('tab', { name: 'Model Context', exact: true }).click();
  const reopenedExecution = reopened.getByRole('combobox', { name: 'Execution', exact: true });
  const reopenedReadOnly = reopened.getByRole('article').filter({ hasText: 'Catalog Inventory' }).getByRole('switch', { name: 'Read-only', exact: true });
  await expect(reopenedExecution).toHaveText('Hosted');
  await expect(reopenedReadOnly).toBeChecked();
  await expect(namespace).toBeChecked();
  await expect(elicitation).toBeChecked();
  await reopenedReadOnly.uncheck();
  await reopenedExecution.click();
  await page.getByRole('option', { name: 'Default', exact: true }).click();
  await expect(reopenedReadOnly).toBeVisible();
  await expect(reopenedReadOnly).not.toBeChecked();
  const reopenedApproval = reopened.getByRole('combobox', { name: 'Approval', exact: true });
  await expect(reopenedApproval).toHaveText('Always');
  await reopenedApproval.click();
  await page.getByRole('option', { name: 'Default', exact: true }).click();
  await configTab.click();
  await expect(serverSearch).toBeChecked();
  await expect(serverMethod).toHaveText('Direct');
  await serverSearch.uncheck();
  await bulkMethod.click();
  await configuration.getByRole('option', { name: 'Direct', exact: true }).click();
  await expect(configuration.getByRole('option', { selected: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(bulkMethod).toHaveText('');
  await expect(serverMethod).toHaveText('');
  await reopened.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(reopened).toBeHidden();
  expect((await saved()).tools[0]).not.toHaveProperty('require_approval');
  expect((await saved()).tools[0]).not.toHaveProperty('execution');
  expect((await saved()).tools[0]).not.toHaveProperty('allowed_tools');
  expect((await saved()).tools[0]).not.toHaveProperty('allowed_callers');
  expect((await saved()).tools[0]).not.toHaveProperty('defer_loading');
});

test('agent Tools cards show per-search Execution only when enabled and omit Default', async ({ page }) => {
  await page.goto('/');
  await agents(page).click();
  const editor = await create(page, 'Search execution sample');
  const openTools = async (dialog: Locator) => {
    await dialog.getByRole('tab', { name: 'Tools', exact: true }).click();
    return dialog.getByRole('tabpanel', { name: 'Tools', exact: true });
  };
  const panel = await openTools(editor);
  const searchTypes = ['Tool search', 'Resource search'];
  for (const [index, title] of searchTypes.entries()) {
    const section = panel.getByRole('region', { name: title, exact: true });
    const header = section.locator('header');
    const toggle = header.getByRole('switch', { name: title, exact: true });
    const execution = section.getByRole('combobox', { name: 'Execution', exact: true });
    await expect(header).toHaveText(title);
    await expect(execution).toHaveCount(0);
    await toggle.check();
    await expect(execution).toHaveText('Default');
    await execution.click();
    await page.getByRole('option', { name: index === 0 ? 'Hosted' : 'Client', exact: true }).click();
  }
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  const savedTools = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find(value => value.startsWith('streaik.agents.v1:'))!;
    return JSON.parse(localStorage.getItem(key)!).local[0].definition.tools;
  });
  expect(await savedTools()).toEqual([{ type: 'tool_search', execution: 'server' }, { type: 'resource_search', execution: 'client' }]);

  await card(page, 'Search execution sample').getByRole('button', { name: 'Edit', exact: true }).click();
  const reopened = page.getByRole('dialog', { name: 'Agent', exact: true });
  const reopenedPanel = await openTools(reopened);
  for (const [index, title] of searchTypes.entries()) {
    const section = reopenedPanel.getByRole('region', { name: title, exact: true });
    const execution = section.getByRole('combobox', { name: 'Execution', exact: true });
    await expect(execution).toHaveText(index === 0 ? 'Hosted' : 'Client');
    await execution.click();
    await page.getByRole('option', { name: 'Default', exact: true }).click();
  }
  await reopened.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await savedTools()).toEqual([{ type: 'tool_search' }, { type: 'resource_search' }]);
});

const textAgentModel = 'openai/gpt-6-luna';
const replyModel = 'openai/gpt-4.1-mini';
const agentTestKey = 'test-agent-openai-key';

async function mockTextAgentModels(page: Page) {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: replyModel, name: 'Answer model', type: 'language' },
    { id: textAgentModel, name: 'Text agent model', type: 'language' },
  ] } }));
}

async function enableOpenAI(page: Page) {
  const keys = await settings(page, 'API keys');
  await keys.getByRole('button', { name: 'Add API key', exact: true }).click();
  await selectKeyProvider(keys, 'OpenAI');
  await keys.getByLabel('API key', { exact: true }).fill(agentTestKey);
  await keys.getByRole('button', { name: 'Save', exact: true }).click();
  await keys.getByRole('button', { name: 'Close', exact: true }).click();
}

test('agent OpenAI Shell skills survive save and reload', async ({ page }) => {
  const name = 'Notes agent';
  const hosted = { id: 'openai/skill_agent_ref', name: 'provider-notes', description: 'Organize notes.' };
  const embedded = { id: 'other/skill_agent_inline', name: 'meeting-notes', description: 'Summarize notes.' };
  const zip = await exportSkillZip({ metadata: embedded, instructions: 'Summarize the meeting.', files: [] });
  const archive = Buffer.from(await zip.arrayBuffer());
  await mockTextAgentModels(page);
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [hosted, embedded], has_more: false } }));
  await page.route(`**/gateway/v1/skills/${embedded.id}/content`, route =>
    route.fulfill({ contentType: 'application/zip', body: archive }));
  await page.goto('/');
  await enableOpenAI(page);
  await agents(page).click();
  const editor = await create(page, name);
  await editor.getByRole('tab', { name: 'Models', exact: true }).click();
  await editor.getByRole('button', { name: 'Add model', exact: true }).click();
  await editor.getByRole('option', { name: /Answer model/ }).click();
  await editor.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  await editor.getByRole('switch', { name: 'Shell', exact: true }).check();
  const picker = editor.getByRole('combobox', { name: 'Shell skills', exact: true });
  await picker.selectOption(hosted.id);
  await expect(editor.getByRole('button', { name: 'Remove skill provider-notes', exact: true })).toBeVisible();
  await picker.selectOption(embedded.id);
  await expect(editor.getByRole('button', { name: 'Remove skill meeting-notes', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();

  await page.reload();
  await card(page, name).getByRole('button', { name: 'Edit', exact: true }).click();
  const saved = page.getByRole('dialog', { name: 'Agent', exact: true });
  await saved.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  await expect(saved.getByRole('switch', { name: 'Shell', exact: true })).toBeChecked();
  await expect(saved.getByRole('button', { name: /^Remove skill (provider-notes|skill_agent_ref)$/ })).toBeVisible();
  await expect(saved.getByRole('button', { name: 'Remove skill meeting-notes', exact: true })).toBeVisible();
});

function finishText(route: Route, text: string, messageId = 'agent-reply') {
  const chunks = [{ type: 'start', messageId }, { type: 'text-start', id: 'text' },
    { type: 'text-delta', id: 'text', delta: text.slice(0, 5) }, { type: 'text-delta', id: 'text', delta: text.slice(5) },
    { type: 'text-end', id: 'text' }, { type: 'finish', finishReason: 'stop' }];
  return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
    body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' });
}

test('ordinary chat inherits app-agent defaults and keeps explicit settings off after reload', async ({ page }) => {
  await mockTextAgentModels(page);
  const requests: { model: string; tools?: { name: string }[]; providerMetadata?: { openai?: Record<string, unknown> } }[] = [];
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    const input = body.messages.at(-1);
    const turn = /^Defaults check (\d+)$/.exec(input?.parts?.[0]?.text ?? '')?.[1];
    if (input?.id !== 'streaik-app-agent-input' && turn) {
      requests[Number(turn) - 1] = body;
      return finishText(route, `Defaults reply ${turn}`, `defaults-${turn}`);
    }
    return finishText(route, 'Welcome and title');
  });
  await page.goto('/');
  await enableOpenAI(page);
  const badge = page.getByRole('button', { name: 'Remove Date time', exact: true });
  const send = async (turn: number) => {
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Defaults check ${turn}`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText(`Defaults reply ${turn}`, { exact: true })).toBeVisible();
  };
  await expect(badge).toBeVisible();
  await send(1);
  expect(requests[0]).toMatchObject({ model: textAgentModel, providerMetadata: { openai: { prompt_cache_options: { mode: 'implicit', ttl: '30m' } } } });
  expect(requests[0].tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'get_current_date_time' })]));

  await badge.click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  const caching = dialog.getByRole('switch', { name: 'Prompt caching', exact: true });
  await expect(caching).toBeChecked();
  await caching.uncheck();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await page.reload();
  await enableOpenAI(page);
  await expect(badge).toHaveCount(0);
  await send(2);
  expect(requests[1].tools?.some(({ name }) => name === 'get_current_date_time')).toBeFalsy();
  expect(requests[1].providerMetadata?.openai?.prompt_cache_options).toBeUndefined();
});

test('welcome app agent shows a skeleton and falls back to Welcome on failure or when disabled', async ({ page }) => {
  await mockTextAgentModels(page);
  const welcomeText = 'Welcome to Streak! Ready to chat?';
  const greeting = Promise.withResolvers<void>();
  let requests = 0;
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON();
    expect(body.model).toBe(textAgentModel);
    expect(body.tools).toBeUndefined();
    expect(await route.request().headerValue('x-openai-key')).toBe(agentTestKey);
    expect(body.messages.map(({ role }: { role: string }) => role)).toEqual(['system', 'user']);
    expect(body.messages[0].parts[0].text).toContain(appAgents.defaults.find(({ id }) => id === 'welcome-message')!.definition.instructions);
    if (++requests === 1) {
      await greeting.promise;
      await finishText(route, welcomeText);
    } else await route.fulfill({ status: 503 });
  });

  const fallback = page.getByRole('heading', { name: 'Welcome', exact: true });
  const newChat = page.getByRole('button', { name: 'New chat', exact: true });
  const checkHeadingGap = async () => {
    const dock = page.locator('.chat-main[data-empty=true] > .chat-dock');
    const [heading, next, prompt, actions] = await Promise.all([
      dock.getByRole('heading', { level: 1 }).boundingBox(),
      dock.locator('.chat-composer-meta, .chat-composer > textarea').first().boundingBox(),
      dock.getByRole('textbox', { name: 'Message', exact: true }).boundingBox(),
      dock.locator('.chat-composer-actions').boundingBox(),
    ]);
    const headingGap = next!.y - heading!.y - heading!.height;
    const toolbarGap = actions!.y - prompt!.y - prompt!.height;
    expect(Math.abs(headingGap - toolbarGap * 1.5)).toBeLessThan(1);
  };
  await page.goto('/');
  await expect(fallback).toBeVisible();
  await enableOpenAI(page);
  let placeholder: { width: number; height: number };
  try {
    await expect.poll(() => requests).toBe(1);
    const loading = page.getByRole('heading', { name: 'Loading welcome message…' });
    await expect(loading).toHaveAttribute('aria-busy', 'true');
    const skeleton = loading.locator('.chat-welcome-skeleton');
    await expect(skeleton).toBeVisible();
    await checkHeadingGap();
    placeholder = (await skeleton.boundingBox())!;
    const barHeightInEm = await skeleton.evaluate(el => parseFloat(getComputedStyle(el, '::before').height) / parseFloat(getComputedStyle(el).fontSize));
    expect(barHeightInEm).toBeCloseTo(0.9, 2);

    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 360, height: viewport.height });
    const narrowWidth = (await skeleton.boundingBox())!.width;
    expect(narrowWidth).toBeLessThan(placeholder.width);
    expect(narrowWidth).toBeLessThanOrEqual((await loading.boundingBox())!.width * 0.8 + 1);
    await checkHeadingGap();
    await page.setViewportSize(viewport);
  } finally { greeting.resolve(); }
  const heading = page.getByRole('heading', { name: welcomeText, exact: true });
  await expect(heading).toBeVisible();
  await checkHeadingGap();
  expect(placeholder.height).toBeCloseTo((await heading.boundingBox())!.height, 0);
  const textWidth = await heading.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().width;
  });
  expect(placeholder.width).toBeGreaterThan(textWidth * 0.6);

  await newChat.click();
  await expect.poll(() => requests).toBe(2);
  await expect(fallback).toBeVisible();
  await checkHeadingGap();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const dialog = await settings(page);
  await dialog.getByRole('combobox', { name: 'Welcome message', exact: true }).click();
  await dialog.getByRole('option', { name: 'None', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await newChat.click();
  await expect(fallback).toBeVisible();
  expect(requests).toBe(2);
});

test('conversation name uses the requested language and saves without losing later replies or pinning', async ({ page }) => {
  await mockTextAgentModels(page);
  const title = Promise.withResolvers<void>();
  const first = 'What should I see in Utrecht?';
  const second = 'Which places are free?';
  const generated = 'Bezienswaardigheden in Utrecht';
  let titles = 0;
  let replies = 0;
  await page.route('**/gateway/api/chat', async route => {
    const { model, messages, tools } = route.request().postDataJSON();
    if (model === textAgentModel) {
      if (messages[1].parts[0].text === 'Welcome the user to the app.') return finishText(route, 'Welcome to Streak');
      titles++;
      expect(tools).toBeUndefined();
      expect(messages).toEqual([
        { id: 'streaik-request-context', role: 'system', parts: [
          { type: 'text', text: expect.stringContaining('Name the conversation') },
          { type: 'text', text: expect.stringContaining('systemInformation') },
          { type: 'text', text: expect.stringContaining('"preferredLanguage":"nl"') },
        ] },
        { id: 'streaik-app-agent-input', role: 'user', parts: [{ type: 'text', text: first }] },
      ]);
      await title.promise;
      return finishText(route, `“${generated}”`);
    }
    expect(model).toBe(replyModel);
    expect(messages.slice(1).map(({ role }: { role: string }) => role)).toEqual(replies ? ['user', 'assistant', 'user'] : ['user']);
    expect(JSON.stringify(messages)).not.toContain('streaik-app-agent-input');
    return finishText(route, `Chat answer ${++replies}`, `chat-reply-${replies}`);
  });

  await page.goto('/');
  await enableOpenAI(page);
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('option', { name: 'Text agent model', exact: true }).click();
  await page.getByRole('option', { name: 'Answer model', exact: true }).click();
  await page.keyboard.press('Escape');
  const general = await settings(page, 'General');
  await selectDropdown(page, general.getByRole('combobox', { name: 'Language' }), 'Nederlands');
  await page.getByRole('dialog').getByRole('button', { name: 'Sluiten', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Bericht', exact: true });
  try {
    await composer.fill(first);
    await composer.press('Enter');
    await expect(page.getByText('Chat answer 1')).toBeVisible();
    await expect.poll(() => titles).toBe(1);
    await page.getByRole('button', { name: 'Navigatie in- of uitklappen' }).click();
    await page.getByRole('button', { name: `Meer acties voor ${first}` }).press('ArrowDown');
    await page.getByRole('menuitem', { name: 'Vastzetten', exact: true }).click();
    await composer.fill(second);
    await composer.press('Enter');
    await expect(page.getByText('Chat answer 2')).toBeVisible();
  } finally { title.resolve(); }

  const pinned = page.getByRole('list', { name: 'Vastgezet' }).getByRole('button', { name: generated, exact: true });
  await expect(pinned).toBeVisible();
  await expect(page.getByRole('main').getByText(generated, { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Chat answer 1')).toBeVisible();
  await expect(page.getByText('Chat answer 2')).toBeVisible();
  await page.getByRole('button', { name: 'Navigatie in- of uitklappen' }).click();
  await expect(pinned).toBeVisible();
  expect(titles).toBe(1);
});

test('browser-only agent creation, search, deletion and assignments', async ({ page }) => {
  const network: string[] = [];
  page.on('request', (request) => { if (new URL(request.url()).pathname.startsWith('/gateway/')) network.push(request.url()); });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Agents', exact: true })).toBeVisible();
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Keep this unsent draft');
  await agents(page).click();
  await expect(page.getByRole('heading', { name: 'Agents', level: 1, exact: true })).toBeVisible();
  await expect(page.getByText('Manage agent definitions in this browser. Agent chat is not available yet.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('button', { name: 'Add agent', exact: true })).toHaveCount(0);
  await expect(card(page, welcome)).toContainText('Sample agent');
  const editor = await create(page, 'My agent');
  await editor.getByRole('tab', { name: 'Models', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Add model', exact: true })).toBeDisabled();
  await editor.getByRole('tab', { name: 'General', exact: true }).click();
  await editor.getByLabel('Description', { exact: true }).fill(' ');
  await editor.getByRole('tab', { name: 'Details' }).click();
  await editor.getByLabel('Owner').fill('Local owner');
  await editor.getByLabel('Tag', { exact: true }).fill('offline-tag');
  await editor.getByLabel('Tag', { exact: true }).press('Enter');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor.getByRole('alert')).toHaveText('Name, description, and instructions are required.');
  await expect(editor.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
  await editor.getByLabel('Description', { exact: true }).fill('A local definition.');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  const search = page.getByRole('searchbox', { name: 'Search agents' });
  const tabs = page.getByRole('tablist', { name: 'Agent sources' });
  const searchBox = (await search.boundingBox())!;
  expect((await tabs.boundingBox())!.y - (searchBox.y + searchBox.height)).toBeGreaterThan(0);
  await search.fill('TAG defin');
  await expect(card(page, 'My agent')).toBeVisible();
  await expect(card(page, welcome)).toHaveCount(0);
  await search.fill('something helpful');
  await expect(page.getByText('No matching agents.')).toBeVisible();
  await search.clear();
  await expect(card(page, welcome)).toBeVisible();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(draft).toHaveValue('');
  const dialog = await settings(page);
  const panel = dialog.getByRole('tabpanel', { name: 'Agents', exact: true });
  await expect(panel.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
  await expect(panel.getByText('Choose an agent for each role', { exact: false })).toHaveCount(0);
  const select = dialog.getByRole('combobox', { name: 'Welcome message', exact: true });
  await expect(select).toHaveText(welcome);
  await select.click();
  await expect(dialog.getByRole('option', { name: 'Use sample default', exact: false })).toHaveCount(0);
  await dialog.getByRole('option', { name: 'My agent', exact: true }).click();

  await page.reload();
  await agents(page).click();
  const local = card(page, 'My agent');
  await expect(local).toContainText('offline-tag');
  await expect(local.locator('.catalog-mark')).toHaveText('MY');
  const header = local.locator('header');
  const footer = local.locator('footer');
  await expect(header.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(header.getByRole('button', { name: 'More actions for My agent', exact: true })).toBeVisible();
  await expect(footer.getByRole('button', { name: 'Favorite My agent', exact: true })).toBeVisible();
  const editButton = footer.getByRole('button', { name: 'Edit', exact: true });
  await expect(editButton).toHaveText('');
  await editButton.click();
  const edit = page.getByRole('dialog', { name: 'Agent', exact: true });
  await edit.getByRole('tab', { name: 'Details' }).click();
  await expect(edit.getByLabel('Owner')).toHaveValue('Local owner');
  await expect(edit.getByRole('button', { name: 'Remove tag offline-tag' })).toBeVisible();
  await edit.getByRole('button', { name: 'Remove tag offline-tag' }).click();
  await page.keyboard.press('Escape');
  await expect(editButton).toBeFocused();
  await expect(local).toContainText('offline-tag');
  await expect(local.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  await search.fill('offline-tag');
  await actions(page, 'My agent').click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete agent' }).getByRole('button', { name: 'Delete agent', exact: true }).click();
  await expect(local).toHaveCount(0);
  await expect(page.getByText('No matching agents.')).toBeVisible();
  await expect(search).toBeFocused();
  await settings(page);
  await expect(select).toHaveText('Unavailable agent');
  expect(network).toEqual([]);
});

test('legacy selector settings load under SelectAgent and migrate on the next save', async ({ page }) => {
  const selector = appAgents.defaults.find(({ id }) => id === 'select-agent')!;
  const override = { ...selector.definition, name: 'SelectFavoriteAgent', description: 'My selector override.' };
  const saved = { version: 1, local: [], overrides: [{ id: 'select-favorite', definition: override }],
    assignments: { 'select-favorite': 'sample:select-favorite', 'conversation-name': 'sample:select-favorite' } };
  await page.addInitScript(raw => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik.agents.v1:${scope}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, raw);
  }, JSON.stringify(saved));
  const read = () => page.evaluate(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    return JSON.parse(localStorage.getItem(`streaik.agents.v1:${scope}`)!);
  });

  await page.goto('/');
  await agents(page).click();
  await expect(card(page, 'SelectAgent')).toContainText(override.description);
  const dialog = await settings(page);
  await expect(dialog.getByRole('combobox', { name: 'Select an agent', exact: true })).toHaveText('SelectAgent');
  await expect(dialog.getByRole('combobox', { name: 'Conversation name', exact: true })).toHaveText('SelectAgent');
  expect(await read()).toEqual(saved);

  await dialog.getByRole('combobox', { name: 'Explain a tool call', exact: true }).click();
  await dialog.getByRole('option', { name: 'None', exact: true }).click();
  expect(await read()).toEqual({ ...saved, overrides: [{ id: 'select-agent', definition: override }],
    assignments: { 'select-agent': 'sample:select-agent', 'conversation-name': 'sample:select-agent', 'explain-tool-call': null } });
});

test('a sample can be duplicated from the keyboard-accessible card menu', async ({ page }) => {
  await page.goto('/');
  await agents(page).click();
  const trigger = actions(page, welcome);
  await expect(card(page, welcome).locator('header').getByRole('button', { name: `More actions for ${welcome}`, exact: true })).toHaveText('');
  await expect(trigger.locator('svg.lucide-ellipsis-vertical')).toBeVisible();
  await expect(card(page, welcome).getByRole('button', { name: 'Duplicate', exact: true })).toHaveCount(0);
  await trigger.press('ArrowDown');
  const menu = page.getByRole('menu');
  const duplicate = menu.getByRole('menuitem', { name: 'Duplicate', exact: true });
  await expect(duplicate).toBeFocused();
  await expect(menu.getByRole('menuitem')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue(`${welcome} copy`);
  const closeHint = editor.getByRole('tooltip', { name: 'Close', exact: true });
  await expect(closeHint).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(closeHint).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});

test('catalog-backed models and Realtime settings persist without starting audio sessions', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (request) => { if (new URL(request.url()).pathname.startsWith('/gateway/')) calls.push(request.method()); });
  const catalog = [
    { id: 'openai/chat-example', name: 'Answer model', type: 'language' },
    { id: 'anthropic/router', name: 'Decision router', type: 'decision' },
    { id: 'openai/live-transcribe', name: 'Live transcription', type: 'transcription', tags: ['real-time'] },
    { id: 'openai/batch-transcribe', name: 'Batch transcription', type: 'transcription' },
    { id: 'openai/example-tts', name: 'Voice model', type: 'speech' },
    { id: 'openai/example-live-audio', name: 'Generic audio', type: 'audio', tags: ['realtime'] },
  ];
  let available = true;
  await page.route('**/gateway/v1/models', (route) => route.fulfill({ json: { data: available ? catalog : [] } }));
  await page.goto('/');
  await enableOpenAI(page);
  await agents(page).click();

  const editor = await create(page, 'Audio agent');
  await editor.getByLabel('Argument hint').fill('Describe the result');
  await editor.getByRole('tab', { name: 'Models', exact: true }).click();
  const addModel = editor.getByRole('button', { name: 'Add model', exact: true });
  await addModel.click();
  await expect(editor.getByRole('option')).toHaveCount(4);
  await expect(editor.getByRole('option', { name: /Live transcription/ })).toBeVisible();
  await expect(editor.getByRole('option', { name: /Batch transcription/ })).toBeVisible();
  await editor.getByRole('option', { name: /Answer model/ }).click();
  await addModel.click();
  await editor.getByRole('option', { name: /Decision router/ }).click();
  await editor.getByRole('button', { name: 'Move anthropic/router up' }).click();
  const realtime = editor.getByRole('tab', { name: 'Realtime', exact: true });
  await realtime.click();
  await expect(editor.getByText(/Configure audio models/)).toHaveCount(0);
  const transcription = editor.getByRole('button', { name: 'Transcription model', exact: true });
  await transcription.click();
  await expect(editor.getByRole('option')).toHaveText(['None', 'Live transcription (openai/live-transcribe)']);
  await editor.getByRole('option', { name: /Live transcription/ }).click();
  await editor.getByRole('button', { name: 'Speech model', exact: true }).click();
  await expect(editor.getByRole('option')).toHaveText(['None', 'Voice model (openai/example-tts)']);
  await editor.getByRole('option', { name: /Voice model/ }).click();
  await editor.getByLabel('Voice', { exact: true }).fill('alloy');
  await editor.getByLabel('Speech instructions').fill('Speak clearly.');
  await editor.getByLabel('Language', { exact: true }).fill('en');
  const speed = editor.getByRole('spinbutton', { name: 'Speed', exact: true });
  await speed.fill('-1');
  await expect(editor.getByLabel('Sample rate (Hz)')).toBeDisabled();
  await editor.getByLabel('Audio format', { exact: true }).fill('audio/pcm');
  await editor.getByLabel('Sample rate (Hz)').fill('24000');
  await editor.getByRole('tab', { name: 'Details', exact: true }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(realtime).toHaveAttribute('aria-selected', 'true');
  await expect(editor.getByRole('alert')).toHaveText('Speech speed must be a positive number.');
  await speed.fill('1.15');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  const local = card(page, 'Audio agent');
  await expect(local.locator('.catalog-mark img')).toHaveAttribute('src', openAiFavicon);

  available = false;
  await page.reload();
  await agents(page).click();
  await local.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Agent', exact: true });
  await expect(edit.getByLabel('Argument hint')).toHaveValue('Describe the result');
  await edit.getByRole('tab', { name: 'Models', exact: true }).click();
  await expect(edit.getByRole('listitem')).toHaveText([/anthropic\/router/, /openai\/chat-example/]);
  await edit.getByRole('tab', { name: 'Realtime' }).click();
  await expect(edit.getByRole('button', { name: 'Transcription model' })).toContainText('openai/live-transcribe (saved, unavailable)');
  await expect(edit.getByRole('button', { name: 'Speech model' })).toContainText('openai/example-tts (saved, unavailable)');
  await expect(edit.getByRole('spinbutton', { name: 'Speed', exact: true })).toHaveValue('1.15');
  for (const [label, value] of [['Voice', 'alloy'], ['Speech instructions', 'Speak clearly.'], ['Language', 'en'],
    ['Audio format', 'audio/pcm'], ['Sample rate (Hz)', '24000']]) await expect(edit.getByLabel(label, { exact: true })).toHaveValue(value);
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every((method) => method === 'GET')).toBe(true);
});

test('Agents share provider forms and use the selected model’s saved native settings', async ({ page }) => {
  const alternate = 'openai/example-alternate';
  const cerebras = 'cerebras/gpt-oss-120b';
  const together = 'together/openai/gpt-oss-20b';
  const agentName = 'Configured text agent';
  const unknownOption = { values: [0, false, null] };
  const models = [
    { id: textAgentModel, providerMetadata: { service_tier: 'flex' } },
    { id: alternate, providerMetadata: { service_tier: 'default', future_field: unknownOption } },
    { id: cerebras, providerMetadata: { reasoning_effort: 'high', seed: 0 } },
    { id: together, providerMetadata: { reasoning_effort: 'low' } },
  ];
  await page.addInitScript(({ agentName, models }) => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik.agents.v1:${scope}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, overrides: [], local: [{
      id: 'configured', definition: { name: agentName, description: 'Portable native settings.', instructions: 'Write short text.', models },
    }], assignments: { 'welcome-message': 'local:configured', 'conversation-name': 'local:configured' } }));
  }, { agentName, models });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: replyModel, name: 'Answer model', type: 'language' },
    { id: textAgentModel, name: 'Text agent model', type: 'language' },
    { id: alternate, name: 'Alternate model', type: 'language' },
  ] } }));
  const requests: { model: string; textAgent: boolean; welcome: boolean; metadata: unknown; beta: string | null }[] = [];
  await page.route('**/gateway/api/chat', async route => {
    const { model, messages, providerMetadata } = route.request().postDataJSON();
    const textAgent = messages[1]?.id === 'streaik-app-agent-input';
    const welcome = textAgent && messages[1].parts[0].text === 'Welcome the user to the app.';
    const beta = await route.request().headerValue('openai-beta');
    requests.push({ model, textAgent, welcome, metadata: providerMetadata, beta });
    return finishText(route, welcome ? 'Welcome to Streak' : textAgent ? 'Configured title' : 'Regular chat response');
  });

  await page.goto('/');
  await enableOpenAI(page);
  await expect.poll(() => requests.find(request => request.welcome)).toMatchObject({
    model: textAgentModel, metadata: { openai: { service_tier: 'flex' } },
  });
  await agents(page).click();
  const openEditor = () => card(page, agentName).getByRole('button', { name: 'Edit', exact: true }).click();
  await openEditor();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  const tab = (name: string) => editor.getByRole('tab', { name, exact: true });
  const modelTabs = editor.getByRole('tablist', { name: 'Models', exact: true });
  const firstModelLabel = textAgentModel.slice('openai/'.length);
  const alternateLabel = alternate.slice('openai/'.length);
  const tier = editor.getByRole('combobox', { name: 'Service tier', exact: true });
  await tab('OpenAI').click();
  await expect(modelTabs).toHaveAttribute('aria-orientation', 'vertical');
  await expect(modelTabs.getByRole('tab')).toHaveText(['All', firstModelLabel, alternateLabel]);
  await expect(tab('All')).toHaveAttribute('aria-selected', 'true');
  await expect(editor.getByRole('combobox', { name: 'Model', exact: true })).toHaveCount(0);
  await expect(tier).toHaveValue('');
  await expect(editor.getByText(/Add ordered native context management rules/)).toHaveCount(0);
  await tier.selectOption('scale');
  await tab('All').press('ArrowDown');
  await expect(tab(firstModelLabel)).toBeFocused();
  await expect(tab(firstModelLabel)).toHaveAttribute('aria-selected', 'true');
  await expect(tier).toHaveValue('scale');
  await tab(firstModelLabel).press('End');
  await expect(tab(alternateLabel)).toBeFocused();
  await expect(tier).toHaveValue('scale');
  await tier.selectOption('priority');
  await editor.getByRole('button', { name: 'Add compaction rule' }).click();
  await editor.getByRole('spinbutton', { name: 'Compaction threshold' }).fill('4096');
  await editor.getByRole('switch', { name: 'Multi-agent' }).check();
  await tab(alternateLabel).press('Home');
  await expect(tab('All')).toBeFocused();
  await expect(tier).toHaveValue('');
  await tab('All').press('ArrowUp');
  await expect(tab(alternateLabel)).toBeFocused();

  await tab('Cerebras').click();
  await expect(modelTabs).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Reasoning effort' })).toHaveValue('high');
  await expect(editor.getByRole('spinbutton', { name: 'Seed', exact: true })).toHaveValue('0');
  await tab('Together AI').click();
  await expect(editor.getByRole('combobox', { name: 'Reasoning effort' })).toHaveValue('low');
  await tab('Models').click();
  await editor.getByRole('button', { name: `Remove model ${together}` }).click();
  await expect(tab('Together AI')).toHaveCount(0);
  await tab('Models').click();
  await editor.getByRole('button', { name: `Move ${alternate} up` }).click();
  await tab('OpenAI').click();
  await expect(modelTabs.getByRole('tab')).toHaveText(['All', alternateLabel, firstModelLabel]);
  await expect(tier).toHaveValue('priority');
  await tab(firstModelLabel).click();
  await expect(tier).toHaveValue('scale');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();

  const native = { openai: {
    service_tier: 'priority', future_field: unknownOption,
    context_management: [{ type: 'compaction', compact_threshold: 4096 }],
    multi_agent: { enabled: true, max_concurrent_subagents: 3 },
  } };
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect.poll(() => requests.findLast(request => request.welcome)).toMatchObject({
    model: alternate, metadata: native, beta: 'responses_multi_agent=v1',
  });
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('A normal chat message');
  await composer.press('Enter');
  await expect(page.getByText('Regular chat response', { exact: true })).toBeVisible();
  await expect.poll(() => requests.find(request => request.textAgent && !request.welcome)).toMatchObject({
    model: alternate, metadata: native, beta: 'responses_multi_agent=v1',
  });
  // Regular chat uses the assigned Chat agent's defaults, not the auxiliary text agent's model options.
  expect(requests.find(request => !request.textAgent)?.metadata).toEqual({ openai: {
    include: ['reasoning.encrypted_content'], prompt_cache_options: { mode: 'implicit', ttl: '30m' },
  } });

  await page.reload();
  await agents(page).click();
  await openEditor();
  await tab('OpenAI').click();
  await expect(tab('All')).toHaveAttribute('aria-selected', 'true');
  await tab(firstModelLabel).click();
  await expect(tier).toHaveValue('scale');
  await tab(alternateLabel).click();
  await expect(tier).toHaveValue('priority');
  await expect(editor.getByRole('spinbutton', { name: 'Compaction threshold' })).toHaveValue('4096');
  await expect(tab('Together AI')).toHaveCount(0);
});

test('agent cards share provider icons and fall back when themed icons fail or are removed', async ({ page }) => {
  await page.route('**/agent-mark.svg', (route) => route.fulfill(iconResponse));
  await page.route('**/agent-light.svg', (route) => route.fulfill(iconResponse));
  await page.route('**/agent-dark.svg', (route) => route.fulfill({ status: 404 }));
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await agents(page).click();
  const sample = card(page, welcome);
  const icon = sample.locator('.catalog-mark img');
  await expect(icon).toHaveAttribute('src', openAiFavicon);
  await sample.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Agent', exact: true });
  const details = edit.getByRole('tab', { name: 'Details', exact: true });
  await details.click();
  await edit.getByLabel('Icon URL', { exact: true }).fill('/agent-mark.svg');
  await edit.getByRole('button', { name: 'Add icon', exact: true }).click();
  for (const [theme, path] of [['Light', '/agent-light.svg'], ['Dark', '/agent-dark.svg']]) {
    await edit.getByLabel('Icon URL', { exact: true }).fill(path);
    await edit.getByRole('combobox', { name: 'Icon theme', exact: true }).click();
    await edit.getByRole('option', { name: theme, exact: true }).click();
    await edit.getByRole('button', { name: 'Add icon', exact: true }).click();
  }
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(icon).toHaveAttribute('src', '/agent-light.svg');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(icon).toHaveAttribute('src', '/agent-mark.svg');

  await sample.getByRole('button', { name: 'Edit', exact: true }).click();
  await details.click();
  await edit.getByRole('button', { name: 'Remove icon 1', exact: true }).click();
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(icon).toHaveAttribute('src', openAiFavicon);
});

test('sample overrides persist and reset without changing explicit role choices', async ({ page }) => {
  await page.goto('/');
  const dialog = await settings(page);
  const welcomeRole = dialog.getByRole('combobox', { name: 'Welcome message', exact: true });
  const conversationRole = dialog.getByRole('combobox', { name: 'Conversation name', exact: true });
  await welcomeRole.click();
  await dialog.getByRole('option', { name: 'None', exact: true }).click();
  await conversationRole.click();
  await dialog.getByRole('option', { name: welcome, exact: true }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await agents(page).click();
  await card(page, welcome).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await expect(editor.getByLabel('Name', { exact: true })).toHaveAttribute('readonly', '');
  await editor.getByLabel('Description', { exact: true }).fill('Custom sample description.');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();

  await page.reload();
  await agents(page).click();
  await expect(card(page, welcome)).toContainText('Custom sample description.');
  await expect(card(page, welcome)).toContainText('Local override');
  const reset = 'Reset to sample default';
  await actions(page, welcome).click();
  await page.getByRole('menuitem', { name: reset, exact: true }).click();
  await page.getByRole('dialog', { name: reset }).getByRole('button', { name: reset, exact: true }).click();
  await expect(card(page, welcome)).toContainText(baseDescription);
  await expect(card(page, welcome)).not.toContainText('Local override');
  await settings(page);
  await expect(welcomeRole).toHaveText('None');
  await expect(conversationRole).toHaveText(welcome);
});

test('only the active Entra profile sees its agent overrides, definitions and choices', async ({ page }) => {
  await page.route((url) => url.port === '15174' && url.pathname === '/src/auth.ts', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `export const readMcpScopes = () => undefined;
    export async function createEntraAuth() {
      const id = sessionStorage.getItem('test-agent-account') ?? 'alpha';
      return {
        getAccount: () => id === 'signed-out' ? null : { homeAccountId: id, environment: 'test', tenantId: 'test', name: id },
        headers: () => new Headers(),
      };
    }`,
  }));
  await page.route('**/gateway/v1/models', (route) => route.fulfill({ json: { data: [] } }));
  await page.goto('http://localhost:15174');
  await agents(page).click();
  await (await create(page, 'Alpha only')).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card(page, 'Alpha only')).toBeVisible();
  await card(page, welcome).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByLabel('Description', { exact: true }).fill('Alpha override.');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card(page, welcome)).toContainText('Alpha override.');
  const dialog = await settings(page);
  const select = dialog.getByRole('combobox', { name: 'Welcome message', exact: true });
  await select.click();
  await dialog.getByRole('option', { name: 'Alpha only', exact: true }).click();

  for (const account of ['signed-out', 'beta', 'alpha']) {
    await page.evaluate((id) => sessionStorage.setItem('test-agent-account', id), account);
    await page.reload();
    if (account === 'signed-out') {
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
      await expect(agents(page)).toHaveCount(0);
      continue;
    }
    await agents(page).click();
    await expect(card(page, 'Alpha only')).toHaveCount(account === 'alpha' ? 1 : 0);
    await expect(card(page, welcome)).toContainText(account === 'alpha' ? 'Alpha override.' : baseDescription);
    await settings(page);
    await expect(select).toHaveText(account === 'alpha' ? 'Alpha only' : welcome);
  }
});

for (const theme of ['html', 'fluent']) {
  test(`${theme} agent editor is labeled and closes with Escape`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/');
    const dialog = await settings(page, 'Theme');
    const themePanel = dialog.getByRole('tabpanel', { name: 'Theme' });
    await selectTheme(page, themePanel.getByRole('combobox', { name: 'Theme', exact: true }), theme);
    await expect(themePanel.getByRole('group', { name: `${theme === 'html' ? 'HTML' : 'Fluent'} settings` })).toBeVisible();
    await dialog.getByRole('tab', { name: 'Agents', exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Welcome message', exact: true }).selectOption('none');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await agents(page).click();
    const editor = await create(page, `${theme} unsaved`);
    await expect(editor.getByRole('textbox', { name: 'Instructions', exact: true })).toBeFocused();
    const tabs = editor.getByRole('tablist', { name: 'Agent settings', exact: true }).getByRole('tab');
    await expect(tabs).toHaveText(['General', 'Models', 'Details', 'Realtime', 'Model Context', 'Tools', 'Configuration', 'Skills', 'Plugins']);
    await expect(tabs.locator('svg')).toHaveCount(0);
    const general = editor.getByRole('tab', { name: 'General', exact: true });
    await general.press('ArrowRight');
    await expect(editor.getByRole('tab', { name: 'Models', exact: true })).toBeFocused();
    await page.keyboard.press('End');
    await expect(editor.getByRole('tabpanel', { name: 'Plugins', exact: true })).toBeVisible();
    await page.keyboard.press('Home');
    await expect(general).toBeFocused();
    await expect(editor.getByLabel('Instructions', { exact: true })).toHaveValue('Write something helpful.');
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    await expect(page.getByRole('button', { name: 'Add agent', exact: true })).toBeFocused();
    await expect(card(page, `${theme} unsaved`)).toHaveCount(0);
  });
}
