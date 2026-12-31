import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { exportPluginZip, loadPlugin, pluginSchema } from '../packages/chat/src/agentPlugins';
import { exportSkillZip } from '../packages/chat/src/skillBundles';
import { faviconEndpoint, iconResponse } from './icon-fixtures';
import { selectKeyProvider } from './provider-key-picker';

test.beforeEach(async ({ page }) => {
  await page.route(faviconEndpoint, route => route.fulfill(iconResponse));
});

async function filteredDownload(page: Page, filename: string) {
  const search = page.getByRole('searchbox', { name: `Search ${filename.split('.')[0]}`, exact: true });
  await search.fill('no-matching-cards-83927');
  const button = page.getByRole('button', { name: `Download ${filename}`, exact: true });
  await expect(button).toBeEnabled();
  await expect(button).toHaveText('');
  await expect(button.locator('svg')).toBeVisible();
  const field = (await search.boundingBox())!;
  const action = (await button.boundingBox())!;
  expect(action.x).toBeGreaterThan(field.x + field.width);
  expect(Math.abs(action.y + action.height / 2 - field.y - field.height / 2)).toBeLessThan(3);
  const pending = page.waitForEvent('download');
  await button.press('Enter');
  const file = await pending;
  expect(file.suggestedFilename()).toBe(filename);
  return readFile(await file.path());
}

async function filenames(page: Page, filename: string) {
  const data = await filteredDownload(page, filename);
  const reader = new ZipReader(new BlobReader(new Blob([new Uint8Array(data)])));
  try { return (await reader.getEntries()).map(entry => entry.filename); }
  finally { await reader.close(); }
}

test('CSV actions use the entire current catalog and offline directory without fetching again', async ({ page }) => {
  let requests = 0;
  await page.route('**/gateway/v1/models', route => {
    requests++;
    return route.fulfill({ json: { data: [{ id: 'a/b', type: 'language', context_window: 1024 }, { id: 'a/b', type: 'image', custom: true }] } });
  });
  await page.goto('/models');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'API keys', exact: true }).click();
  const panel = page.getByRole('tabpanel', { name: 'API keys', exact: true });
  await panel.getByRole('button', { name: 'Add API key' }).click();
  await selectKeyProvider(panel, 'OpenAI');
  await panel.getByLabel('API key', { exact: true }).fill('test-export-key');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Provider key saved.');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Download models.csv' })).toBeEnabled();
  const count = requests;
  expect((await filteredDownload(page, 'models.csv')).toString()).toBe('id,type,context_window,custom\r\na/b,language,1024,\r\na/b,image,,true\r\n');
  expect(requests).toBe(count);
  await page.goto('/providers');
  const providers = (await filteredDownload(page, 'providers.csv')).toString();
  expect(providers.split('\r\n')[0]).toContain('apiBaseUrl');
  const directory = JSON.parse(await readFile('packages/chat/src/provider-directory.json', 'utf8'));
  expect(providers.trimEnd().split('\r\n')).toHaveLength(directory.providers.length + 1);
  expect(providers).not.toContain('test-export-key');
  await page.setViewportSize({ width: 390, height: 720 });
  expect((await filteredDownload(page, 'providers.csv')).toString()).toEqual(providers);
});

test('local archives stay available from other tabs and empty search results', async ({ page }) => {
  await page.goto('/agents');
  await page.getByRole('tab', { name: 'Central', exact: true }).click();
  expect(await filenames(page, 'agents.zip')).toContain('WelcomeMessageAgent.json');
  await page.goto('/skills');
  const skill = await exportSkillZip({ metadata: { name: 'digest', description: 'Digest' }, instructions: 'Summarize', files: [] });
  await page.getByLabel('Skill ZIP', { exact: true }).setInputFiles({ name: 'digest.zip', mimeType: 'application/zip', buffer: Buffer.from(await skill.arrayBuffer()) });
  await page.getByRole('tab', { name: 'Favorites', exact: true }).click();
  expect(await filenames(page, 'skills.zip')).toEqual(['digest/SKILL.md']);
  await page.goto('/plugins');
  const plugin = await loadPlugin([{ path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name: 'digest.tools' })]) }]);
  const zip = await exportPluginZip(plugin);
  await page.getByLabel('Plugin ZIP', { exact: true }).setInputFiles({ name: 'digest.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()) });
  expect(await filenames(page, 'plugins.zip')).toContain('digest.tools/plugin.json');
});
