import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { selectKeyProvider } from './provider-key-picker';

type Theme = 'shadcn' | 'fluent' | 'html' | 'bootstrap' | 'material' | 'antdesign';

async function loadTheme(page: Page, theme: Theme) {
  await page.addInitScript(theme => localStorage.setItem('streaik.theme', theme), theme);
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: 'openai/gpt-4.1-mini', type: 'language', name: 'Theme fixture model' },
  ] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
}

async function openToolsSidebar(page: Page, theme: Theme) {
  await loadTheme(page, theme);
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await page.setViewportSize({ width: 800, height: 720 });
  return dialog;
}

async function openChatSettings(page: Page, theme: Theme, width = 320) {
  await loadTheme(page, theme);
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const appSettings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await appSettings.getByRole('tab', { name: 'API keys', exact: true }).click();
  const keys = appSettings.getByRole('tabpanel', { name: 'API keys', exact: true });
  await keys.getByRole('button', { name: 'Add API key', exact: true }).click();
  await selectKeyProvider(keys, 'OpenAI');
  await keys.getByLabel('API key', { exact: true }).fill('theme-fixture-key');
  await keys.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(keys.getByRole('status')).toHaveText('Provider key saved.');
  await appSettings.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('option', { name: /Theme fixture model/ }).click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  const list = dialog.getByRole('tablist', { name: 'Chat settings sections', exact: true });
  const config = list.getByRole('tab', { name: 'Configuration', exact: true });
  await expect(config).toBeDisabled();
  await expect(list.getByRole('tab').locator('svg')).toHaveCount(0);
  await page.setViewportSize({ width, height: 720 });
  return { dialog, list, general: list.getByRole('tab', { name: 'General', exact: true }), tools: list.getByRole('tab', { name: 'Tools', exact: true }) };
}

function rowCount(list: Locator) {
  return list.getByRole('tab').evaluateAll(tabs => new Set(tabs.map(tab => Math.round(tab.getBoundingClientRect().top))).size);
}

async function expectSelected(dialog: Locator, tab: Locator, label: string) {
  await expect(tab).toBeFocused();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const panel = dialog.getByRole('tabpanel', { name: label, exact: true });
  await expect(panel).toBeVisible();
  await expect(tab).toHaveAttribute('aria-controls', (await panel.getAttribute('id'))!);
}

test('the chat Tools sidebar shows its labels only on desktop', async ({ page }) => {
  const dialog = await openToolsSidebar(page, 'material');
  const sidebar = dialog.getByRole('tablist', { name: 'Tool sections', exact: true });
  const sectionTab = (name: string) => sidebar.getByRole('tab', { name, exact: true });
  const sections = ['Hosted', 'Local', 'Choice', 'Extensions'];

  for (const name of sections) await expect(sectionTab(name).getByText(name, { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 360, height: 720 });
  for (const name of sections) {
    const tab = sectionTab(name);
    await expect(tab.locator('.chat-icon')).toBeVisible();
    await expect(tab.getByText(name, { exact: true })).toBeHidden();
  }

  await sectionTab('Hosted').press('ArrowDown');
  await expectSelected(dialog, sectionTab('Local'), 'Local');
});

test('shadcn chat tabs scroll in one row and skip disabled tabs', async ({ page }) => {
  const { dialog, list, general, tools } = await openChatSettings(page, 'shadcn');
  await expect(general).toHaveAttribute('data-state', 'active');
  await expect.poll(() => list.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await rowCount(list)).toBe(1);

  const provider = list.getByRole('tab', { name: 'OpenAI', exact: true });
  await tools.press('ArrowRight');
  await expectSelected(dialog, provider, 'OpenAI');
  await expect.poll(() => list.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await provider.press('ArrowRight');
  await expectSelected(dialog, general, 'General');
});

test('Fluent chat tabs make overflow accessible from an ellipsis inside the modal', async ({ page }) => {
  const { dialog, list, general, tools } = await openChatSettings(page, 'fluent', 280);
  const more = dialog.getByRole('button', { name: 'More tabs', exact: true });
  const menu = dialog.getByRole('menu', { name: 'More tabs', exact: true });
  const provider = list.getByRole('tab', { name: 'OpenAI', exact: true });
  await expect(more).toBeVisible();
  await expect(provider).toBeHidden();
  expect(await rowCount(list)).toBe(1);

  await general.press('Tab');
  await expect(more).toBeFocused();
  await more.press('Enter');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'General', exact: true })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Configuration', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(more).toBeFocused();

  await more.press('Enter');
  await menu.getByRole('menuitem', { name: 'OpenAI', exact: true }).press('Enter');
  await expect(menu).toBeHidden();
  await expectSelected(dialog, provider, 'OpenAI');

  await provider.press('Home');
  await expectSelected(dialog, general, 'General');
  await tools.press('ArrowRight');
  await expectSelected(dialog, provider, 'OpenAI');
  await provider.press('Home');
  await general.press('End');
  await expectSelected(dialog, provider, 'OpenAI');

  await page.setViewportSize({ width: 1000, height: 720 });
  await expect(more).toBeHidden();
  await expectSelected(dialog, provider, 'OpenAI');
});

