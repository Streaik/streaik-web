import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { exportPluginZip, importPluginZip, loadPlugin, pluginMcpSchema, pluginSchema } from '../packages/chat/src/agentPlugins';
import { openComposerContext, openComposerPlugin } from './composer-context';

async function openSave(page: Page) {
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const card = dialog.getByRole('region', { name: 'Save', exact: true });
  return { dialog, card, kind: card.getByRole('combobox', { name: 'Save as' }),
    name: card.getByRole('textbox', { name: 'Name' }), save: card.getByRole('button', { name: 'Save', exact: true }) };
}

async function installSkills(page: Page, ...names: string[]) {
  await page.goto('/skills');
  for (const name of names) {
    const zip = new ZipWriter(new BlobWriter('application/zip'));
    await zip.add(`${name}/SKILL.md`, new TextReader(`---\nname: ${name}\ndescription: Test skill.\n---\n\n# Instructions\n`), { useWebWorkers: false });
    await page.getByLabel('Skill ZIP').setInputFiles({ name: `${name}.zip`, mimeType: 'application/zip',
      buffer: Buffer.from(await (await zip.close()).arrayBuffer()) });
    await expect(page.getByRole('article', { name, exact: true })).toBeVisible();
  }
}

test('saves a portable plugin, warns about omitted execution settings, and keeps the name editable on a duplicate', async ({ page }) => {
  test.setTimeout(45_000);
  const url = 'https://notes.example.test/mcp';
  await page.route(url, route => route.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  const original = await loadPlugin([
    { path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name: 'source' })]) },
    { path: 'mcp.json', data: new Blob([JSON.stringify({ $schema: pluginMcpSchema, mcpServers: { notes: { type: 'streamable-http', url } } })]) },
    { path: 'skills/notes/SKILL.md', data: new Blob(['---\nname: notes\ndescription: Summarize notes.\n---\nRead references/guide.md.']) },
    { path: 'skills/notes/references/guide.md', data: new Blob(['Keep it brief.']) },
  ]);
  await page.goto('/plugins');
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: 'source.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await exportPluginZip(original)).arrayBuffer()) });
  await expect(page.getByRole('article', { name: 'source' })).toBeVisible();
  await installSkills(page, 'outline', 'review');

  await page.goto('/');
  const { dialog, card, kind, name, save } = await openSave(page);
  const general = dialog.getByRole('tab', { name: 'General', exact: true });
  const setPlugin = async (name: string, checked: boolean) => {
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    if (checked) await (await openComposerPlugin(page, name)).click();
    else await page.getByRole('button', { name: `Remove ${name}`, exact: true }).click();
    await openSave(page);
  };
  const setSkill = async (name: string, checked: boolean) => {
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    const picker = await openComposerContext(page, 'Skills');
    await picker.getByRole('switch', { name, exact: true }).setChecked(checked);
    await picker.getByRole('button', { name: 'Close', exact: true }).click();
    await openSave(page);
  };
  const options = page.getByRole('option');
  await expect(card).toHaveCount(0);
  await setPlugin('source', true);
  await general.click();
  await expect(kind).toHaveText('Agent');
  await expect(name).toHaveAttribute('placeholder', 'Name…');
  await kind.click();
  await expect(options).toHaveText(['Agent']);
  await page.getByRole('option', { name: 'Agent', exact: true }).click();

  await setSkill('outline', true);
  await general.click();
  await kind.click();
  await expect(options).toHaveText(['Agent']);
  await page.getByRole('option', { name: 'Agent', exact: true }).click();

  await setSkill('review', true);
  await general.click();
  await kind.click();
  await expect(options).toHaveText(['Plugin', 'Agent']);
  await page.getByRole('option', { name: 'Plugin', exact: true }).click();
  await name.fill('   ');
  await expect(save).toBeDisabled();
  await name.fill('plain');
  await save.click();
  await expect(card.getByRole('status')).toHaveText('Saved plain.');
  await dialog.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await dialog.getByRole('tab', { name: 'Extensions', exact: true }).click();
  await dialog.getByRole('region', { name: 'Plugins', exact: true }).getByRole('combobox', { name: 'Execution' }).click();
  await page.getByRole('option', { name: 'Hosted', exact: true }).click();
  await general.click();
  await name.fill('plain');
  await save.click();
  await expect(card.getByRole('alert')).toHaveText('A plugin with this name is already installed.');
  await expect(card.getByRole('status')).toHaveCount(0);
  await expect(name).toHaveValue('plain');
  await name.fill('saved-notes');
  await save.click();
  await expect(card.getByRole('status')).toContainText('Saved saved-notes.');
  await expect(card.getByRole('status')).toContainText('could not be included in the plugin');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(await openComposerPlugin(page, 'saved-notes')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await openSave(page);

  await setSkill('review', false);
  await general.click();
  await expect(kind).toHaveText('Agent');
  await kind.click();
  await expect(options).toHaveText(['Agent']);
  await page.getByRole('option', { name: 'Agent', exact: true }).click();

  await setPlugin('source', false);
  await general.click();
  await expect(kind).toHaveText('Agent');
  await setSkill('outline', false);
  await general.click();
  await expect(card).toHaveCount(0);

  await page.goto('/plugins');
  const saved = page.getByRole('article', { name: 'saved-notes' });
  const download = page.waitForEvent('download');
  await saved.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  const bytes = await readFile((await (await download).path())!);
  const reloaded = await importPluginZip(new Blob([new Uint8Array(bytes)]));
  expect(reloaded.manifest).toEqual({ $schema: pluginSchema, name: 'saved-notes' });
  expect(reloaded.servers).toEqual([['notes', { type: 'streamable-http', url }]]);
  expect(await reloaded.skills.find(skill => skill.metadata.name === 'notes')?.files[0].data.text()).toBe('Keep it brief.');
});

