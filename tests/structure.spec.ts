import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { selectKeyProvider } from './provider-key-picker';
import { zipFixture } from './office-text-fixtures';

async function addKey(page: Page) {
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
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

const stream = (frames: object[]) => ({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
  body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
const textFrames = (delta: string, id = 'text') => [
  { type: 'text-start', id }, { type: 'text-delta', id, delta }, { type: 'text-end', id }, { type: 'finish', finishReason: 'stop' },
];

test('Structure is pinnable from More and passes saved schemas and Effort to API Chat', async ({ page }) => {
  test.setTimeout(60_000);
  const model = 'openai/gpt-6-luna';
  const generated = { type: 'json_schema', name: 'ticket', strict: true, schema: {
    type: 'object', properties: { subject: { type: 'string' } }, required: ['subject'], additionalProperties: false,
  } };
  await page.route('**/gateway/v1/models*', route => route.fulfill({ json: { data: [{ id: model }] } }));
  const turns: Record<string, unknown>[] = [];
  const raw = '{"subject":"printer"}';
  const ordinary = '{"subject":"ordinary"}';
  const incomplete = '{"subject":"truncated"';
  let replay: { metadata?: object; parts: { text?: string }[] } | undefined;
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON();
    const prompt = body.messages.at(-1)?.parts[0]?.text ?? '';
    const reply = prompt.includes('Make a ticket') ? JSON.stringify(generated) : prompt.includes('Truncate') ? incomplete
      : body.response_format ? raw : ordinary;
    if (prompt === 'Show plain JSON') replay = body.messages.find((message: NonNullable<typeof replay>) => message.parts.some(part => part.text === raw));
    if (body.response_format) turns.push(body);
    await route.fulfill(stream([{ type: 'start', messageId: 'answer' }, ...textFrames(reply)]));
  });
  await page.goto('/');
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await addKey(page);
  const chatSettings = page.getByRole('button', { name: 'Chat settings', exact: true });
  const closeChatSettings = settings.getByRole('button', { name: 'Close chat settings' });
  await chatSettings.click();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Structure', exact: true }).click();
  await closeChatSettings.click();

  const nav = page.getByRole('navigation', { name: 'Chat navigation' });
  const more = nav.getByRole('button', { name: 'More pages' });
  const skills = nav.getByRole('button', { name: 'Skills', exact: true });
  const pinnedStructure = nav.getByRole('button', { name: 'Structure', exact: true });
  const structure = page.getByRole('menuitem', { name: 'Structure', exact: true });
  const skillsGlyph = await skills.locator('svg').innerHTML();
  await more.click();
  const structureGlyph = await structure.locator('svg').innerHTML();
  expect(structureGlyph).not.toBe(skillsGlyph);
  await page.getByRole('menuitem', { name: 'Pin Structure', exact: true }).click();
  expect(await pinnedStructure.locator('svg').innerHTML()).toBe(structureGlyph);
  await more.click();
  await page.getByRole('menuitem', { name: 'Unpin Structure', exact: true }).click();
  await more.click();
  await structure.click();
  await expect(page).toHaveURL(/\/structure$/);
  await expect(page.getByRole('heading', { name: 'Structure', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(0);
  const add = page.getByRole('button', { name: 'Add structure', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search structure' });
  await expect(search).toHaveCount(0);
  await expect(page.getByText('No structures yet.', { exact: true })).toHaveCount(0);
  await add.click();
  await expect(page.getByRole('menuitem')).toHaveText(['New', 'Import']);
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  let editor = page.getByRole('dialog', { name: 'New structure' });
  await editor.getByRole('textbox', { name: 'AI', exact: true }).fill('Make a ticket');
  await editor.getByRole('button', { name: 'Draft', exact: true }).click();
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('ticket');
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('article', { name: 'ticket', exact: true })).toHaveCount(0);
  await expect(add).toBeFocused();
  await add.click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  await editor.getByLabel('Name', { exact: true }).fill('ticket');
  await editor.getByRole('button', { name: 'Field', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Field', exact: true }).fill('subject');
  await editor.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(editor.getByRole('status')).toHaveText('Valid');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();

  await page.reload();
  const card = page.getByRole('article', { name: 'ticket', exact: true });
  await expect(card).toBeVisible();
  await search.fill('missing');
  await expect(card).toHaveCount(0);
  await expect(page.getByText('No matches.', { exact: true })).toBeVisible();
  await expect(search).toBeVisible();
  await search.clear();
  await card.getByRole('button', { name: 'Edit' }).click();
  editor = page.getByRole('dialog', { name: 'Edit structure' });
  await editor.getByLabel('Description', { exact: true }).fill('Support ticket');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card.getByText('Support ticket')).toBeVisible();

  await page.goto('/');
  // The schema survives a reload; a BYOK session key intentionally does not.
  await addKey(page);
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

  const block = page.locator('.chat-json-block');
  await expect(block.getByRole('tab', { name: 'JSON', selected: true })).toBeVisible();
  await expect(block.getByRole('searchbox', { name: 'Search JSON' })).toBeVisible();
  await block.getByRole('tab', { name: 'Code' }).click();
  await expect(block.getByRole('tabpanel', { name: 'Code' }).locator('code')).toHaveText(raw);
  await chatSettings.click();
  await settings.getByRole('combobox', { name: 'Structure', exact: true }).selectOption('');
  await closeChatSettings.click();
  await composer.fill('Show plain JSON');
  await composer.press('Enter');
  await expect(page.getByText(ordinary, { exact: true })).toBeVisible();
  await expect(block).toHaveCount(1);
  expect(replay?.parts).toContainEqual(expect.objectContaining({ text: raw }));
  expect(replay?.metadata).not.toHaveProperty('structuredOutput');

  await chatSettings.click();
  await settings.getByRole('combobox', { name: 'Structure', exact: true }).selectOption({ label: 'ticket' });
  await closeChatSettings.click();
  await composer.fill('Truncate this output');
  await composer.press('Enter');
  await expect(page.getByText(incomplete, { exact: true })).toBeVisible();
  await expect(block).toHaveCount(1);

  await page.goto('/structure');
  await card.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete structure' }).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(search).toHaveCount(0);
  await expect(page.getByText('No structures yet.', { exact: true })).toHaveCount(0);
});

test('Structure imports multiple files from its menu and uses an imported schema in chat', async ({ page }) => {
  test.setTimeout(60_000);
  const model = 'openai/gpt-6-luna';
  const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false };
  const metadata = { name: 'chat_answer', strict: true, description: 'A chat answer', schema };
  const turns: unknown[] = [];
  await page.route('**/gateway/v1/models*', route => route.fulfill({ json: { data: [{ id: model }] } }));
  await page.route('**/gateway/api/chat', route => {
    const { response_format } = route.request().postDataJSON();
    if (response_format) turns.push(response_format);
    return route.fulfill(stream(textFrames('{"answer":"ready"}')));
  });
  await page.goto('/structure');
  const add = page.getByRole('button', { name: 'Add structure', exact: true });
  await expect(add).toBeEnabled();
  await add.press('Enter');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
  const archive = await zipFixture({ 'My exported schema.json': JSON.stringify(schema) });
  await (await chooser).setFiles([
    { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') },
    { name: 'chat-completions.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      response_format: { type: 'json_schema', json_schema: metadata },
    })) },
    { name: 'aihappey-structuredOutputs.zip', mimeType: 'application/zip', buffer: archive },
  ]);
  const overview = page.getByRole('region', { name: 'Structure', exact: true });
  await expect(overview.getByRole('alert')).toHaveText('Could not import broken.json: Invalid JSON.');
  await expect(overview.getByRole('article', { name: 'chat_answer' })).toBeVisible();
  await expect(overview.getByRole('article', { name: 'My_exported_schema' })).toBeVisible();
  await expect(overview.getByRole('searchbox')).toBeVisible();
  await expect(overview.getByRole('status')).toHaveCount(0);
  await page.reload();
  await expect(overview.getByRole('article')).toHaveCount(2);
  await expect(overview.getByRole('alert')).toHaveCount(0);

  await page.goto('/');
  await addKey(page);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await settings.getByRole('combobox', { name: 'Structure', exact: true }).selectOption({ label: metadata.name });
  await settings.getByRole('button', { name: 'Close chat settings' }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Answer with the imported structure.');
  await composer.press('Enter');
  await expect.poll(() => turns).toEqual([{ type: 'json_schema', ...metadata }]);

  const name = 'Structured answer agent';
  const agentMetadata = { ...metadata, name: 'agent_answer' };
  const agents = page.getByRole('button', { name: 'Agents', exact: true });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await agents.click();
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  const agentFile = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
  await (await agentFile).setFiles({ name: 'agent.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    name, description: 'An answer agent', instructions: 'Answer', model: { id: model },
    responseFormat: { type: 'json_schema', json_schema: agentMetadata },
  })) });
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  const picker = editor.getByRole('combobox', { name: 'Structure', exact: true });
  await expect(picker.locator('option:checked')).toHaveText(agentMetadata.name);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  const card = page.getByRole('article', { name, exact: true });
  const launch = card.getByRole('link', { name: `Chat with ${name}`, exact: true });
  await launch.click();
  await composer.fill('Use the agent schema.');
  await send.click();
  await expect.poll(() => turns.at(1)).toEqual({ type: 'json_schema', ...agentMetadata });

  await agents.click();
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  await picker.selectOption('');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await launch.click();
  await composer.fill('Use the Chat Settings schema.');
  await send.click();
  await expect.poll(() => turns.at(2)).toEqual({ type: 'json_schema', ...metadata });
});

test('the chat Structure tool saves an object directly and JSON fences use the searchable preview', async ({ page }) => {
  const model = 'openai/gpt-6-luna';
  const input = { name: 'invoice', description: 'An invoice to process', strict: true, schema: {
    type: 'object', properties: { number: { type: 'string' } }, required: ['number'], additionalProperties: false,
  } };
  const json = '{"number":"INV-1"}';
  const markdown = ['Saved the invoice structure.', `\`\`\`JSON\n${json}\n\`\`\``, '```json\n{"bad":}\n```', '```json\n{"open":true}'].join('\n\n');
  const name = 'local_structure_create';
  const toolCallId = 'create-invoice';
  type Request = { tools?: { name: string; inputSchema: object }[]; messages: { parts: { output?: unknown; toolCallId?: string }[] }[] };
  const requests: Request[] = [];
  await page.route('**/gateway/v1/models*', route => route.fulfill({ json: { data: [{ id: model }] } }));
  await page.route('**/gateway/api/chat', route => {
    const request: Request = route.request().postDataJSON();
    if (request.messages.some(message => message.parts.some(part => part.toolCallId === toolCallId))) {
      requests.push(request);
      return route.fulfill(stream(textFrames(markdown)));
    }
    // The separate conversation naming request does not advertise this tool.
    if (!request.tools?.some(tool => tool.name === name)) return route.fulfill(stream(textFrames('Invoice chat')));
    requests.push(request);
    return route.fulfill(stream([{ type: 'start', messageId: 'invoice-reply' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId, toolName: name, input, dynamic: true, providerExecuted: false },
      { type: 'tool-approval-request', toolCallId, approvalId: 'invoice-review', signature: 'fixture-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ]));
  });
  await page.goto('/');
  await addKey(page);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openChatSettings = page.getByRole('button', { name: 'Chat settings', exact: true });
  const closeChatSettings = settings.getByRole('button', { name: 'Close chat settings' });
  await openChatSettings.click();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Structure', exact: true }).click();
  await closeChatSettings.click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Create an invoice structure');
  await composer.press('Enter');
  const review = page.getByRole('dialog', { name: 'Approve tool execution', exact: true });
  await review.getByRole('button', { name: 'Approve and run', exact: true }).click();
  await expect(page.getByText('Saved the invoice structure.', { exact: true })).toBeVisible();
  expect(requests[0].tools?.find(tool => tool.name === name)?.inputSchema).toMatchObject({ properties: { schema: { type: 'object' } } });
  expect(requests[1].messages.flatMap(message => message.parts).find(part => part.output)?.output).toMatchObject({
    structuredContent: { success: true, id: expect.any(String), name: input.name, description: input.description },
  });

  const block = page.locator('.chat-json-block');
  const search = block.getByRole('searchbox', { name: 'Search JSON' });
  await expect(block.getByRole('tab', { name: 'JSON', selected: true })).toBeVisible();
  await search.fill('INV-1');
  await expect(block).toContainText('INV-1');
  await block.getByRole('tab', { name: 'Code', exact: true }).click();
  await expect(block.getByRole('tabpanel', { name: 'Code' }).locator('code')).toHaveText(json);
  await expect(page.locator('pre > code.language-json', { hasText: '{"bad":}' })).toBeVisible();
  await expect(page.locator('pre > code.language-json', { hasText: '{"open":true}' })).toBeVisible();

  await openChatSettings.click();
  await expect(settings.getByRole('combobox', { name: 'Structure', exact: true }).locator('option', { hasText: input.name })).toHaveCount(1);
  await page.goto('/structure');
  const item = page.getByRole('article', { name: input.name, exact: true });
  await expect(item.getByText(input.description)).toBeVisible();
});

test.describe('Dutch', () => {
  test.use({ locale: 'nl-NL' });
  test('localizes Structure without translating its slug', async ({ page }) => {
    await page.goto('/structure');
    await expect(page.getByRole('heading', { name: 'Structuur', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Structuur toevoegen' })).toBeVisible();
  });
});
