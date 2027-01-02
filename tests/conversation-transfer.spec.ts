import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// Matches the raw object downloaded by AI Happey's chat sidebar (no wrapper or format version).
const aihappeyConversation = {
  id: 'aihappey-41',
  metadata: { name: 'Shared chat', temperature: 0.5, mcpServers: [] },
  messages: [
    { id: 'q', role: 'user', metadata: { timestamp: '2026-07-14T08:30:00.000Z' }, parts: [
      { type: 'text', text: 'Where do kingfishers nest?' },
      { type: 'file', filename: 'notes.txt', mediaType: 'text/plain', url: 'data:text/plain;base64,SGVsbG8=' },
    ] },
    { id: 'a', role: 'assistant', metadata: { timestamp: '2026-07-14T08:30:05.000Z', model: 'openai/gpt-4o', extra: { value: true } }, parts: [
      { type: 'step-start' },
      { type: 'reasoning', text: 'Check the notes.', state: 'done' },
      { type: 'dynamic-tool', toolName: 'lookup', toolCallId: 'call-1', state: 'output-available', input: { topic: 'kingfisher' }, output: { locations: ['riverbanks'] } },
      { type: 'source-url', sourceId: 'ref-1', url: 'https://example.com/reference', title: 'Field notes' },
      { type: 'data-extra', data: { note: 'Retained without interpretation' } },
      { type: 'text', text: 'They nest in riverbanks.' },
    ] },
  ],
};

async function openHistory(page: Page) {
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  return page.getByRole('complementary', { name: 'Chat history' });
}

async function dropFiles(page: Page, panel: Locator, files: [name: string, text: string][]) {
  const dataTransfer = await page.evaluateHandle(entries => {
    const transfer = new DataTransfer();
    for (const [name, text] of entries) transfer.items.add(new File([text], name, { type: 'application/json' }));
    return transfer;
  }, files);
  try {
    await panel.dispatchEvent('dragenter', { dataTransfer });
    await expect(panel).toHaveAttribute('data-drop-active', 'true');
    await panel.dispatchEvent('dragover', { dataTransfer });
    await panel.dispatchEvent('drop', { dataTransfer });
    await expect(panel).not.toHaveAttribute('data-drop-active');
  } finally { await dataTransfer.dispose(); }
}

