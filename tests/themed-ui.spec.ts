import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { selectDropdown, selectTheme } from './settings-dropdown';

const agentsFixture = 'http://localhost:15175/';

async function openTheme(page: Page, theme: 'bootstrap' | 'fluent' | 'html' | 'material' | 'antdesign', scheme: 'light' | 'dark', url = '/') {
  await page.addInitScript(({ theme, scheme }) => {
    localStorage.setItem('streaik.theme', theme);
    localStorage.setItem('streaik.color-mode', scheme);
  }, { theme, scheme });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.goto(url);
  await expect(page.locator('.streaik-theme')).toHaveAttribute('data-scheme', scheme);
}

async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  return page.getByRole('dialog', { name: 'Settings', exact: true });
}

test('Bootstrap Routes switches render one thumb when checked or unchecked', async ({ page }) => {
  await openTheme(page, 'bootstrap', 'dark', agentsFixture);
  const settings = await openSettings(page);
  await settings.getByRole('tab', { name: 'Routes', exact: true }).click();
  const panel = settings.getByRole('tabpanel', { name: 'Routes', exact: true });
  const agents = panel.getByRole('switch', { name: 'Agents', exact: true });
  await expect(panel.getByRole('textbox', { name: 'Agents URL', exact: true })).toHaveAttribute('readonly', '');
  await expect(agents).toBeChecked();
  await expect(agents).toHaveCSS('background-image', /^url\(/);
  await expect(agents).toHaveCSS('background-repeat', 'no-repeat');

  await agents.press('Space');
  await expect(agents).not.toBeChecked();
  await expect(agents).toHaveCSS('background-image', /^url\(/);
  await expect(agents).toHaveCSS('background-repeat', 'no-repeat');
});

test('the Fluent composer fills its form on desktop and mobile', async ({ page }) => {
  await openTheme(page, 'fluent', 'dark');
  const composer = page.getByRole('form', { name: 'Message composer', exact: true });
  const message = composer.getByRole('textbox', { name: 'Message', exact: true });
  await expect(message).toHaveCSS('resize', 'vertical');
  await message.fill('A draft that stays in place');

  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 720 });
    // Allow for the border around Fluent's native textarea and subpixel rounding.
    await expect.poll(async () => {
      const form = await composer.boundingBox();
      const input = await message.boundingBox();
      return form && input ? Math.abs(form.width - input.width) : Infinity;
    }, { message: `Textarea should fill the form at ${width}px` }).toBeLessThanOrEqual(3);
    await expect(message).toHaveValue('A draft that stays in place');
  }
});

test('Material is lazy, switches without losing the open Settings dialog or draft, and does not change global styles', async ({ page }) => {
  const modules: string[] = [];
  page.on('request', request => {
    if (/\/(?:material|MaterialChart)\.tsx(?:\?|$)/.test(request.url())) modules.push(request.url());
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.goto('/');
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  const root = page.locator('.streaik-theme');
  const body = page.locator('body');
  const bodyFont = await body.evaluate(element => getComputedStyle(element).fontFamily);
  const bodyMargin = await body.evaluate(element => getComputedStyle(element).margin);
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('A draft to keep across themes');
  const settings = await openSettings(page);
  await settings.getByRole('tab', { name: 'Theme', exact: true }).click();
  expect(modules).toEqual([]);

  const picker = settings.getByRole('combobox', { name: 'Theme', exact: true });
  const close = settings.getByRole('button', { name: 'Close', exact: true });
  await selectTheme(page, picker, 'material');
  await expect(settings).toBeVisible();
  await expect(picker).toBeFocused();
  await expect(close).toHaveClass(/\bMuiButton-root\b/);
  await expect(root).toHaveCSS('background-color', 'rgb(250, 248, 255)');
  expect(modules.some(url => /\/material\.tsx/.test(url))).toBe(true);
  expect(modules.some(url => /\/MaterialChart\.tsx/.test(url))).toBe(false);

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('background-color', 'rgb(21, 19, 28)');
  const themeTab = settings.getByRole('tab', { name: 'Theme', exact: true });
  await themeTab.press('Home');
  const general = settings.getByRole('tab', { name: 'General', exact: true, selected: true });
  await expect(general).toBeFocused();
  await selectDropdown(page, settings.getByRole('combobox', { name: 'Color mode', exact: true }), 'Light');
  await expect(root).toHaveCSS('background-color', 'rgb(250, 248, 255)');

  await close.hover();
  await expect(settings.getByRole('tooltip')).toHaveText('Close');
  await close.click();
  await expect(message).toHaveValue('A draft to keep across themes');
  await expect(message).toHaveClass(/\bMuiOutlinedInput-input\b/);
  await page.setViewportSize({ width: 375, height: 720 });
  await expect(message).toHaveCSS('resize', 'vertical');
  const composer = page.getByRole('form', { name: 'Message composer', exact: true });
  await expect.poll(async () => {
    const form = await composer.boundingBox();
    const input = await message.boundingBox();
    return form && input ? Math.abs(form.width - input.width) : Infinity;
  }).toBeLessThanOrEqual(3);

  await openSettings(page);
  await settings.getByRole('tab', { name: 'Theme', exact: true }).click();
  await selectTheme(page, picker, 'shadcn');
  await expect(root).toHaveAttribute('data-theme', 'shadcn');
  await expect(root.locator('.MuiButton-root')).toHaveCount(0);
  await expect(body).toHaveCSS('font-family', bodyFont);
  await expect(body).toHaveCSS('margin', bodyMargin);
  await close.click();
  await expect(message).toHaveValue('A draft to keep across themes');
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);

  await openSettings(page);
  await settings.getByRole('tab', { name: 'Theme', exact: true }).click();
  await selectTheme(page, picker, 'material');
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'material');
  await expect(root).toHaveCSS('background-color', 'rgb(250, 248, 255)');
});

