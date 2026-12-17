import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=', 'base64');

async function openThemeSettings(page: Page) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'Theme', exact: true }).click();
  return settings.getByRole('tabpanel', { name: 'Theme', exact: true });
}

test('chat backgrounds are local, adjustable, replaceable, and clearable', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.goto('/');
  const backdrop = page.locator('.chat-main > .chat-backdrop');
  let theme = await openThemeSettings(page);
  await expect(backdrop).toHaveCount(0);
  await expect(theme.getByRole('slider', { name: 'Opacity' })).toHaveCount(0);

  const chooser = page.waitForEvent('filechooser');
  await theme.getByRole('button', { name: 'Choose image', exact: true }).click();
  await (await chooser).setFiles({ name: 'one.png', mimeType: 'image/png', buffer: png });
  const slider = theme.getByRole('slider', { name: 'Opacity' });
  await expect(slider).toHaveValue('25');
  await expect(backdrop).toHaveCSS('opacity', '0.25');
  await expect(backdrop).toHaveCSS('background-image', /^url\("blob:/);
  await expect(backdrop).toHaveCSS('pointer-events', 'none');
  const first = await theme.locator('.chat-background-actions img').getAttribute('src');
  await slider.fill('60');
  await expect(slider).toHaveAttribute('aria-valuetext', '60%');
  await expect(backdrop).toHaveCSS('opacity', '0.6');

  const canceled = page.waitForEvent('filechooser');
  await theme.getByRole('button', { name: 'Change background' }).click();
  await (await canceled).setFiles([]);
  const file = theme.locator('input[type=file]');
  await file.setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
  await expect(theme.getByRole('alert')).toContainText('Invalid background image');
  await expect(theme.locator('.chat-background-actions img')).toHaveAttribute('src', first!);

  await file.setInputFiles({ name: 'two.png', mimeType: 'image/png', buffer: png });
  await expect(theme.locator('.chat-background-actions img')).not.toHaveAttribute('src', first!);
  await expect(theme.getByRole('alert')).toHaveCount(0);
  await expect(backdrop).toHaveCSS('opacity', '0.6');

  await page.goto('/images');
  await expect(page.locator('.chat-shell')).toHaveAttribute('data-view', 'images');
  await expect(backdrop).toBeHidden();
  await page.goto('/');
  await expect(backdrop).toBeVisible();
  await expect(backdrop).toHaveCSS('opacity', '0.6');
  theme = await openThemeSettings(page);
  await theme.getByRole('button', { name: 'Clear background' }).click();
  await expect(backdrop).toHaveCount(0);
  await expect(theme.getByRole('slider', { name: 'Opacity' })).toHaveCount(0);
  await page.reload();
  theme = await openThemeSettings(page);
  await expect(theme.getByRole('button', { name: 'Choose image', exact: true })).toBeEnabled();
  await expect(backdrop).toHaveCount(0);
});