test('HTML chat tabs keep their plain buttons and wrapping layout', async ({ page }) => {
  const { dialog, list, tools } = await openChatSettings(page, 'html');
  await expect(list.locator(':scope > button[role=tab]')).toHaveCount(4);
  expect(await rowCount(list)).toBeGreaterThan(1);
  await expect(dialog.getByRole('button', { name: 'More tabs', exact: true })).toHaveCount(0);
  await tools.press('ArrowRight');
  await expectSelected(dialog, list.getByRole('tab', { name: 'OpenAI', exact: true }), 'OpenAI');
});

test('Bootstrap chat tabs keep their panels linked, and reveal keyboard focus on mobile', async ({ page }) => {
  test.setTimeout(60_000);
  const { dialog, list, general, tools } = await openChatSettings(page, 'bootstrap');
  await expect(list).toHaveClass(/\bnav-tabs\b/, { timeout: 20_000 });
  await expect(general).toHaveClass(/\bnav-link\b/);
  await expect.poll(() => list.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await rowCount(list)).toBe(1);

  const provider = list.getByRole('tab', { name: 'OpenAI', exact: true });
  await tools.press('ArrowRight');
  await expectSelected(dialog, provider, 'OpenAI');
  await expect.poll(() => list.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await provider.press('ArrowRight');
  await expectSelected(dialog, general, 'General');
});

test('Material chat tabs scroll focused items into view and skip a disabled tab on mobile', async ({ page }) => {
  const { dialog, list, general, tools } = await openChatSettings(page, 'material');
  await expect(list).toHaveClass(/\bMuiTabs-list\b/);
  expect(await rowCount(list)).toBe(1);
  const provider = list.getByRole('tab', { name: 'OpenAI', exact: true });
  await tools.press('ArrowRight');
  await expectSelected(dialog, provider, 'OpenAI');
  const scroller = dialog.locator('[data-themed-tabs=material] .MuiTabs-scroller').first();
  await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await provider.press('Home');
  await expectSelected(dialog, general, 'General');
});

test('Ant Design chat tabs use native line tabs with linked panels and overflow', async ({ page }) => {
  const migrationWarnings: string[] = [];
  page.on('console', message => {
    const text = message.text();
    if (/\[antd: compatible\]|\[antd: Tabs\].*tabPosition/.test(text)) migrationWarnings.push(text);
  });
  const { dialog, list, general, tools } = await openChatSettings(page, 'antdesign', 280);
  const provider = list.getByRole('tab', { name: 'OpenAI', exact: true });
  const more = list.getByRole('button', { name: 'More tabs', exact: true });
  await expect(list).toHaveClass(/\bant-tabs-nav\b/);
  await expect(list).toHaveAttribute('aria-orientation', 'horizontal');
  await expect(list.locator('.ant-tabs-ink-bar')).toBeVisible();
  expect(await rowCount(list)).toBe(1);

  await more.click();
  const popup = dialog.getByRole('listbox', { name: 'More tabs', exact: true });
  await expect(popup).toBeVisible();
  await expect(popup.getByRole('option', { name: 'Configuration', exact: true })).toBeDisabled();
  const providerOption = popup.getByRole('option', { name: 'OpenAI', exact: true });
  await expect(providerOption).toHaveAttribute('aria-controls', (await provider.getAttribute('aria-controls'))!);
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(dialog).toBeVisible();

  await more.click();
  await providerOption.click();
  await expect(popup).toBeHidden();
  await expectSelected(dialog, provider, 'OpenAI');
  await provider.press('ArrowRight');
  await expectSelected(dialog, general, 'General');
  await tools.press('ArrowRight');
  await expectSelected(dialog, provider, 'OpenAI');
  expect(migrationWarnings).toEqual([]);
});

test('Ant Design Tools use vertical tabs with icon-only labels on narrow screens', async ({ page }) => {
  const dialog = await openToolsSidebar(page, 'antdesign');
  const list = dialog.getByRole('tablist', { name: 'Tool sections', exact: true });
  const hosted = list.getByRole('tab', { name: 'Hosted', exact: true });
  const local = list.getByRole('tab', { name: 'Local', exact: true });
  await expect(list).toHaveClass(/\bant-tabs-nav\b/);
  await expect(list).toHaveAttribute('aria-orientation', 'vertical');
  await expect.poll(async () => {
    const indicator = await list.locator('.ant-tabs-ink-bar').boundingBox();
    return indicator ? indicator.height > indicator.width : false;
  }).toBe(true);
  for (const name of ['Hosted', 'Local', 'Choice', 'Extensions']) {
    const label = list.getByRole('tab', { name, exact: true }).getByText(name, { exact: true });
    await expect(label).toBeVisible();
    await expect.poll(() => label.evaluate(el => el.scrollWidth - el.clientWidth), {
      message: `The desktop ${name} tab label should fit without clipping`,
    }).toBeLessThanOrEqual(1);
  }

  await page.setViewportSize({ width: 360, height: 720 });
  await expect(hosted.getByText('Hosted')).toBeHidden();
  await expect(hosted.locator('svg')).toBeVisible();
  await hosted.press('ArrowDown');
  await expectSelected(dialog, local, 'Local');
});

test('Ant Design app Settings keeps its native vertical rail and linked settings panels', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('streaik.theme', 'antdesign'));
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const list = dialog.getByRole('tablist', { name: 'Settings sections', exact: true });
  const general = list.getByRole('tab', { name: 'General', exact: true });
  const theme = list.getByRole('tab', { name: 'Theme', exact: true });
  await expect(list).toHaveClass(/\bant-tabs-nav\b/);
  await expect(list).toHaveAttribute('aria-orientation', 'vertical');
  await general.press('ArrowDown');
  await expectSelected(dialog, theme, 'Theme');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('tabpanel', { name: 'Theme', exact: true })).toBeFocused();
});

