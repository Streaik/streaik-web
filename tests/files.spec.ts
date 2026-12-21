import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvWkAAAAASUVORK5CYII=';
const nav = (page: Page) => page.getByRole('navigation', { name: 'Chat navigation' });
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true });
const morePages = (page: Page) => nav(page).getByRole('button', { name: 'More pages', exact: true });
const pagesMenu = (page: Page) => page.getByRole('menu', { name: 'More pages', exact: true });

async function openFiles(page: Page) {
  await morePages(page).click();
  await pagesMenu(page).getByRole('menuitem', { name: 'Files', exact: true }).click();
}

async function openComposerFiles(page: Page, composer: string, button = 'Add attachments') {
  const form = page.getByRole('form', { name: composer, exact: true });
  const trigger = form.getByRole('button', { name: button, exact: true });
  await trigger.click();
  const menu = page.getByRole('menu', { name: button, exact: true });
  await menu.getByRole('menuitem', { name: 'Files', exact: true }).click();
  return { form, trigger, files: page.getByRole('menu', { name: 'Files', exact: true }) };
}

async function browse(page: Page, composer: string, button = 'Add attachments') {
  const { form, trigger, files } = await openComposerFiles(page, composer, button);
  await files.getByRole('menuitem', { name: 'Search', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Files', exact: true });
  await expect(picker.getByRole('searchbox')).toHaveAttribute('placeholder', 'Search...');
  await expect(picker.getByRole('searchbox')).toBeFocused();
  return { form, picker, trigger };
}

test('Files accepts uploads and drops, downloads original bytes, and reuses files across composers', async ({ page }) => {
  await page.goto('/');
  const rail = nav(page);
  const { files } = await openComposerFiles(page, 'Message composer', 'Add to message');
  await expect(files.getByRole('menuitem', { name: 'Search', exact: true })).toBeDisabled();
  await expect(files.getByRole('menuitem', { name: 'Select', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(files).toBeHidden();
  await openFiles(page);
  await expect(page).toHaveURL(/\/files$/);
  await expect(page.getByRole('heading', { name: 'Files', exact: true })).toBeVisible();
  const add = page.getByRole('button', { name: 'Add files', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search files', exact: true });
  const tabs = page.getByRole('tablist', { name: 'File sources', exact: true });
  await expect(add).toBeEnabled();
  await expect(search).toHaveCount(0);
  await expect(tabs.getByRole('tab', { name: 'Memory', exact: true })).toBeVisible();
  await expect(tabs.getByRole('tab', { name: 'Input', exact: true })).toHaveCount(0);
  await expect(page.getByText('No files yet.', { exact: true })).toHaveCount(0);
  const adding = page.waitForEvent('filechooser');
  await add.click();
  await (await adding).setFiles([
    { name: 'uploaded.txt', mimeType: 'text/plain', buffer: Buffer.from('Text for speech') },
    { name: 'seed.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
  ]);
  const uploadedBadge = card(page, 'uploaded.txt').locator('header .catalog-type-badge');
  await expect(uploadedBadge).toHaveText('Input');
  await expect(uploadedBadge.locator('svg[aria-hidden="true"]')).toBeVisible();
  for (const name of ['All', 'Input', 'Output', 'Memory']) {
    await expect(tabs.getByRole('tab', { name, exact: true }).locator('svg[aria-hidden="true"]')).toBeVisible();
  }
  await expect(search).toBeVisible();
  await expect(page.getByText('Add files or drop them here. Files stay in this browser.', { exact: true })).toHaveCount(0);
  await tabs.getByRole('tab', { name: 'Input', exact: true }).click();
  const input = page.getByRole('tabpanel', { name: 'Input', exact: true });
  await expect(input.getByRole('article', { name: 'uploaded.txt', exact: true })).toBeVisible();
  await expect(input.getByRole('article', { name: 'seed.png', exact: true })).toBeVisible();
  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['test audio'], 'dropped.wav', { type: 'audio/wav' }));
    return transfer;
  });
  await page.getByRole('main', { name: 'Files' }).dispatchEvent('drop', { dataTransfer });
  await expect(input.getByRole('article', { name: 'dropped.wav', exact: true })).toBeVisible();
  await tabs.getByRole('tab', { name: 'Output', exact: true }).click();
  const output = page.getByRole('tabpanel', { name: 'Output', exact: true });
  await expect(output.getByRole('article')).toHaveCount(0);
  await expect(output.getByRole('status')).toHaveText('No output files yet.');
  await page.reload();
  await expect(tabs.getByRole('tab', { name: 'All', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(card(page, 'seed.png')).toBeVisible();
  const downloading = page.waitForEvent('download');
  await card(page, 'uploaded.txt').getByRole('button', { name: 'Download uploaded.txt' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('uploaded.txt');
  expect(await readFile((await download.path())!, 'utf8')).toBe('Text for speech');

  await rail.getByRole('button', { name: 'New chat', exact: true }).click();
  const chat = await browse(page, 'Message composer', 'Add to message');
  await chat.picker.getByRole('searchbox').fill('uploaded');
  await expect(chat.picker.getByRole('checkbox')).toHaveCount(1);
  await chat.picker.getByRole('checkbox', { name: /uploaded\.txt/ }).check();
  await chat.picker.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(chat.form.getByRole('button', { name: 'Remove uploaded.txt' })).toBeVisible();
  await expect(chat.trigger).toBeFocused();
  await browse(page, 'Message composer', 'Add to message');
  await page.goBack();
  await expect(page).toHaveURL(/\/files$/);
  await expect(chat.picker).not.toBeVisible();

  await rail.getByRole('button', { name: 'Images', exact: true }).click();
  const images = await browse(page, 'Image composer');
  await expect(images.picker.getByRole('checkbox')).toHaveCount(1);
  await images.picker.getByRole('checkbox', { name: /seed\.png/ }).check();
  await images.picker.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(images.form.getByRole('button', { name: 'Remove seed.png' })).toBeVisible();

  await rail.getByRole('button', { name: 'Speech', exact: true }).click();
  const speech = await browse(page, 'Speech composer', 'Import text files');
  await expect(speech.picker.getByRole('checkbox')).toHaveCount(1);
  await speech.picker.getByRole('checkbox', { name: /uploaded\.txt/ }).check();
  await speech.picker.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(speech.form.getByRole('textbox', { name: 'Speech text' })).toHaveValue('Text for speech');

  await rail.getByRole('button', { name: 'Transcriptions', exact: true }).click();
  const transcription = await browse(page, 'Transcription composer');
  await expect(transcription.picker.getByRole('checkbox')).toHaveCount(1);
  await transcription.picker.getByRole('checkbox', { name: /dropped\.wav/ }).check();
  await transcription.picker.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(transcription.form.getByRole('button', { name: 'Remove dropped.wav' })).toBeVisible();
});

test('Files previews supported uploads with a single MIME tab and no filename', async ({ page }) => {
  await page.goto('/files');
  const formats = [
    { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('## Preview heading\n\nA **bold preview**.') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('A plain line\n  An indented line') },
    { name: 'data.json', mimeType: 'application/json', buffer: Buffer.from('{"previewValue":123}') },
    { name: 'seed.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
  ];
  const adding = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files', exact: true }).click();
  await (await adding).setFiles([...formats, { name: 'archive.zip', mimeType: 'application/zip', buffer: Buffer.from('archive') }]);
  const unsupported = card(page, 'archive.zip');
  await expect(unsupported.getByRole('button', { name: 'Download archive.zip' })).toBeVisible();
  await expect(unsupported.locator('[aria-haspopup="dialog"]')).toHaveCount(0);

  const dialog = page.getByRole('dialog', { name: 'File preview', exact: true });
  for (const { name, mimeType } of formats) {
    const trigger = card(page, name).getByRole('button', { name: `Preview ${name}`, exact: true });
    await trigger.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('tab')).toHaveText([mimeType]);
    await expect(dialog.getByRole('tab', { name: mimeType })).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByText(name, { exact: true })).toHaveCount(0);
    const panel = dialog.getByRole('tabpanel', { name: mimeType });
    if (mimeType === 'text/markdown') {
      await expect(dialog.getByRole('heading')).toHaveText(['Preview heading']);
      await expect(panel.locator('strong')).toHaveText('bold preview');
    } else {
      await expect(dialog.getByRole('heading')).toHaveCount(0);
      if (mimeType === 'text/plain') await expect(panel.locator('pre')).toHaveText('A plain line\n  An indented line', { useInnerText: true });
      if (mimeType === 'application/json') await expect(panel.getByLabel('JSON', { exact: true })).toContainText('previewValue');
      if (mimeType === 'image/png') await expect(panel.getByRole('img', { name: 'Image preview' })).toHaveJSProperty('naturalWidth', 1);
    }

    if (mimeType === 'text/markdown') await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
});

test('Files shows scoped chat attachments and MCP resources and follows chat deletion', async ({ page }) => {
  await page.goto('/files');
  await expect(page.getByRole('button', { name: 'Add files', exact: true })).toBeEnabled();
  await page.evaluate(async () => {
    const gateway = new URL('/gateway/api/chat', location.origin).href;
    const write = (database: string, store: string, rows: [IDBValidKey, unknown][]) => new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(database, 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(store, 'readwrite');
        for (const [key, value] of rows) tx.objectStore(store).put(value, key);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
    const file = (filename: string) => ({ type: 'file', mediaType: 'text/plain', filename, url: 'data:text/plain,hello' });
    await write('streaik-conversations', 'conversations', [
      [[JSON.stringify([gateway, 'byok']), 'files-chat'], { id: 'files-chat', metadata: { name: 'Files chat' }, messages: [
        { id: 'user', role: 'user', parts: [file('input.txt'), { ...file('link.txt'), url: 'https://example.invalid/link.txt' }] },
        { id: 'assistant', role: 'assistant', parts: [file('output.txt'), { type: 'dynamic-tool', toolCallId: 'read-1', toolName: 'read',
          state: 'output-available', output: { content: [{ type: 'resource', resource: { uri: 'file:///result.md', mimeType: 'text/markdown', text: 'MCP result' } }] } }] },
      ] }],
      [[JSON.stringify([gateway, 'another-profile']), 'other-chat'], { id: 'other-chat', messages: [{ id: 'user', role: 'user', parts: [file('private.txt')] }] }],
    ]);
    await write('streaik-files', 'uploads', [[[JSON.stringify([gateway, 'another-profile']), 'foreign'],
      { id: 'foreign', name: 'foreign.txt', mediaType: 'text/plain', blob: new Blob(['foreign']), source: 'upload', addedAt: 1 }]]);
  });
  await page.reload();
  const tabs = page.getByRole('tablist', { name: 'File sources', exact: true });
  await expect(tabs.getByRole('tab')).toHaveText(['All', 'Input', 'Output', 'Memory']);
  const allTab = tabs.getByRole('tab', { name: 'All', exact: true });
  await expect(allTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'All', exact: true }).getByRole('article')).toHaveCount(4);
  for (const [name, source] of [['input.txt', 'Input'], ['output.txt', 'Output']] as const) {
    const badges = card(page, name).locator('header .catalog-badges > span');
    await expect(badges).toHaveText([source, 'Files chat']);
    await expect(badges.first().locator('svg[aria-hidden="true"]')).toBeVisible();
    await expect(card(page, name).getByText('text/plain', { exact: true })).toBeVisible();
  }
  await expect(card(page, 'result.md')).toBeVisible();
  await expect(card(page, 'private.txt')).toHaveCount(0);
  await expect(card(page, 'foreign.txt')).toHaveCount(0);
  const link = card(page, 'link.txt');
  await expect(link.getByRole('link', { name: 'Open file: link.txt' })).toBeVisible();
  await expect(link.locator('[aria-haspopup="dialog"]')).toHaveCount(0);
  const dialog = page.getByRole('dialog', { name: 'File preview' });
  for (const [name, mimeType, text] of [['input.txt', 'text/plain', 'hello'], ['output.txt', 'text/plain', 'hello'], ['result.md', 'text/markdown', 'MCP result']]) {
    await card(page, name).getByRole('button', { name: `Preview ${name}`, exact: true }).click();
    await expect(dialog.getByRole('tabpanel', { name: mimeType }).getByText(text, { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
  const downloading = page.waitForEvent('download');
  await card(page, 'result.md').getByRole('link', { name: 'Download result.md' }).click();
  expect(await readFile((await (await downloading).path())!, 'utf8')).toBe('MCP result');

  const inputTab = tabs.getByRole('tab', { name: 'Input', exact: true });
  await allTab.press('ArrowRight');
  await expect(inputTab).toBeFocused();
  await inputTab.press('Enter');
  const input = page.getByRole('tabpanel', { name: 'Input', exact: true });
  await expect(input.getByRole('article')).toHaveCount(2);
  await expect(card(page, 'input.txt')).toBeVisible();

  const search = page.getByRole('searchbox', { name: 'Search files', exact: true });
  await search.fill('OUTPUT');
  await expect(input.getByRole('status')).toHaveText('No matching files.');
  await tabs.getByRole('tab', { name: 'Output', exact: true }).click();
  const output = page.getByRole('tabpanel', { name: 'Output', exact: true });
  await expect(search).toHaveValue('OUTPUT');
  await expect(output.getByRole('article')).toHaveCount(1);
  await expect(card(page, 'output.txt')).toBeVisible();
  await search.clear();
  await expect(output.getByRole('article')).toHaveCount(2);
  await expect(card(page, 'result.md')).toBeVisible();

  await nav(page).getByRole('button', { name: 'New chat' }).click();
  const { form, picker } = await browse(page, 'Message composer', 'Add to message');
  await picker.getByRole('checkbox', { name: /result\.md/ }).check();
  await picker.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form.getByRole('button', { name: 'Remove result.md' })).toBeVisible();

  await openFiles(page);
  await tabs.getByRole('tab', { name: 'Output', exact: true }).click();
  await search.fill('result');
  await nav(page).getByRole('button', { name: 'Toggle navigation' }).click();
  const history = page.getByRole('complementary', { name: 'Chat history' });
  await history.getByRole('button', { name: 'Files chat', exact: true }).hover();
  await history.getByRole('button', { name: 'More actions for Files chat' }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(card(page, 'result.md')).toHaveCount(0);
  await expect(tabs.getByRole('tab')).toHaveText(['All', 'Memory']);
  await expect(search).toHaveCount(0);
  await expect(page.getByText('No files yet.', { exact: true })).toHaveCount(0);
  const adding = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files', exact: true }).click();
  await (await adding).setFiles({ name: 'new.txt', mimeType: 'text/plain', buffer: Buffer.from('New file') });
  await expect(tabs.getByRole('tab', { name: 'All', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(search).toHaveValue('');
  await expect(card(page, 'new.txt')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tabpanel', { name: 'All', exact: true }).getByRole('article')).toHaveText(/new\.txt/);
});

test('Plugins is hidden by default and can be opened, pinned, and unpinned from More pages', async ({ page }) => {
  await page.goto('/');
  const plugins = nav(page).getByRole('button', { name: 'Plugins', exact: true });
  await expect(plugins).toHaveCount(0);
  await morePages(page).click();
  await pagesMenu(page).getByRole('menuitem', { name: 'Plugins', exact: true }).click();
  await expect(page).toHaveURL(/\/plugins$/);
  await expect(morePages(page)).toHaveAttribute('data-current', 'true');
  await morePages(page).click();
  await pagesMenu(page).getByRole('menuitem', { name: 'Pin Plugins', exact: true }).press('Enter');
  await expect(plugins).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(plugins).toHaveAttribute('aria-current', 'page');
  await morePages(page).click();
  await pagesMenu(page).getByRole('menuitem', { name: 'Unpin Plugins', exact: true }).press('Enter');
  await expect(plugins).toHaveCount(0);
  await expect(morePages(page)).toHaveAttribute('data-current', 'true');
});

test('Files is unpinned by default and can be pinned and unpinned from More pages', async ({ page }) => {
  await page.goto('/');
  const shortcut = nav(page).getByRole('button', { name: 'Files', exact: true });
  const more = morePages(page);
  const menu = pagesMenu(page);
  const files = menu.getByRole('menuitem', { name: 'Files', exact: true });
  await expect(shortcut).toHaveCount(0);
  await openFiles(page);
  await expect(page).toHaveURL(/\/files$/);
  await expect(more).toHaveAttribute('data-current', 'true');
  await more.click();
  await expect(files).toHaveAttribute('aria-current', 'page');
  await files.hover();
  await menu.getByRole('menuitem', { name: 'Pin Files', exact: true }).click();
  await expect(shortcut).toHaveAttribute('aria-current', 'page');
  await expect(more).not.toHaveAttribute('data-current');
  await page.reload();
  await expect(shortcut).toHaveAttribute('aria-current', 'page');
  await nav(page).getByRole('button', { name: 'New chat', exact: true }).click();
  await shortcut.click();
  await expect(page).toHaveURL(/\/files$/);
  await more.click();
  await files.hover();
  await menu.getByRole('menuitem', { name: 'Unpin Files', exact: true }).click();
  await expect(shortcut).toHaveCount(0);
  await page.reload();
  await expect(shortcut).toHaveCount(0);
  await expect(more).toHaveAttribute('data-current', 'true');
});

test.describe('touch composer', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 640 } });

  test('Files submenu fits the screen and opens Search by touch', async ({ page }) => {
    // Search is disabled when the library is empty.
    await page.goto('/files');
    await expect(page.getByRole('button', { name: 'Add files', exact: true })).toBeEnabled();
    await page.getByRole('main', { name: 'Files', exact: true }).locator('input[type=file]')
      .setInputFiles({ name: 'touch.txt', mimeType: 'text/plain', buffer: Buffer.from('Test file') });
    await expect(card(page, 'touch.txt')).toBeVisible();
    await page.goto('/');
    const add = page.getByRole('button', { name: /^(Add attachments|Add to message)$/ });
    await add.tap();
    await page.getByRole('menuitem', { name: 'Files', exact: true }).tap();
    const files = page.getByRole('menu', { name: 'Files', exact: true });
    await expect(files).toBeInViewport({ ratio: 1 });
    await files.getByRole('menuitem', { name: 'Search', exact: true }).tap();
    const picker = page.getByRole('dialog', { name: 'Files', exact: true });
    await expect(picker.getByRole('searchbox')).toBeFocused();
    await picker.getByRole('button', { name: 'Cancel', exact: true }).tap();
    await expect(add).toBeFocused();
  });
});

test('Files is localized without changing the URL', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('streaik.language', 'nl'));
  await page.goto('/files');
  await expect(page.getByRole('heading', { name: 'Bestanden', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bestanden toevoegen', exact: true })).toBeEnabled();
  await expect(page).toHaveURL(/\/files$/);
  await page.getByRole('main', { name: 'Bestanden', exact: true }).locator('input[type=file]')
    .setInputFiles({ name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from('Test file') });
  await expect(card(page, 'test.txt')).toBeVisible();
  await page.goto('/');
  await page.getByRole('button', { name: /^(Bijlagen toevoegen|Aan bericht toevoegen)$/ }).click();
  await page.getByRole('menuitem', { name: 'Bestanden', exact: true }).press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Zoeken', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Bestanden', exact: true });
  await expect(picker.getByRole('searchbox')).toHaveAttribute('placeholder', 'Zoeken...');
});
