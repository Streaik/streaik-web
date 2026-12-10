import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { exportPluginZip, importPluginZip, loadPlugin, pluginMcpSchema, pluginSchema } from '../packages/chat/src/agentPlugins';

async function openSave(page: Page) {
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const card = dialog.getByRole('region', { name: 'Save', exact: true });
  return { dialog, card, kind: card.getByRole('combobox', { name: 'Save as' }),
    name: card.getByRole('textbox', { name: 'Name' }), save: card.getByRole('button', { name: 'Save', exact: true }) };
}

test('saves a portable plugin, warns about omitted execution settings, and keeps the name editable on a duplicate', async ({ page }) => {
  const url = 'https://notes.example.test/mcp';
  await page.route(url, route => route.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' } }));
  const original = await loadPlugin([
    { path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name: 'source' })]) },
    { path: 'mcp.json', data: new Blob([JSON.stringify({ $schema: pluginMcpSchema, mcpServers: { notes: { type: 'streamable-http', url } } })]) },
    { path: 'skills/notes/SKILL.md', data: new Blob(['---\nname: notes\ndescription: Summarize notes.\n---\nRead references/guide.md.']) },
    { path: 'skills/notes/references/guide.md', data: new Blob(['Keep it brief.']) },
  ]);
  await page.goto('/plugins');
  await page.getByLabel('Plugin ZIP').setInputFiles({ name: 'source.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await exportPluginZip(original)).arrayBuffer()) });
  await expect(page.getByRole('article', { name: 'source' })).toBeVisible();

  await page.goto('/');
  const { dialog, card, kind, name, save } = await openSave(page);
  await expect(kind).toHaveText('Plugin');
  await expect(name).toHaveAttribute('placeholder', 'Name…');
  await expect(kind).toBeDisabled();
  await expect(name).toBeDisabled();
  await expect(save).toBeDisabled();
  await dialog.getByRole('tab', { name: /^Plugins(?: \(\d+\))?$/ }).click();
  await dialog.getByRole('switch', { name: 'source', exact: true }).check();
  await dialog.getByRole('tab', { name: 'General', exact: true }).click();
  await expect(kind).toBeEnabled();
  await name.fill('   ');
  await expect(save).toBeDisabled();
  await name.fill('plain');
  await save.click();
  await expect(card.getByRole('status')).toHaveText('Saved plain.');
  await dialog.getByRole('tab', { name: /^Plugins(?: \(\d+\))?$/ }).click();
  await dialog.getByRole('combobox', { name: 'Execution' }).click();
  await page.getByRole('option', { name: 'Hosted', exact: true }).click();
  await dialog.getByRole('tab', { name: 'General', exact: true }).click();
  await name.fill('plain');
  await save.click();
  await expect(card.getByRole('alert')).toHaveText('A plugin with this name is already installed.');
  await expect(card.getByRole('status')).toHaveCount(0);
  await expect(name).toHaveValue('plain');
  await name.fill('saved-notes');
  await save.click();
  await expect(card.getByRole('status')).toContainText('Saved saved-notes.');
  await expect(card.getByRole('status')).toContainText('could not be included in the plugin');
  await dialog.getByRole('tab', { name: /^Plugins(?: \(\d+\))?$/ }).click();
  await expect(dialog.getByRole('switch', { name: 'saved-notes', exact: true })).not.toBeChecked();

  await page.goto('/plugins');
  const saved = page.getByRole('article', { name: 'saved-notes' });
  const download = page.waitForEvent('download');
  await saved.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  const bytes = await readFile((await (await download).path())!);
  const reloaded = await importPluginZip(new Blob([new Uint8Array(bytes)]));
  expect(reloaded.manifest).toEqual({ $schema: pluginSchema, name: 'saved-notes' });
  expect(reloaded.servers).toEqual([['notes', { type: 'streamable-http', url }]]);
  expect(await reloaded.skills[0].files[0].data.text()).toBe('Keep it brief.');
});

test('saves a local agent and rejects a duplicate name case-insensitively', async ({ page }) => {
  await page.goto('/');
  const { dialog, card, kind, name, save } = await openSave(page);
  await expect(kind).toBeDisabled();
  await dialog.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  const clock = dialog.getByRole('region', { name: 'Date time', exact: true });
  await clock.getByRole('switch').check();
  await clock.getByRole('combobox', { name: 'Execution' }).click();
  await page.getByRole('option', { name: 'Hosted', exact: true }).click();
  await dialog.getByRole('tab', { name: 'General', exact: true }).click();
  await kind.click();
  await expect(page.getByRole('option')).toHaveText(['Plugin', 'Agent']);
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