test('assistant source actions wrap after badges and keep overflow links after reload', async ({ page }) => {
  await page.route('https://t0.gstatic.com/**', route => {
    const origin = new URL(route.request().url()).searchParams.get('url');
    return origin === 'https://site5.test/' ? route.abort() : route.fulfill({ contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="8" fill="blue"/></svg>' });
  });
  await page.context().route('https://example.test/**', route => route.fulfill({ contentType: 'text/plain', body: 'External source' }));
  await page.goto('/models');
  const panel = await openHistory(page);
  const source = (n: number) => ({ type: 'source-url', sourceId: String(n), url: `https://${n ? `site${n}` : 'example'}.test/${n}`, title: `Article ${n}` });
  const sameSite = { ...source(7), url: 'https://www.example.test/7' };
  const messages = [0, 1, 5, 6].map(count => ({ role: 'assistant', id: `m${count}`, metadata: { usage: { totalTokens: 123 } }, parts: [
    { type: 'text', text: `Answer ${count} [inline](https://example.test/inline)` },
    ...(count === 1 || count === 6 ? [source(0), sameSite, { ...source(8), url: 'https://example.test/8' }] : []),
    ...Array.from({ length: count }, (_, n) => source(n)),
    ...(count ? [source(0)] : []), { ...source(7), url: 'javascript:alert(1)' },
  ] }));
  await dropFiles(page, panel, [['sources.json', JSON.stringify({ id: 'sources', messages })]]);
  await expect(panel.getByRole('status')).toContainText('Conversations imported: 1');
  await page.goto('/c/sources');
  await page.reload();
  const actions = page.locator('.chat-message[data-role=assistant] .chat-message-actions');
  await expect(actions.nth(0).locator('.chat-source')).toHaveCount(0);
  await expect(actions.nth(1).locator('.chat-source')).toHaveCount(1);
  await expect(actions.nth(1).locator('.chat-source-more')).toHaveCount(1);
  await expect(actions.nth(2).locator('.chat-source')).toHaveCount(5);
  await expect(actions.nth(2).locator('.chat-source-more')).toHaveCount(0);
  const last = actions.nth(3);
  await expect(last.locator('.chat-source')).toHaveCount(5);
  await expect(last.locator('.chat-badge ~ .chat-sources .chat-source')).toHaveCount(5);
  expect(await last.locator('.chat-source').evaluateAll(links => links.map(link => link.getAttribute('aria-label'))))
    .toEqual(['Article 0', 'Article 1', 'Article 2', 'Article 3', 'Article 4']);
  await last.evaluate(row => { row.style.maxWidth = '175px'; });
  expect(await last.evaluate(row => row.lastElementChild!.getBoundingClientRect().top > row.firstElementChild!.getBoundingClientRect().top)).toBe(true);
  const first = last.getByRole('link', { name: 'Article 0' });
  await expect(first).toHaveAttribute('target', '_blank');
  await expect(first).toHaveAttribute('href', 'https://example.test/0');
  await first.hover();
  await expect(page.getByRole('tooltip')).toContainText('Article 0');
  await expect(page.getByRole('link', { name: 'inline' })).toHaveCount(4);
  await last.getByRole('button', { name: 'Sources (8)' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Article 7', 'Article 8', 'Article 5']);
  const remaining = page.getByRole('menuitem', { name: 'Article 8' });
  await expect(remaining.locator('img')).toBeVisible();
  expect(new URL((await remaining.locator('img').getAttribute('src'))!).searchParams.get('url')).toBe('https://example.test/');
  await expect(page.getByRole('menuitem', { name: 'Article 5' }).locator('.catalog-mark svg')).toBeVisible();
  await expect(remaining).toHaveAttribute('href', 'https://example.test/8');
  await expect(remaining).toHaveAttribute('target', '_blank');
  await expect(remaining).toHaveAttribute('rel', 'noopener noreferrer');
  const [external] = await Promise.all([page.waitForEvent('popup'), remaining.click()]);
  await expect(external).toHaveURL('https://example.test/8');
  await expect(page).toHaveURL(/\/c\/sources$/);
  await external.close();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(last.locator('.chat-source')).toHaveCount(3);
  await expect(actions.nth(2).locator('.chat-source')).toHaveCount(3);
  await last.getByRole('button', { name: 'Sources (8)' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Article 7', 'Article 8', 'Article 3', 'Article 4', 'Article 5']);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(last.locator('.chat-source')).toHaveCount(5);
  await expect(actions.nth(2).locator('.chat-source-more')).toHaveCount(0);
});

test('AI Happey sidebar JSON imports, becomes searchable, and exports losslessly after reload', async ({ page }) => {
  await page.goto('/models');
  let panel = await openHistory(page);
  const sourceJson = JSON.stringify(aihappeyConversation, null, 2);
  await dropFiles(page, panel, [
    ['Conversation_aihappey-41_shared_chat.JSON', sourceJson],
    ['duplicate.json', JSON.stringify({ ...aihappeyConversation, metadata: { name: 'Do not overwrite' } })],
    ['malformed.json', '{broken'],
    ['wrong-shape.json', JSON.stringify({ id: 'broken', messages: [null] })],
    ['wrong-extension.txt', sourceJson],
  ]);
  await expect(panel.getByRole('status')).toHaveText('Conversations imported: 1. Duplicates skipped: 1. Invalid conversation files: 3.');
  await expect(page).toHaveURL(/\/models$/);
  await panel.getByRole('button', { name: 'Search chats' }).click();
  const search = page.getByRole('dialog', { name: 'Search chats' });
  await search.getByRole('searchbox').fill('riverbanks');
  await search.getByRole('button', { name: 'Shared chat' }).click();
  await expect(page).toHaveURL(/\/c\/aihappey-41$/);
  await expect(page.getByText('They nest in riverbanks.', { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByText('They nest in riverbanks.', { exact: true })).toBeVisible();
  panel = await openHistory(page);
  await panel.getByRole('button', { name: 'Shared chat', exact: true }).hover();
  await panel.getByRole('button', { name: 'More actions for Shared chat' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Export', 'Pin', 'Delete']);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export' }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe('Conversation_aihappey-41_shared_chat.json');
  expect(await readFile(await download.path(), 'utf8')).toBe(sourceJson);
});

test('import does not overwrite a conversation saved in another tab', async ({ context, page }) => {
  const other = await context.newPage();
  await other.goto('/models');
  const stalePanel = await openHistory(other);
  await page.goto('/models');
  const panel = await openHistory(page);
  await dropFiles(page, panel, [['conversation.json', JSON.stringify(aihappeyConversation)]]);
  await expect(panel.getByRole('status')).toHaveText('Conversations imported: 1.');

  await dropFiles(other, stalePanel, [['conversation.json', JSON.stringify({ ...aihappeyConversation, metadata: { name: 'Overwrite' } })]]);
  await expect(stalePanel.getByRole('status')).toHaveText('Duplicates skipped: 1.');
  await other.reload();
  await expect((await openHistory(other)).getByRole('button', { name: 'Shared chat', exact: true })).toBeVisible();
});
