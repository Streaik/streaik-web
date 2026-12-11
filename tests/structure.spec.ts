import { expect, test } from '@playwright/test';
import { selectKeyProvider } from './provider-key-picker';

test('Structure is pinnable from More and passes saved schemas and Effort to API Chat', async ({ page }) => {
  test.setTimeout(60_000);
  const model = 'openai/gpt-6-luna';
  const generated = { type: 'json_schema', name: 'ticket', strict: true, schema: {
    type: 'object', properties: { subject: { type: 'string' } }, required: ['subject'], additionalProperties: false,
  } };
  await page.route('**/gateway/v1/models*', route => route.fulfill({ json: { data: [{ id: model }] } }));
  const turns: Record<string, unknown>[] = [];
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON();
    const draft = JSON.stringify(body).includes('Make a ticket');
    const reply = draft ? JSON.stringify(generated) : body.response_format ? '{"subject":"printer"}' : 'Hello';
    if (body.response_format) turns.push(body);
    const frames = [{ type: 'start', messageId: 'answer' }, { type: 'text-start', id: 'answer' },
      { type: 'text-delta', id: 'answer', delta: reply }, { type: 'text-end', id: 'answer' }, { type: 'finish', finishReason: 'stop' }];
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto('/');
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  async function addKey() {
    await page.getByRole('button', { name: 'Account menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
    await settings.getByRole('tab', { name: 'API keys', exact: true }).click();
    const keys = settings.getByRole('tabpanel', { name: 'API keys', exact: true });
    await keys.getByRole('button', { name: 'Add API key', exact: true }).click();
    await selectKeyProvider(keys, 'OpenAI');
    await keys.getByLabel('API key', { exact: true }).fill('test-openai-key');
    await keys.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(keys.getByRole('status')).toHaveText('Provider key saved.');
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
  }
  await addKey();
  const chatSettings = page.getByRole('button', { name: 'Chat settings', exact: true });
  const closeChatSettings = settings.getByRole('button', { name: 'Close chat settings' });
  await chatSettings.click();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Structure', exact: true }).click();
  await closeChatSettings.click();

  const more = page.getByRole('button', { name: 'More pages' });
  await more.click();
  await page.getByRole('menuitem', { name: 'Pin Structure', exact: true }).click();
  await more.click();
  await page.getByRole('menuitem', { name: 'Unpin Structure', exact: true }).click();
  await more.click();
  await page.getByRole('menuitem', { name: 'Structure', exact: true }).click();
  await expect(page).toHaveURL(/\/structure$/);
  await expect(page.getByRole('heading', { name: 'Structure', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add structure' }).click();
  let editor = page.getByRole('dialog', { name: 'New structure' });
  await editor.getByRole('textbox', { name: 'AI', exact: true }).fill('Make a ticket');
  await editor.getByRole('button', { name: 'Draft', exact: true }).click();
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('ticket');
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('article', { name: 'ticket', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add structure' }).click();
  await editor.getByLabel('Name', { exact: true }).fill('ticket');
  await editor.getByRole('button', { name: 'Field', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Field', exact: true }).fill('subject');
  await editor.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(editor.getByRole('status')).toHaveText('Valid');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();

  await page.reload();
  const card = page.getByRole('article', { name: 'ticket', exact: true });
  await expect(card).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search structure' });
  await search.fill('missing');
  await expect(card).toHaveCount(0);
  await search.clear();
  await card.getByRole('button', { name: 'Edit' }).click();
  editor = page.getByRole('dialog', { name: 'Edit structure' });
  await editor.getByLabel('Description', { exact: true }).fill('Support ticket');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card.getByText('Support ticket')).toBeVisible();

  await page.goto('/');
  // The schema survives a reload; a BYOK session key intentionally does not.
  await addKey();
  await expect(page.getByRole('button', { name: 'Model', exact: true })).toBeEnabled();
  await chatSettings.click();
  await settings.getByRole('combobox', { name: 'Structure', exact: true }).selectOption({ label: 'ticket' });
  await settings.getByRole('combobox', { name: 'Effort', exact: true }).selectOption('high');
  await closeChatSettings.click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Extract the subject: printer');
  await composer.press('Enter');
  await expect.poll(() => turns.length).toBe(1);
  expect(turns[0].response_format).toEqual({ ...generated, description: 'Support ticket' });
  expect(turns[0].reasoning).toBe('high');

  await page.goto('/structure');
  await card.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete structure' }).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(card).toHaveCount(0);
});

test.describe('Dutch', () => {
  test.use({ locale: 'nl-NL' });
  test('localizes Structure without translating its slug', async ({ page }) => {
    await page.goto('/structure');
    await expect(page.getByRole('heading', { name: 'Structuur', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Structuur toevoegen' })).toBeVisible();
  });
});
