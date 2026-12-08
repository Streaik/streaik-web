import { expect, test } from '@playwright/test';
import { selectKeyProvider } from './provider-key-picker';

test('hosted Skill Discovery fields share a desktop row and fit on mobile', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('streaik.theme', 'bootstrap'));
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: 'openai/gpt-4.1-mini' }] } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'API keys', exact: true }).click();
  const keys = settings.getByRole('tabpanel', { name: 'API keys', exact: true });
  await keys.getByRole('button', { name: 'Add API key', exact: true }).click();
  await selectKeyProvider(keys, 'OpenAI');
  await keys.getByLabel('API key', { exact: true }).fill('test-openai-key');
  await keys.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(keys.getByRole('status')).toHaveText('Provider key saved.');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  const model = page.getByRole('button', { name: 'Model', exact: true });
  await expect(model).toBeEnabled();
  if (await model.textContent() !== 'gpt-4.1-mini') {
    await model.click();
    await page.getByRole('option', { name: 'gpt-4.1-mini', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await settings.getByRole('tab', { name: 'Tools', exact: true }).click();
  const discovery = settings.getByRole('region', { name: 'Skill Discovery', exact: true });
  await discovery.getByRole('switch', { name: 'Skill Discovery', exact: true }).check();
  const execution = discovery.getByRole('combobox', { name: 'Execution', exact: true });
  const approval = discovery.getByRole('combobox', { name: 'Require approval', exact: true });
  const selector = discovery.getByRole('button', { name: 'Model', exact: true });
  await expect(approval).toBeVisible();
  await expect(approval).toBeDisabled();
  await execution.selectOption('hosted');
  await expect(approval).toBeEnabled();
  await expect(approval).toHaveValue('default');
  await expect(selector).toHaveText('Default');
  const boxes = async () => Promise.all([execution, selector, approval].map(field => field.boundingBox()));
  const [first, second, third] = (await boxes()).map(box => box!);
  expect(first.x).toBeLessThan(second.x);
  expect(second.x).toBeLessThan(third.x);
  expect(Math.abs(first.y - third.y)).toBeLessThan(2);
  await approval.selectOption('never');
  await discovery.getByRole('switch', { name: 'Read-only', exact: true }).check();

  await page.setViewportSize({ width: 375, height: 800 });
  await expect(approval).toHaveValue('never');
  const [mobileFirst, , mobileLast] = (await boxes()).map(box => box!);
  expect(mobileLast.y).toBeGreaterThan(mobileFirst.y);
  expect(mobileLast.x + mobileLast.width).toBeLessThanOrEqual(375);
  await execution.selectOption('client');
  await expect(approval).toBeVisible();
  await expect(approval).toBeDisabled();
  await expect(approval).toHaveValue('never');
  await execution.selectOption('hosted');
  await expect(approval).toBeEnabled();
  await expect(approval).toHaveValue('never');
  await expect(discovery.getByRole('switch', { name: 'Read-only', exact: true })).toBeChecked();
  const dateTime = settings.getByRole('region', { name: 'Date time', exact: true });
  await dateTime.getByRole('switch', { name: 'Date time', exact: true }).check();
  const dateTimeApproval = dateTime.getByRole('combobox', { name: 'Require approval', exact: true });
  await expect(dateTimeApproval).toBeVisible();
  await expect(dateTimeApproval).toBeDisabled();
  await dateTime.getByRole('combobox', { name: 'Execution', exact: true }).selectOption('hosted');
  await expect(dateTimeApproval).toBeEnabled();
});
