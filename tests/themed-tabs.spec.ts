import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';

async function openChatSettings(page: Page, theme: 'shadcn' | 'fluent' | 'html' | 'bootstrap' | 'material' | 'antdesign', width = 320) {
  await page.addInitScript(theme => localStorage.setItem('streaik.theme', theme), theme);
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add('test-notes/SKILL.md', new TextReader('---\nname: test-notes\ndescription: Summarize notes.\n---\n\n# Notes\n'), { useWebWorkers: false });
  await page.getByLabel('Skill ZIP').setInputFiles({ name: 'test-notes.zip', mimeType: 'application/zip',
    buffer: Buffer.from(await (await zip.close()).arrayBuffer()) });
  await expect(page.getByRole('article', { name: 'test-notes', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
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
  const { dialog, tools } = await openChatSettings(page, 'material', 800);
  await tools.click();
  const sidebar = dialog.getByRole('tablist', { name: 'Tool sections', exact: true });
  const sectionTab = (name: string) => sidebar.getByRole('tab', { name, exact: true });
  const sections = ['Hosted', 'Local', 'Choice'];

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

test('an enabled skill updates the selected tab count and disabling it removes the suffix', async ({ page }) => {
  const { dialog, list } = await openChatSettings(page, 'shadcn', 800);
  const skills = list.getByRole('tab', { name: 'Skills', exact: true });
  await skills.click();
  const toggle = dialog.getByRole('switch', { name: 'test-notes', exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(list.getByRole('tab', { name: 'Skills (1)', exact: true })).toHaveAttribute('aria-selected', 'true');
  await toggle.uncheck();
  await expect(skills).toHaveAttribute('aria-selected', 'true');
});

test('shadcn chat tabs scroll in one row and skip disabled tabs', async ({ page }) => {
  const { dialog, list, general, tools } = await openChatSettings(page, 'shadcn');
  await expect(general).toHaveAttribute('data-state', 'active');
  await expect.poll(() => list.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await rowCount(list)).toBe(1);

  const skills = list.getByRole('tab', { name: 'Skills', exact: true });
  await tools.press('ArrowRight');
  await expectSelected(dialog, skills, 'Skills');
  await expect.poll(() => list.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await skills.press('ArrowRight');
  await expectSelected(dialog, general, 'General');
});

test('Fluent chat tabs make overflow accessible from an ellipsis inside the modal', async ({ page }) => {
  const { dialog, list, general, tools } = await openChatSettings(page, 'fluent', 280);
  const more = dialog.getByRole('button', { name: 'More tabs', exact: true });
  const menu = dialog.getByRole('menu', { name: 'More tabs', exact: true });
  const skills = list.getByRole('tab', { name: 'Skills', exact: true });
  await expect(more).toBeVisible();
  await expect(skills).toBeHidden();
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
  await menu.getByRole('menuitem', { name: 'Skills', exact: true }).press('Enter');
  await expect(menu).toBeHidden();
  await expectSelected(dialog, skills, 'Skills');

  await skills.press('Home');
  await expectSelected(dialog, general, 'General');
  await tools.press('ArrowRight');
  await expectSelected(dialog, skills, 'Skills');
  await skills.press('Home');
  await general.press('End');
  await expectSelected(dialog, skills, 'Skills');

  await page.setViewportSize({ width: 1000, height: 720 });
  await expect(more).toBeHidden();
  await expectSelected(dialog, skills, 'Skills');
});

test('HTML chat tabs keep their plain buttons and wrapping layout', async ({ page }) => {
  const { dialog, list, tools } = await openChatSettings(page, 'html');
  await expect(list.locator(':scope > button[role=tab]')).toHaveCount(4);
  expect(await rowCount(list)).toBeGreaterThan(1);
  await expect(dialog.getByRole('button', { name: 'More tabs', exact: true })).toHaveCount(0);
  await tools.press('ArrowRight');
  await expectSelected(dialog, list.getByRole('tab', { name: 'Skills', exact: true }), 'Skills');
});

test('Bootstrap chat tabs keep their panels linked, and reveal keyboard focus on mobile', async ({ page }) => {
  const { dialog, list, general, tools } = await openChatSettings(page, 'bootstrap');
  await expect(list).toHaveClass(/\bnav-tabs\b/);
  await expect(general).toHaveClass(/\bnav-link\b/);
  await expect.poll(() => list.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await rowCount(list)).toBe(1);

  const skills = list.getByRole('tab', { name: 'Skills', exact: true });
  await tools.press('ArrowRight');
  await expectSelected(dialog, skills, 'Skills');
  await expect.poll(() => list.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await skills.press('ArrowRight');
  await expectSelected(dialog, general, 'General');
});

test('Material chat tabs scroll focused items into view and skip a disabled tab on mobile', async ({ page }) => {
  const { dialog, list, general, tools } = await openChatSettings(page, 'material');
  await expect(list).toHaveClass(/\bMuiTabs-list\b/);
  expect(await rowCount(list)).toBe(1);
  const skills = list.getByRole('tab', { name: 'Skills', exact: true });
  await tools.press('ArrowRight');
  await expectSelected(dialog, skills, 'Skills');
  const scroller = dialog.locator('[data-themed-tabs=material] .MuiTabs-scroller').first();
  await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await skills.press('Home');
  await expectSelected(dialog, general, 'General');
});

test('Ant Design chat tabs use native line tabs with linked panels and overflow', async ({ page }) => {
  const migrationWarnings: string[] = [];
  page.on('console', message => {
    const text = message.text();
    if (/\[antd: compatible\]|\[antd: Tabs\].*tabPosition/.test(text)) migrationWarnings.push(text);
  });
  const { dialog, list, general, tools } = await openChatSettings(page, 'antdesign', 280);
  const skills = list.getByRole('tab', { name: 'Skills', exact: true });
  const more = list.getByRole('button', { name: 'More tabs', exact: true });
  await expect(list).toHaveClass(/\bant-tabs-nav\b/);
  await expect(list).toHaveAttribute('aria-orientation', 'horizontal');
  await expect(list.locator('.ant-tabs-ink-bar')).toBeVisible();
  expect(await rowCount(list)).toBe(1);

  await more.click();
  const popup = dialog.getByRole('listbox', { name: 'More tabs', exact: true });
  await expect(popup).toBeVisible();
  await expect(popup.getByRole('option', { name: 'Configuration', exact: true })).toBeDisabled();
  const skillsOption = popup.getByRole('option', { name: 'Skills', exact: true });
  await expect(skillsOption).toHaveAttribute('aria-controls', (await skills.getAttribute('aria-controls'))!);
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(dialog).toBeVisible();

  await more.click();
  await skillsOption.click();
  await expect(popup).toBeHidden();
  await expectSelected(dialog, skills, 'Skills');
  await skills.press('ArrowRight');
  await expectSelected(dialog, general, 'General');
  await tools.press('ArrowRight');
  await expectSelected(dialog, skills, 'Skills');
  expect(migrationWarnings).toEqual([]);
});

test('Ant Design Tools use vertical tabs with icon-only labels on narrow screens', async ({ page }) => {
  const { dialog, tools } = await openChatSettings(page, 'antdesign', 800);
  await tools.click();
  const list = dialog.getByRole('tablist', { name: 'Tool sections', exact: true });
  const hosted = list.getByRole('tab', { name: 'Hosted', exact: true });
  const local = list.getByRole('tab', { name: 'Local', exact: true });
  await expect(list).toHaveClass(/\bant-tabs-nav\b/);
  await expect(list).toHaveAttribute('aria-orientation', 'vertical');
  await expect.poll(async () => {
    const indicator = await list.locator('.ant-tabs-ink-bar').boundingBox();
    return indicator ? indicator.height > indicator.width : false;
  }).toBe(true);
  for (const name of ['Hosted', 'Local', 'Choice']) {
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
