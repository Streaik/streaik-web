import { expect, test } from '@playwright/test';
import { selectKeyProvider } from './provider-key-picker';

test('hosted Extraction follows File read and persists its three rows independently of the local plugin', async ({ page }) => {
  await page.route('**/gateway/v1/models*', route => route.fulfill({ json: { data: [{ id: 'openai/test', type: 'language' }] } }));
  await page.goto('/');
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const open = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  };
  await open();
  const card = settings.getByRole('region', { name: 'Extraction', exact: true });
  await expect(card).toBeVisible();
  expect(await card.evaluate(node => node.previousElementSibling?.querySelector('h3')?.textContent)).toBe('File read');
  await expect(settings.getByRole('switch', { name: 'File read', exact: true })).not.toBeChecked();
  await expect(card.getByRole('switch')).toBeDisabled();
  await expect(card.locator('.agent-field')).toHaveCount(0);
  await page.goto('/structure');
  await page.getByRole('button', { name: 'Add structure', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'New structure' });
  await editor.getByLabel('Name', { exact: true }).fill('ticket');
  await editor.getByRole('button', { name: 'Field', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Field', exact: true }).fill('subject');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('article', { name: 'ticket', exact: true })).toBeVisible();
  await page.goto('/');
  await open();
  await expect(card.getByRole('switch')).toBeEnabled();
  await card.getByRole('switch').check();
  await expect(card.getByLabel('Fields', { exact: true })).toContainText('ticket');
  await expect(card.locator('.agent-field > label')).toHaveText(['Execution', 'Model', 'Fields', 'Reference date', 'Reasoning', 'Max output tokens']);
  const positions = await card.locator('.agent-field').evaluateAll(fields => fields.map(field => field.getBoundingClientRect()));
  for (const i of [0, 2, 4]) {
    expect(positions[i].left).toBeLessThan(positions[i + 1].left);
    expect(positions[i].bottom).toBeCloseTo(positions[i + 1].bottom, 0);
    if (i) expect(positions[i].top).toBeGreaterThan(positions[i - 2].bottom);
  }
  await expect(card).toContainText('Current model');
  await card.getByLabel('Reference date').fill('2026-03-20');
  await card.getByLabel('Max output tokens').fill('420');
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await expect(settings.getByRole('switch', { name: 'Extraction', exact: true })).not.toBeChecked();
  await page.reload();
  await open();
  await expect(card.getByLabel('Reference date')).toHaveValue('2026-03-20');
  await expect(card.getByLabel('Max output tokens')).toHaveValue('420');
});

test('client Wait is in API Chat context and joins a browser job without a second approval', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: 'openai/gpt-6-astra' }] } }));
  const requests: { tools: { name: string; async?: boolean }[]; messages: { metadata?: Record<string, unknown> }[] }[] = [];
  const name = 'get_current_date_time';
  const waitName = 'wait_for_tasks';
  const items = [
    { type: 'function_call', call_id: 'call_clock', name, async: true, arguments: '{"task_handle":"clock"}' },
    { type: 'function_call', call_id: 'call_wait', name: waitName, arguments: '{"task_handles":["clock"]}' },
  ];
  await page.route('**/gateway/api/chat', async route => {
    const round = requests.push(route.request().postDataJSON());
    const frames = round === 1 ? [
      { type: 'start', messageId: 'clock-turn' }, { type: 'start-step' },
      ...items.flatMap((item, index) => [
        { type: 'tool-input-available', toolCallId: item.call_id, toolName: item.name, input: JSON.parse(item.arguments), dynamic: true },
        { type: 'tool-approval-request', toolCallId: item.call_id, approvalId: `approval-${index}` },
      ]),
      { type: 'message-metadata', messageMetadata: { streaikNativeAsyncTurn: { id: 'native-round-1', items } } },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ] : [
      { type: 'start', messageId: 'clock-turn' }, { type: 'start-step' }, { type: 'text-start', id: 'answer' },
      { type: 'text-delta', id: 'answer', delta: 'Browser clock received.' }, { type: 'text-end', id: 'answer' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'stop' },
    ];
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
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
  if (await model.textContent() !== 'gpt-6-astra') {
    await model.click();
    await page.getByRole('option', { name: 'gpt-6-astra', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('region', { name: 'Wait', exact: true }).getByLabel('Wait', { exact: true }).check();
  const clock = settings.getByRole('region', { name: 'Date time', exact: true });
  await clock.getByLabel('Date time', { exact: true }).check();
  await settings.getByRole('tab', { name: 'Configuration', exact: true }).click();
  await settings.getByRole('switch', { name: `Async: ${name}`, exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  await context.getByRole('tab', { name: 'Tools (2)', exact: true }).click();
  await expect(context.getByRole('heading', { name: waitName, exact: true })).toBeVisible();
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message' });
  await composer.fill('Run the browser clock.');
  await composer.press('Enter');
  const approval = page.getByRole('dialog', { name: 'Tool', exact: true });
  await expect(approval).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].tools.find(tool => tool.name === name)?.async).toBe(true);
  expect(requests[0].tools.find(tool => tool.name === waitName)?.async).toBeUndefined();
  await approval.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Browser clock received.', { exact: true })).toBeVisible();
  expect(requests).toHaveLength(2);
  const replay = requests[1].messages.at(-1)?.metadata?.streaikNativeAsyncReplay as { items: { type: string; call_id: string }[] };
  expect(replay.items.filter(item => item.type === 'function_call_output').map(item => item.call_id)).toEqual(['call_clock', 'call_wait']);
});

for (const mode of ['client', 'hosted']) {
  test(`Read resources composer badge is removable in ${mode} mode without MCP servers`, async ({ page }) => {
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

    const openTools = async () => {
      await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
      await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
    };
    const closeTools = () => settings.getByRole('button', { name: 'Close chat settings', exact: true }).click();
    const hosted = settings.getByRole('tabpanel', { name: 'Hosted', exact: true });
    const read = hosted.getByRole('region', { name: 'Read resources', exact: true });
    const toggle = read.getByRole('switch', { name: 'Read resources', exact: true });
    const execution = read.getByRole('combobox', { name: 'Execution', exact: true });
    const badges = page.getByRole('list', { name: 'Active chat context', exact: true });
    const badge = badges.getByRole('button', { name: 'Remove Read resources', exact: true });
    const dateTimeBadge = badges.getByRole('button', { name: 'Remove Date time', exact: true });

    await expect(badge).toHaveCount(0);
    await openTools();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await execution.selectOption(mode);
    await hosted.getByRole('switch', { name: 'Date time', exact: true }).check();
    await closeTools();

    await expect(badges.getByText('Read resources', { exact: true })).toHaveCount(1);
    await expect(badge).toBeVisible();
    await badge.click();
    await expect(badge).toHaveCount(0);
    await expect(dateTimeBadge).toBeVisible();

    await page.reload();
    await expect(dateTimeBadge).toBeVisible();
    await expect(badge).toHaveCount(0);
    await openTools();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(execution).toHaveValue(mode);
    await closeTools();
    await expect(badge).toBeVisible();
  });
}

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
  await expect(settings.getByRole('tabpanel', { name: 'General', exact: true })
    .getByRole('spinbutton', { name: 'Maximum tool calls' })).toHaveCount(0);
  const tools = settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ });
  await expect(tools).toHaveText('Tools (1)');
  await tools.click();
  const sections = settings.getByRole('tablist', { name: 'Tool sections', exact: true });
  const hosted = sections.getByRole('tab', { name: 'Hosted', exact: true });
  const local = sections.getByRole('tab', { name: 'Local', exact: true });
  await expect(sections).toHaveAttribute('aria-orientation', 'vertical');
  await expect(sections.getByRole('tab')).toHaveText(['Hosted', 'Local', 'Choice', 'Extensions']);
  await expect(sections.locator('[role="tab"] svg[aria-hidden="true"]')).toHaveCount(4);
  await expect(hosted).toHaveAttribute('aria-selected', 'true');
  await hosted.press('End');
  await sections.getByRole('tab', { name: 'Extensions' }).press('ArrowUp');
  const choice = sections.getByRole('tab', { name: 'Choice', exact: true });
  await expect(choice).toBeFocused();
  const policy = settings.getByRole('tabpanel', { name: 'Choice', exact: true });
  const group = policy.getByRole('radiogroup', { name: 'Tool choice', exact: true });
  const maximum = policy.getByRole('spinbutton', { name: 'Maximum tool calls', exact: true });
  const stopTools = policy.getByRole('button', { name: 'Tools that end the turn', exact: true });
  const [choiceRow, maximumRow, stopRow] = await Promise.all([group.boundingBox(), maximum.boundingBox(), stopTools.boundingBox()]);
  expect(maximumRow!.y).toBeGreaterThanOrEqual(choiceRow!.y + choiceRow!.height);
  expect(stopRow!.y).toBeGreaterThanOrEqual(maximumRow!.y + maximumRow!.height);
  await choice.press('Home');
  const hostedPanel = settings.getByRole('tabpanel', { name: 'Hosted', exact: true });
  const localPanel = settings.getByRole('tabpanel', { name: 'Local', exact: true });
  await expect(hostedPanel.getByRole('heading', { level: 3 })).toHaveText(['Date time', 'Wait', 'Tool search', 'Read resources', 'Resource search', 'Skill Discovery', 'File read', 'Extraction']);
  const fileRead = hostedPanel.getByRole('region', { name: 'File read', exact: true });
  await fileRead.getByLabel('File read').check();
  await expect(fileRead.getByRole('combobox')).toHaveCount(1);
  await expect(fileRead.getByRole('option')).toHaveText(['Client', 'Server']);
  await fileRead.getByLabel('File read').uncheck();
  await sections.getByRole('tab', { name: 'Extensions', exact: true }).click();
  await expect(settings.getByRole('tabpanel', { name: 'Extensions' }).getByRole('heading', { level: 3 })).toHaveText(['Skills', 'Plugins']);
  await hosted.click();
  const read = hostedPanel.getByRole('region', { name: 'Read resources', exact: true });
  const resourceToggle = read.getByLabel('Read resources', { exact: true });
  const resourceExecution = read.getByRole('combobox', { name: 'Execution', exact: true });
  await expect(resourceToggle).not.toBeChecked();
  await expect(resourceExecution).toHaveCount(0);
  await resourceToggle.check();
  await expect(resourceExecution).toHaveValue('client');
  await resourceExecution.selectOption('hosted');
  await resourceToggle.uncheck();
  await expect(resourceExecution).toHaveCount(0);
  await resourceToggle.check();
  await expect(resourceExecution).toHaveValue('hosted');
  await resourceExecution.selectOption('client');
  await expect(resourceExecution).toHaveValue('client');
  await resourceToggle.uncheck();
  await expect(localPanel).toHaveCount(0);
  const wait = hostedPanel.getByRole('region', { name: 'Wait', exact: true });
  const toggleWait = wait.getByLabel('Wait', { exact: true });
  await expect(toggleWait).not.toBeChecked();
  await toggleWait.check();
  const waitExecution = wait.getByRole('combobox', { name: 'Execution', exact: true });
  await expect(waitExecution).toHaveValue('client');
  for (const mode of ['client', 'hosted']) {
    await waitExecution.selectOption(mode);
    await expect(tools).toHaveAccessibleName('Tools (2)');
    await expect(hosted).toHaveAccessibleName('Hosted');
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'View context', exact: true }).click();
    const context = page.getByRole('dialog', { name: 'Context', exact: true });
    await context.getByRole('tab', { name: 'Tools (2)', exact: true }).click();
    await expect(context.getByRole('heading', { name: mode === 'client' ? 'wait_for_tasks' : 'Wait', exact: true })).toBeVisible();
    await context.getByRole('button', { name: 'Close', exact: true }).click();
    const badge = page.getByRole('button', { name: 'Remove Wait', exact: true });
    await expect(badge).toBeVisible();
    await badge.click();
    await expect(badge).toHaveCount(0);
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await tools.click();
    await expect(toggleWait).not.toBeChecked();
    await toggleWait.check();
    await expect(waitExecution).toHaveValue(mode);
  }
  await toggleWait.uncheck();
  await expect(tools).toHaveAccessibleName('Tools (1)');
  await expect(hosted).toHaveAccessibleName('Hosted');
  const discovery = hostedPanel.getByRole('region', { name: 'Skill Discovery', exact: true });
  await discovery.getByLabel('Skill Discovery', { exact: true }).check();
  const execution = discovery.getByRole('combobox', { name: 'Execution', exact: true });
  const approval = discovery.getByRole('combobox', { name: 'Approval', exact: true });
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
  await discovery.getByLabel('Read-only', { exact: true }).check();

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
  await expect(discovery.getByLabel('Read-only', { exact: true })).toBeChecked();
  const dateTime = hostedPanel.getByRole('region', { name: 'Date time', exact: true });
  await expect(dateTime.getByLabel('Date time', { exact: true })).toBeChecked();
  const dateTimeApproval = dateTime.getByRole('combobox', { name: 'Approval', exact: true });
  await expect(dateTimeApproval).toBeVisible();
  await expect(dateTimeApproval).toBeDisabled();
  await dateTime.getByRole('combobox', { name: 'Execution', exact: true }).selectOption('hosted');
  await expect(dateTimeApproval).toBeEnabled();

  await hosted.press('ArrowDown');
  await expect(local).toBeFocused();
  await expect(local).toHaveAttribute('aria-selected', 'true');
  await expect(hostedPanel).toHaveCount(0);
  const ai = localPanel.getByRole('switch', { name: 'Artificial Intelligence', exact: true });
  await ai.check();
  await expect(sections.getByRole('tab')).toHaveText(['Hosted', 'Local', 'Choice', 'Extensions']);
  await expect(tools).toHaveAccessibleName('Tools (3)');
  await local.press('ArrowUp');
  await expect(hosted).toBeFocused();
  await expect(approval).toHaveValue('never');
  await discovery.getByLabel('Skill Discovery', { exact: true }).uncheck();
  await dateTime.getByLabel('Date time', { exact: true }).uncheck();
  await expect(tools).toHaveAccessibleName('Tools (1)');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  await expect(context.getByRole('tab', { name: 'Tools (5)', exact: true })).toBeVisible();
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await tools.click();
  await expect(hosted).toHaveAttribute('aria-selected', 'true');
  await local.click();
  await expect(ai).toBeChecked();
  await ai.uncheck();
  await expect(local).toHaveAccessibleName('Local');
  await expect(tools).toHaveAccessibleName('Tools');
});
