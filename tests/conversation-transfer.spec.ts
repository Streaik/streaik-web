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
