import { expect, test } from '@playwright/test';

test('the conversation footer shows a fixed build stamp on desktop only', async ({ page }) => {
  await page.goto('/');

  const stamp = page.locator('.chat-build-stamp');
  await expect(stamp).toHaveText(/^\d{6}\.(?:[01]\d|2[0-3])[0-5]\d$/);
  await expect(stamp).toBeInViewport({ ratio: 1 });
  const version = await stamp.innerText();

  await page.clock.setFixedTime(new Date('2000-01-01T00:00:00Z'));
  await page.reload();
  await expect(stamp).toHaveText(version);

  await page.setViewportSize({ width: 360, height: 640 });
  await expect(stamp).toBeHidden();
  await expect(page.locator('.chat-disclaimer')).toBeVisible();

  await page.goto('/models');
  await expect(page.locator('.chat-disclaimer')).toHaveAttribute('hidden', '');
});
