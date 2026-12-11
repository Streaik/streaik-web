import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

const agentsFixture = 'http://localhost:15175/';

async function openTheme(page: Page, theme: 'bootstrap' | 'fluent' | 'html', scheme: 'light' | 'dark', url = '/') {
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