test('saves a local agent and rejects a duplicate name case-insensitively', async ({ page }) => {
  await page.route('**/save-agent-mcp-fixture', route => {
    const { id, method } = route.request().postDataJSON();
    const result = method === 'server/discover' ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
      : { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [{ name: 'find_notes', inputSchema: { type: 'object' } }] };
    return route.fulfill({ json: { jsonrpc: '2.0', id, result } });
  });
  await page.goto('/');
  const { dialog, card, kind, name, save } = await openSave(page);
  const general = dialog.getByRole('tabpanel', { name: 'General', exact: true });
  await expect(general.getByRole('heading', { level: 3 })).toHaveText(['Artificial Intelligence', 'Chat', 'Schedule']);
  const ai = general.getByRole('region', { name: 'Artificial Intelligence', exact: true });
  const chat = general.getByRole('region', { name: 'Chat', exact: true });
  await expect(ai.getByRole('combobox', { name: 'Structure', exact: true })).toBeVisible();
  await expect(ai.getByRole('combobox', { name: 'Effort', exact: true })).toBeVisible();
  await expect(chat.getByRole('slider', { name: /^Delay/ })).toBeVisible();
  await expect(chat.getByRole('combobox')).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await dialog.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  const clock = dialog.getByRole('region', { name: 'Date time', exact: true });
  await clock.getByRole('switch').check();
  await clock.getByRole('combobox', { name: 'Execution' }).click();
  await page.getByRole('option', { name: 'Hosted', exact: true }).click();
  await dialog.getByRole('tab', { name: 'General', exact: true }).click();
  await expect(card).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  const context = await openComposerContext(page, 'Model Context');
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill('Notes context');
  await editor.getByLabel('URL', { exact: true }).fill(new URL('/save-agent-mcp-fixture', page.url()).href);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  const connection = context.getByRole('switch', { name: 'Notes context', exact: true });
  await connection.check();
  await expect(connection).not.toHaveAttribute('aria-describedby');
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  await openSave(page);
  await expect(kind).toHaveText('Agent');
  await kind.click();
  await expect(page.getByRole('option')).toHaveText(['Agent']);
  await page.getByRole('option', { name: 'Agent', exact: true }).click();
  await name.fill('Notes Agent');
  await name.press('Enter');
  await expect(card.getByRole('status')).toHaveText('Saved Notes Agent.');
  await name.fill(' notes agent ');
  await save.click();
  await expect(card.getByRole('alert')).toHaveText('An agent with this name already exists.');
  await expect(name).toBeEditable();
  await page.goto('/agents');
  await expect(page.getByRole('article', { name: 'Notes Agent', exact: true })).toBeVisible();
});