test('Ant Design agent model tabs switch between the existing provider forms', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('streaik.theme', 'antdesign');
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, overrides: [], assignments: {}, local: [{
      id: 'test-model-tabs', definition: { name: 'Model tabs test', description: 'Two OpenAI models.', instructions: 'Be concise.', models: [
        { id: 'openai/gpt-5', providerMetadata: { service_tier: 'flex' } },
        { id: 'openai/gpt-5-mini', providerMetadata: { service_tier: 'default' } },
      ] },
    }] }));
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('article', { name: 'Model tabs test', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Agent', exact: true });
  await dialog.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  const list = dialog.getByRole('tablist', { name: 'Models', exact: true });
  const all = list.getByRole('tab', { name: 'All', exact: true });
  const first = list.getByRole('tab', { name: 'gpt-5', exact: true });
  const second = list.getByRole('tab', { name: 'gpt-5-mini', exact: true });
  await expect(list).toHaveClass(/\bant-tabs-nav\b/);
  await expect(list).toHaveAttribute('aria-orientation', 'vertical');
  await all.press('ArrowDown');
  await expectSelected(dialog, first, 'gpt-5');
  await expect(dialog.getByRole('combobox', { name: 'Service tier', exact: true })).toHaveValue('flex');
  await first.press('End');
  await expectSelected(dialog, second, 'gpt-5-mini');
  await expect(dialog.getByRole('combobox', { name: 'Service tier', exact: true })).toHaveValue('default');
});