test('Material switches and readonly inputs keep their accessible names and native behavior', async ({ page }) => {
  await openTheme(page, 'material', 'dark', agentsFixture);
  const settings = await openSettings(page);
  await settings.getByRole('tab', { name: 'Routes', exact: true }).click();
  const panel = settings.getByRole('tabpanel', { name: 'Routes', exact: true });
  await expect(panel.getByRole('textbox', { name: 'Agents URL', exact: true })).toHaveAttribute('readonly', '');
  const agents = panel.getByRole('switch', { name: 'Agents', exact: true });
  await expect(agents).toHaveClass(/\bMuiSwitch-input\b/);
  await expect(agents).toBeChecked();
  await agents.press('Space');
  await expect(agents).not.toBeChecked();
});

test('Ant Design switches and readonly inputs keep their accessible names and behavior', async ({ page }) => {
  await openTheme(page, 'antdesign', 'dark', agentsFixture);
  const settings = await openSettings(page);
  await settings.getByRole('tab', { name: 'Routes', exact: true }).click();
  const panel = settings.getByRole('tabpanel', { name: 'Routes', exact: true });
  await expect(panel.getByRole('textbox', { name: 'Agents URL', exact: true })).toHaveAttribute('readonly', '');
  const agents = panel.getByRole('switch', { name: 'Agents', exact: true });
  await expect(agents).toHaveClass(/\bant-switch\b/);
  await expect(agents).toBeChecked();
  await agents.press('Space');
  await expect(agents).not.toBeChecked();
});

function tabContrast(tab: Locator) {
  return tab.evaluate(element => {
    const style = getComputedStyle(element);
    const background = style.backgroundColor === 'rgba(0, 0, 0, 0)'
      ? getComputedStyle(element.closest('[role=tablist]')!).backgroundColor
      : style.backgroundColor;
    const luminance = (color: string) => {
      const [r, g, b] = color.match(/[\d.]+/g)!.map(channel => {
        const s = Number(channel) / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [fg, bg] = [luminance(style.color), luminance(background)];
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`HTML settings and agent source tabs have readable contrast in ${scheme} mode`, async ({ page }) => {
    await openTheme(page, 'html', scheme, agentsFixture);
    const settings = await openSettings(page);
    const theme = settings.getByRole('tab', { name: 'Theme', exact: true, selected: false });
    expect.soft(await tabContrast(theme), 'Inactive Settings tab contrast').toBeGreaterThanOrEqual(4.5);
    await theme.click();
    expect(await tabContrast(settings.getByRole('tab', { name: 'Theme', exact: true, selected: true }))).toBeGreaterThanOrEqual(4.5);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();

    await page.getByRole('navigation', { name: 'Chat navigation' }).getByRole('button', { name: 'Agents', exact: true }).click();
    const sources = page.getByRole('tablist', { name: 'Agent sources', exact: true });
    const favorites = sources.getByRole('tab', { name: 'Favorites', exact: true, selected: false });
    expect(await tabContrast(favorites), 'Inactive Agent sources tab contrast').toBeGreaterThanOrEqual(4.5);
  });
}
