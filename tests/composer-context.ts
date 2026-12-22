import { expect, type Page } from '@playwright/test';

export async function openComposerContext(page: Page, name: 'Skills' | 'Model Context') {
  await page.getByRole('button', { name: 'Add to message', exact: true }).click();
  const item = page.getByRole('menuitem', { name, exact: true });
  if (await item.getAttribute('aria-haspopup') === 'menu') {
    await item.press('ArrowRight');
    await page.getByRole('menuitem', { name: 'More…', exact: true }).click();
  } else await item.click();
  return page.getByRole('dialog', { name, exact: true });
}

export async function openComposerPlugin(page: Page, name: string, addLabel = 'Add to message') {
  await page.getByRole('button', { name: addLabel, exact: true }).click();
  const menu = page.getByRole('menuitem', { name: 'Plugins', exact: true });
  await expect(menu.locator('svg')).toHaveCount(1);
  await menu.press('ArrowRight');
  return page.getByRole('menuitem', { name, exact: true });
}
