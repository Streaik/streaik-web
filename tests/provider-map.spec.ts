import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { faviconEndpoint, iconResponse } from './icon-fixtures';

const directory = JSON.parse(readFileSync('packages/chat/src/provider-directory.json', 'utf8')) as {
  providers: { country?: string }[];
};
const singapore = directory.providers.filter(p => p.country === 'SG').length;

test.beforeEach(async ({ page }) => {
  await page.route(faviconEndpoint, route => route.fulfill(iconResponse));
});

test('provider map works offline and selecting a polygon preserves the other filters', async ({ page, context }) => {
  await page.addInitScript(() => localStorage.setItem('streaik.theme', 'html'));
  await page.goto('/providers');
  const cards = page.getByRole('tab', { name: 'Cards', exact: true });
  const map = page.getByRole('tab', { name: 'Map', exact: true });
  await expect(cards).toHaveAttribute('aria-selected', 'true');
  await expect(cards).toHaveText('');
  await expect(map).toHaveText('');
  const search = page.getByRole('searchbox', { name: 'Search providers' });
  const region = page.getByLabel('AI region', { exact: true });
  await region.selectOption('World');
  await search.fill('valuab artific');
  const builders = page.getByRole('tab', { name: /^Model builder \(/ });
  await builders.click();
  await expect(page.getByRole('heading', { name: 'OpenAI', exact: true })).toBeVisible();
  await context.setOffline(true);
  await cards.press('ArrowDown');
  await expect(map).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.provider-world circle')).toHaveCount(0);
  await expect(page.getByRole('article')).toHaveCount(0);
  await page.getByRole('button', { name: 'United States: 1 provider', exact: true }).press('Enter');
  await expect(cards).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Country of origin')).toHaveValue('US');
  await expect(search).toHaveValue('valuab artific');
  await expect(region).toHaveValue('World');
  await expect(builders).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('article')).toHaveCount(1);
  await map.click();
  await page.getByRole('tab', { name: 'Enabled (0)' }).click();
  await expect(page.locator('.provider-world path[fill-opacity="0.13"]')).toHaveCount(175);
  await expect(page.getByRole('button', { name: 'United States: 0 providers' })).toBeVisible();
  await expect(page.locator('.provider-results .catalog-empty')).toHaveCount(0);
});

for (const theme of ['shadcn', 'fluent', 'material', 'bootstrap', 'antdesign']) {
  test(`provider map uses ${theme} localized hints and a dot returns to filtered cards`, async ({ page }) => {
    await page.addInitScript(value => {
      localStorage.setItem('streaik.theme', value);
      localStorage.setItem('streaik.language', 'nl');
    }, theme);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/providers');
    await expect(page.locator(`.catalog-tabs[data-themed-tabs="${theme}"]`)).toBeVisible();
    await page.getByRole('tab', { name: 'Wereldkaart', exact: true }).click();
    const label = `Singapore: ${singapore} providers`;
    const dot = page.getByRole('button', { name: label, exact: true });
    await expect(dot).toBeVisible();
    await expect(page.locator('.provider-world')).toBeInViewport();
    await dot.hover();
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    await dot.click();
    await expect(page.getByRole('tab', { name: 'Kaarten', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.provider-world')).toHaveCount(0);
    await expect(page.getByRole('article')).toHaveCount(Math.min(48, singapore));
    await expect(page.getByRole('article').first().locator('.catalog-card-title p')).toHaveText('Singapore');
  });
}
