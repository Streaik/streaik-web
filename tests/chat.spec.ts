import { expect, test } from '@playwright/test';
import type { JSHandle, Locator, Page } from '@playwright/test';
import type { ChatMessage, TokenRates } from '@streaik/gateway';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { faviconEndpoint, iconResponse, openAiFavicon } from './icon-fixtures';
import { selectKeyProvider } from './provider-key-picker';
import { selectDropdown as selectOptionByName, selectTheme } from './settings-dropdown';
import { directToolRoutes, nativeChatSse, nativeToolSse } from './native-tool-fixtures';
import type { FixtureToolCall } from './native-tool-fixtures';
import { recordVideoFixture } from './video-fixtures';
import { textPdf } from './file-text-fixtures';
import { documentFixtures } from './office-text-fixtures';
import { assertFormOutput } from './provider-form-schemas';
import { openComposerContext } from './composer-context';
import type { Conversation } from '../packages/chat/src/conversations';
import { buildUsageAnalytics } from '../packages/chat/src/usageAnalytics';
import { isWorldPart, readWorldOutput } from '../packages/chat/src/worldActivity';

const directory = JSON.parse(readFileSync(new URL('../packages/chat/src/provider-directory.json', import.meta.url), 'utf8')) as {
  providers: { id: string; category?: string; country?: string; regions?: string[]; tokenPricing?: Partial<Record<string, TokenRates>> }[];
};

const model = 'openai/gpt-4.1-mini';
const fakeKey = 'test-openai-key';
const passphrase = 'a test-only passphrase';

test.beforeEach(async ({ page }) => {
  await page.route(faviconEndpoint, route => route.fulfill(iconResponse));
  page.on('pageerror', (error) => console.error(error.stack ?? error.message));
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/gateway/')) console.error(response.status(), response.url());
  });
});

async function showSettings(page: Page, tab?: string) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  if (tab) await dialog.getByRole('tab', { name: tab, exact: true }).click();
  return dialog;
}
async function closeSettings(page: Page) { await page.getByRole('button', { name: 'Close', exact: true }).click(); }
async function enableChatMetrics(page: Page) {
  const settings = await showSettings(page, 'Chat');
  await settings.getByRole('switch', { name: 'Show metrics', exact: true }).check();
  await closeSettings(page);
}
const railMore = (page: Page) => page.getByRole('button', { name: 'More pages', exact: true });
const pagesMenu = (page: Page) => page.getByRole('menu', { name: 'More pages', exact: true });
async function openCatalog(page: Page, name: 'Models' | 'Providers') {
  await railMore(page).click();
  await pagesMenu(page).getByRole('menuitem', { name, exact: true }).click();
}
const showChatSkills = (page: Page) => openComposerContext(page, 'Skills');

async function showSkillExecution(page: Page) {
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  const extensions = dialog.getByRole('tab', { name: 'Extensions', exact: true });
  if (await extensions.isVisible()) await extensions.click();
  return dialog;
}

async function enableFileRead(page: Page) {
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  const toggle = dialog.getByRole('switch', { name: 'File read', exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await dialog.getByRole('button', { name: 'Close chat settings' }).click();
}

async function expectMcpConnected(dialog: Locator, ...names: string[]) {
  for (const name of names) {
    const toggle = dialog.getByRole('switch', { name, exact: true });
    await expect(toggle).toBeChecked();
    await expect(toggle).not.toHaveAttribute('aria-describedby');
  }
}

async function openInstalledMcp(page: Page) {
  const context = await openComposerContext(page, 'Model Context');
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  return context;
}

async function connectMcpFixture(page: Page, context: Locator, name: string, path: string) {
  await context.getByRole('button', { name: 'Add by URL', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill(name);
  await editor.getByLabel('URL', { exact: true }).fill(new URL(path, page.url()).href);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await context.getByRole('switch', { name, exact: true }).check();
  await expectMcpConnected(context, name);
}

async function mockMcpCatalog(page: Page, path: string, { tools = [], resources = [], resourceTemplates = [] }: {
  tools?: object[]; resources?: object[]; resourceTemplates?: object[];
} = {}) {
  await page.route(`**${path}`, route => {
    const { id, method } = route.request().postDataJSON();
    const complete = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
    const results = {
      'server/discover': { supportedVersions: ['2026-07-28'], capabilities: { tools: {}, resources: {} } },
      'tools/list': { ...complete, tools },
      'resources/list': { ...complete, resources },
      'resources/templates/list': { ...complete, resourceTemplates },
    };
    expect(Object.keys(results)).toContain(method);
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: results[method as keyof typeof results] } });
  });
}

function pluginResponse(round: number, call?: { name: string; input: object; answerModel?: string }, text?: string) {
  const headers = { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' };
  if (!call) return { headers, body: sse(text!, round) };
  const toolCallId = `plugin-call-${round}`;
  const events = [{ type: 'start', messageId: `plugin-reply-${round}` }, { type: 'start-step' },
    { type: 'tool-input-available', toolCallId, toolName: call.name, input: call.input, dynamic: true, providerExecuted: false },
    { type: 'tool-approval-request', toolCallId, approvalId: `plugin-review-${round}`, signature: `plugin-signature-${round}` },
    { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls', ...(call.answerModel && { messageMetadata: { model: call.answerModel } }) }];
  return { headers, body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' };
}

async function enableLocalPlugins(page: Page, ...names: string[]) {
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  for (const name of names) {
    const toggle = settings.getByRole('switch', { name, exact: true });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
  }
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
}

test('Chat History deletes another chat with approval but cannot delete its own chat', async ({ page }) => {
  await mockModels(page);
  const name = 'local_conversations_delete_conversation';
  let round = 0;
  let oldPath: string, currentPath: string;
  const id = (path: string) => decodeURIComponent(path.split('/').at(-1)!);
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON();
    round++;
    expect(body.tools.map((tool: { name: string }) => tool.name)).toContain(name);
    expect(body).not.toHaveProperty('clientToolResultApproval');
    if (round === 1) await route.fulfill(pluginResponse(round, undefined, 'Saved prior conversation.'));
    else if (round === 2 || round === 4) await route.fulfill(pluginResponse(round, {
      name, input: { conversationId: id(round === 2 ? oldPath : currentPath) },
    }));
    else if (round === 3) {
      expect(JSON.stringify(body.messages)).toContain('plugin-signature-2');
      expect(JSON.stringify(body.messages)).toContain(JSON.stringify({ deletedId: id(oldPath), status: 'deleted' }));
      await route.fulfill(pluginResponse(round, undefined, 'Conversation removed.'));
    } else {
      expect(round).toBe(5);
      expect(JSON.stringify(body.messages)).toContain('The active conversation cannot be deleted by a tool.');
      await route.fulfill(pluginResponse(round, undefined, 'Conversation kept.'));
    }
  });

  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  await enableLocalPlugins(page, 'Chat History');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (text: string) => { await composer.fill(text); await composer.press('Enter'); };
  const path = () => new URL(page.url()).pathname;
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await send('old-chatter unique phrase');
  await expect(page.getByText('Saved prior conversation.', { exact: true })).toBeVisible();
  await expect.poll(path).not.toBe('/');
  oldPath = path();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect.poll(path).toBe('/');
  await expect(page.getByRole('heading', { name: 'Welcome', exact: true })).toBeVisible();
  await chooseChatModel(page);
  await send('Delete my earlier conversation');
  await expect(approve).toBeVisible();
  expect(round).toBe(2);
  await approve.click();
  await expect(page.getByText('Conversation removed.', { exact: true })).toBeVisible();
  await expect.poll(path).not.toBe('/');
  currentPath = path();
  expect(currentPath).not.toBe(oldPath);
  await send('Delete this conversation');
  await expect(approve).toBeVisible();
  expect(round).toBe(4);
  await approve.click();
  await expect(page.getByText('Conversation kept.', { exact: true })).toBeVisible();
  expect(path()).toBe(currentPath);
  const storedIds = () => page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open('streaik-conversations', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('conversations').objectStore('conversations').getAllKeys();
      read.onsuccess = () => { db.close(); resolve(read.result.map(key => (key as [string, string])[1])); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }));
  await expect.poll(storedIds).toEqual([id(currentPath)]);
  await page.reload();
  await expect(page.getByText('Conversation kept.', { exact: true })).toBeVisible();
  expect(await storedIds()).toEqual([id(currentPath)]);
  expect(round).toBe(5);
});

test('Files uses standard tool approval and only mutates the current profile’s uploads', async ({ page }) => {
  await mockModels(page);
  let round = 0;
  let createdId!: string;
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON();
    round++;
    const definitions = body.tools.map((tool: { name: string }) => tool.name);
    expect(definitions.filter((name: string) => name.startsWith('local_files_'))).toEqual([
      'local_files_list', 'local_files_search', 'local_files_read', 'local_files_create', 'local_files_delete',
    ]);
    if (round === 1) return route.fulfill(pluginResponse(round, { name: 'local_files_create', input: { name: 'tool-notes.txt', text: 'Tool-created notes' } }));
    if (round === 2) {
      const part = body.messages.flatMap((message: { parts: object[] }) => message.parts)
        .find((part: { toolCallId?: string }) => part.toolCallId === 'plugin-call-1');
      expect(part.output).toMatchObject({ content: [], structuredContent: { file: { name: 'tool-notes.txt', source: 'upload' } } });
      createdId = part.output.structuredContent.file.id;
      return route.fulfill(pluginResponse(round, undefined, 'Notes saved.'));
    }
    if (round === 3 || round === 5) return route.fulfill(pluginResponse(round, { name: 'local_files_delete', input: { id: round === 3 ? 'foreign' : createdId } }));
    const serialized = JSON.stringify(body.messages);
    expect(serialized).toContain(round === 4 ? 'Uploaded file not found.' : JSON.stringify({ deletedId: createdId, status: 'deleted' }));
    return route.fulfill(pluginResponse(round, undefined, round === 4 ? 'Foreign notes unchanged.' : 'Notes removed.'));
  });
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  await enableLocalPlugins(page, 'Files');

  const uploadKeys = (seed = false) => page.evaluate(seed => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open('streaik-files', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('uploads', seed ? 'readwrite' : 'readonly');
      const store = tx.objectStore('uploads');
      if (seed) store.add({ id: 'foreign', source: 'upload', name: 'private.txt', blob: new Blob(['Other profile']),
        mediaType: 'text/plain', addedAt: 1 }, ['unrelated-profile', 'foreign']);
      const keys = store.getAllKeys();
      tx.oncomplete = () => { db.close(); resolve(keys.result.map(key => (key as string[])[1])); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), seed);
  expect(await uploadKeys(true)).toEqual(['foreign']);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  const send = async (text: string) => { await composer.fill(text); await composer.press('Enter'); await expect(approve).toBeVisible(); };
  await send('Create notes.');
  expect(await uploadKeys()).toEqual(['foreign']);
  await approve.click();
  await expect(page.getByText('Notes saved.', { exact: true })).toBeVisible();
  expect(await uploadKeys()).toEqual(expect.arrayContaining([createdId, 'foreign']));
  await send('Delete the other profile’s notes.');
  await approve.click();
  await expect(page.getByText('Foreign notes unchanged.', { exact: true })).toBeVisible();
  await send('Delete my notes.');
  await approve.click();
  await expect(page.getByText('Notes removed.', { exact: true })).toBeVisible();
  expect(await uploadKeys()).toEqual(['foreign']);
});

test('Files tools search Office and Outlook text, leave ZIP contents unindexed, and paginate an Office read', async ({ page }) => {
  await mockModels(page);
  let round = 0, id = '';
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON();
    round++;
    if (round === 1) return route.fulfill(pluginResponse(round, { name: 'local_files_search', input: { query: 'planning' } }));
    if (round === 3) return route.fulfill(pluginResponse(round, { name: 'local_files_read', input: { id, limit: 9 } }));
    const result = body.messages.flatMap((message: { parts: object[] }) => message.parts)
      .find((part: { toolCallId?: string }) => part.toolCallId === `plugin-call-${round - 1}`)?.output?.structuredContent;
    if (round === 2) {
      expect(result).toMatchObject({ total: 4, contentSearchLimited: false });
      expect(result.items.map((item: { name: string }) => item.name).sort()).toEqual(['agenda.DOCX', 'budget.xlsx', 'deck.pptx', 'mail.msg']);
      id = result.items.find((item: { name: string }) => item.name === 'agenda.DOCX').id;
      return route.fulfill(pluginResponse(round, undefined, 'Documents found.'));
    }
    expect(result).toMatchObject({ file: { name: 'agenda.DOCX' }, text: 'Quarterly', nextOffset: 9, extractionTruncated: false });
    return route.fulfill(pluginResponse(round, undefined, 'Document read.'));
  });
  await page.goto('/files');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files', exact: true }).click();
  await (await chooser).setFiles(await documentFixtures());
  await expect(page.getByRole('article', { name: 'mail.msg', exact: true })).toBeVisible();
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  await enableLocalPlugins(page, 'Files');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (text: string) => {
    await composer.fill(text);
    await composer.press('Enter');
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
  };
  await send('Find planning files.');
  await expect(page.getByText('Documents found.', { exact: true })).toBeVisible();
  await send('Read the agenda.');
  await expect(page.getByText('Document read.', { exact: true })).toBeVisible();
});

test('client Skill Discovery activates local and Gateway skills for one turn through API Chat approvals', async ({ page }) => {
  await mockModels(page);
  const local = { name: 'inventory-check', description: 'Inventory stock count.', instructions: 'Count boxes by shelf.' };
  const remote = { id: 'openai/skill_pack', name: 'packing-guide', description: 'Packing instructions.' };
  const remoteInstructions = 'Pack the blue crates first.';
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add(`${remote.name}/SKILL.md`, new TextReader(`---\nname: ${remote.name}\ndescription: ${remote.description}\n---\n\n${remoteInstructions}`), { useWebWorkers: false });
  const zipBytes = Buffer.from(await (await zip.close()).arrayBuffer());
  let round = 0, listings = 0, downloads = 0;
  let localId: string;
  await page.route('**/gateway/v1/skills?*', route => { listings++; return route.fulfill({ json: { data: [remote], has_more: false } }); });
  await page.route(`**/gateway/v1/skills/${remote.id}/content`, route => {
    downloads++;
    return route.fulfill({ contentType: 'application/zip', body: zipBytes });
  });
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON();
    round++;
    const names = body.tools.map((tool: { name: string }) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['discover_skills', 'activate_discovered_skill', 'read_discovered_skill_resource', 'local_skill_editor_create']));
    expect(names.filter((name: string) => name === 'activate_discovered_skill')).toHaveLength(1);
    expect(body).not.toHaveProperty('clientToolResultApproval');
    expect(body).not.toHaveProperty('skillDiscoveryCalls');
    const history = JSON.stringify(body.messages);
    if (round === 1) {
      await route.fulfill(pluginResponse(round, { name: 'local_skill_editor_create', input: local }));
    } else if (round === 2) {
      const parts = body.messages.at(-1).parts as { toolName?: string; output?: { structuredContent: { skillId: string } } }[];
      localId = parts.find(part => part.toolName === 'local_skill_editor_create')!.output!.structuredContent.skillId;
      expect(localId).toMatch(/^local:/);
      await route.fulfill(pluginResponse(round, undefined, 'Local skill created.'));
    } else if (round === 3) {
      expect(history).not.toContain(remote.id);
      expect(JSON.stringify(body.messages[0])).not.toContain(localId);
      expect(downloads).toBe(0);
      await route.fulfill(pluginResponse(round, { name: 'discover_skills', input: {} }));
    } else if (round === 4) {
      expect(history).toContain(localId);
      expect(history).toContain(remote.id);
      expect(history).not.toContain(remoteInstructions);
      expect(downloads).toBe(0);
      await route.fulfill(pluginResponse(round, { name: 'activate_discovered_skill', input: { skill_id: localId } }));
    } else if (round === 5) {
      expect(history).toContain(local.instructions);
      expect(downloads).toBe(0);
      await route.fulfill(pluginResponse(round, { name: 'activate_discovered_skill', input: { skill_id: remote.id } }));
    } else if (round === 6) {
      expect(history).toContain(remoteInstructions);
      expect(downloads).toBe(1);
      await route.fulfill(pluginResponse(round, undefined, 'Both skills activated.'));
    } else {
      expect(round).toBe(7);
      expect(history).not.toMatch(/discover_skills|activate_discovered_skill/);
      expect(history).not.toContain(remoteInstructions);
      await route.fulfill(pluginResponse(round, undefined, 'Next turn complete.'));
    }
  });

  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('switch', { name: 'Skill Discovery', exact: true }).check();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Skill Editor', exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (text: string) => { await composer.fill(text); await composer.press('Enter'); };
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await send('Create my inventory skill.');
  await approve.click();
  await expect(page.getByText('Local skill created.', { exact: true })).toBeVisible();
  await page.reload();
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  await send('Find and activate appropriate skills.');
  await expect(approve).toBeVisible();
  expect(downloads).toBe(0);
  await approve.click();
  await expect.poll(() => round).toBe(4);
  expect(listings).toBeGreaterThan(0);
  await approve.click();
  await expect.poll(() => round).toBe(5);
  expect(downloads).toBe(0);
  await approve.click();
  await expect(page.getByText('Both skills activated.', { exact: true })).toBeVisible();
  await send('Continue in a separate turn.');
  await expect(page.getByText('Next turn complete.', { exact: true })).toBeVisible();
  expect(downloads).toBe(1);
});

test('Google Multi Speaker edits one downloadable transcript and saves its rendered speech', async ({ page }) => {
  await mockModels(page, [{ id: geminiSpeech, type: 'speech' }]);
  const prefix = 'local_google_multi_speaker_';
  let round = 0, fileId: string;
  const name = 'Studio dialogue.json';
  const expectedInput = [{ type: 'user_input', content: [
    { type: 'text', text: 'Hello Joe!', annotations: [{ type: 'speech_metadata', speaker: 'Jane' }] },
    { type: 'text', text: 'Hello Jane!', annotations: [{ type: 'speech_metadata', speaker: 'Joe', style: 'cheerful' }] },
  ] }];
  await page.route('**/gateway/api/speech', route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ model: geminiSpeech, outputFormat: 'wav', providerOptions: { google: { generation_config: {
      speech_config: { speakers: [{ speaker: 'Jane', voice: 'Kore' }, { speaker: 'Joe', voice: 'Puck' }] },
    } } } });
    expect(JSON.parse(body.text)).toEqual(expectedInput);
    return route.fulfill({ json: { audio: { base64: speechWav().toString('base64'), format: 'wav', mimeType: 'audio/wav' } } });
  });
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    expect(body.tools.map((tool: { name: string }) => tool.name)).toContain(prefix + 'create');
    expect(body.tools.every((tool: { name: string }) => !tool.name.startsWith('local_agent_'))).toBe(true);
    round++;
    if (round === 1) return route.fulfill(pluginResponse(round, { name: prefix + 'create', input: { fileName: name } }));
    const result = (toolName: string) => body.messages.flatMap((message: { parts: unknown[] }) => message.parts)
      .findLast((part: { toolName?: string; output?: unknown }) => part.toolName === prefix + toolName && part.output)?.output;
    if (round === 2) {
      fileId = result('create').structuredContent.fileId;
      expect(fileId).toBeTruthy();
      return route.fulfill(pluginResponse(round, { name: prefix + 'append_turn', input: { fileId, speaker: 'Joe', text: 'Hello Jane!', style: 'cheerful' } }));
    }
    if (round === 3) {
      expect(result('append_turn').structuredContent).toMatchObject({ fileId, turnCount: 1 });
      return route.fulfill(pluginResponse(round, { name: prefix + 'insert_turn', input: { fileId, position: 1, speaker: 'Jane', text: 'Hello Joe!' } }));
    }
    if (round === 4) {
      expect(result('insert_turn').structuredContent).toMatchObject({ fileId, turnCount: 2, speakers: ['Jane', 'Joe'] });
      return route.fulfill(pluginResponse(round, { name: prefix + 'synthesize', input: { fileId, firstVoice: 'Kore', secondVoice: 'Puck' } }));
    }
    expect(round).toBe(5);
    expect(result('synthesize')).toMatchObject({ structuredContent: { savedIn: 'My speech', title: 'Studio dialogue', model: geminiSpeech } });
    return route.fulfill(pluginResponse(round, undefined, 'Transcript saved.'));
  });

  await page.goto('/');
  await connectLaunchFixture(page);
  await showSettings(page);
  await addKey(page, 'Google', 'test-google-key');
  await closeSettings(page);
  await chooseChatModel(page);
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await expect(settings.getByRole('switch', { name: 'Agent Editor', exact: true })).not.toBeChecked();
  await settings.getByRole('switch', { name: 'Google Multi Speaker', exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Make a short dialogue transcript.');
  await composer.press('Enter');
  for (const request of [1, 2, 3, 4]) {
    await expect.poll(() => round).toBe(request);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
  }
  await expect(page.getByText('Transcript saved.', { exact: true })).toBeVisible();

  await page.goto('/files');
  await expect(page.getByRole('article')).toHaveCount(1);
  const transcript = page.getByRole('article', { name, exact: true });
  const downloading = page.waitForEvent('download');
  await transcript.getByRole('button', { name: `Download ${name}` }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(name);
  expect(JSON.parse(await readFile((await download.path())!, 'utf8'))).toEqual(expectedInput);
  await page.goto('/speech');
  await expect(page.getByRole('region', { name: 'My speech' }).getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'Studio dialogue.wav');
});

const modelPicker = (page: Page) => page.getByRole('button', { name: 'Model', exact: true });
async function chooseModel(page: Page, name: string) {
  const picker = modelPicker(page);
  await expect(picker).toBeEnabled();
  if (await picker.textContent() !== name) {
    await picker.click();
    await page.getByRole('option', { name, exact: true }).click();
    const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
    if (await search.isVisible()) await search.press('Escape');
  }
  await expect(picker).toHaveText(name);
}
const chooseChatModel = (page: Page) => chooseModel(page, 'gpt-4.1-mini');

for (const mode of ['queue', 'steer', 'late'] as const) test(`text chat ${mode === 'queue' ? 'pauses and resumes its local FIFO' :
  mode === 'steer' ? 'steers over the same route' : 'queues a steer the gateway did not submit'}`, async ({ page }) => {
  const managed = mode !== 'queue';
  const modelId = managed ? 'openai/agent/agent_queue' : model;
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: modelId,
    ...(managed && { name: 'Queue agent', type: 'language', tags: ['agent', 'steering'] }) }] } }));
  await page.addInitScript(({ managed, accept }) => {
    const state = window as unknown as { chatBodies: any[]; finishReply: () => void };
    const fetcher = window.fetch.bind(window);
    const encoder = new TextEncoder();
    state.chatBodies = [];
    window.fetch = (input, init) => {
      if (typeof input !== 'string' || !input.endsWith('/gateway/api/chat') || typeof init?.body !== 'string') return fetcher(input, init);
      const body = JSON.parse(init.body);
      state.chatBodies.push(body);
      if (body.providerMetadata?.openai?.session_input) {
        return Promise.resolve(Response.json({ accepted: accept }));
      }
      const round = state.chatBodies.length;
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start(controller) {
        const emit = (value: object) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
        const id = `reply-${round}`;
        emit({ type: 'start', messageId: id });
        if (managed && round === 1) {
          emit({ type: 'tool-input-available', toolCallId: 'session', toolName: 'create_openai_agent_session', input: {}, dynamic: true, providerExecuted: true });
          emit({ type: 'tool-output-available', toolCallId: 'session', output: { session_reference: 'protected-ref' }, dynamic: true, providerExecuted: true });
        }
        emit({ type: 'text-start', id });
        emit({ type: 'text-delta', id, delta: `Reply ${round}` });
        const finish = () => {
          emit({ type: 'text-end', id });
          emit({ type: 'finish', finishReason: 'stop' });
          controller.close();
        };
        if (round === 1) state.finishReply = finish;
        else finish();
      } }), { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } }));
    };
  }, { managed, accept: mode === 'steer' });
  const bodies = () => page.evaluate(() => (window as unknown as { chatBodies: any[] }).chatBodies);
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseModel(page, managed ? 'Queue agent' : 'gpt-4.1-mini');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const queuedIndicators = page.getByRole('button', { name: 'Queued', exact: true });
  const send = async (text: string) => {
    await composer.fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
  };
  await send('Start the reply');
  await expect(page.getByText('Reply 1', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await send('First follow-up');
  if (managed) {
    await expect.poll(bodies).toHaveLength(2);
    const [, steer] = await bodies();
    expect(steer.messages).toEqual([]);
    expect(steer.providerMetadata.openai).toMatchObject({ session_reference: 'protected-ref', session_input: { text: 'First follow-up' } });
    await expect(queuedIndicators).toHaveCount(mode === 'steer' ? 0 : 1);
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await page.evaluate(() => (window as unknown as { finishReply(): void }).finishReply());
    if (mode === 'steer') {
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
      await send('Next normal turn');
    }
    await expect.poll(bodies).toHaveLength(3);
    const final = (await bodies())[2];
    if (mode === 'steer') expect(JSON.stringify(final)).not.toContain('First follow-up');
    else {
      expect(final.providerMetadata?.openai?.session_input).toBeUndefined();
      expect(final.messages.at(-1).parts.at(-1).text).toBe('First follow-up');
    }
  } else {
    await send('Second follow-up');
    await expect(queuedIndicators).toHaveCount(2);
    const firstFollowUp = page.getByRole('article', { name: 'You', exact: true }).filter({
      has: page.getByText('First follow-up', { exact: true }),
    });
    const actions = firstFollowUp.locator('.chat-message-actions');
    const copy = actions.getByRole('button', { name: 'Copy user message', exact: true });
    const queued = actions.getByRole('button', { name: 'Queued', exact: true });
    await expect(queued).toBeVisible();
    await expect(queued).toBeDisabled();
    await expect(queued).toHaveText('');
    await expect(copy.or(queued).first()).toHaveAccessibleName('Copy user message');
    await expect(queued).toHaveCSS('width', await copy.evaluate(button => getComputedStyle(button).width));
    await expect(firstFollowUp.locator('.chat-badge')).toHaveCount(0);
    expect(await bodies()).toHaveLength(1);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    const resume = page.getByRole('button', { name: 'Resume', exact: true });
    await expect(resume).toBeVisible();
    await expect(queuedIndicators).toHaveCount(2);
    expect(await bodies()).toHaveLength(1);
    await resume.click();
    await expect.poll(bodies).toHaveLength(3);
    const [, first, second] = await bodies();
    expect(first.messages.at(-1).parts.at(-1).text).toBe('First follow-up');
    expect(second.messages.at(-1).parts.at(-1).text).toBe('Second follow-up');
    await expect(queuedIndicators).toHaveCount(0);
  }
});

async function addKey(page: Page, provider = 'OpenAI', key = fakeKey) {
  await page.getByRole('tab', { name: 'API keys', exact: true }).click();
  const panel = page.getByRole('tabpanel', { name: 'API keys', exact: true });
  await panel.getByRole('button', { name: 'Add API key', exact: true }).click();
  await selectKeyProvider(panel, provider);
  const input = panel.getByLabel('API key', { exact: true });
  await input.fill(key);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Provider key saved.');
  await expect(input).toHaveCount(0);
}

async function mockModels(page: Page, extra: { id: string; type: string }[] = []) {
  await page.route('**/gateway/v1/models', async (route) => {
    expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
    await route.fulfill({ json: { data: [{ id: model }, { id: 'imagerouter/a/b', type: 'image' }, ...extra] } });
  });
}

async function openWorldFixture(page: Page, mode: 'normal' | 'google-error' | 'no-stop-ack' | 'terminal-error') {
  const id = 'google/genie-4';
  const permanent = 'test-google-world-key';
  const ephemeral = 'auth_tokens/world-fixture';
  const origin = 'https://generativelanguage.googleapis.com';
  const interaction = `${origin}/v1beta/interactions/world_1`;
  const events: { event_type: string; action?: string; input?: string; content?: { type: string; text: string }[] }[] = [];
  let tokenRequests = 0;
  let ordinaryChat = 0;
  await page.exposeFunction('receiveWorldFixtureEvent', (event: typeof events[number]) => events.push(event));
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id, name: 'Genie 4', type: 'language', tags: ['realtime'] }] } }));
  await page.route(`**/gateway/api/realtime/token/${id}`, async route => {
    tokenRequests++;
    expect(await route.request().headerValue('x-google-key')).toBe(permanent);
    await route.fulfill({ json: { token: ephemeral, url: interaction } });
  });
  await page.route('**/gateway/api/chat', route => { ordinaryChat++; return route.abort(); });
  await page.route(`${interaction}:webrtc*`, async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const requestHeaders = Object.values(await route.request().allHeaders()).join(' ');
    expect(`${route.request().url()} ${requestHeaders}`).toContain(ephemeral);
    expect(requestHeaders).not.toContain(permanent);
    const answer = await page.evaluate(async ({ offer, mode }) => {
      const peer = new RTCPeerConnection();
      const canvas = document.createElement('canvas');
      canvas.width = 320; canvas.height = 180;
      const context = canvas.getContext('2d')!;
      let hue = 0;
      const paint = setInterval(() => { context.fillStyle = `hsl(${hue++} 80% 50%)`; context.fillRect(0, 0, 320, 180); }, 40);
      const video = canvas.captureStream(25);
      const sound = new AudioContext();
      const audio = sound.createMediaStreamDestination();
      const tone = sound.createOscillator();
      tone.connect(audio); tone.start();
      void sound.resume();
      peer.addTrack(video.getVideoTracks()[0], video);
      peer.addTrack(audio.stream.getAudioTracks()[0], audio.stream);
      peer.ondatachannel = ({ channel }) => {
        channel.onopen = () => {
          if (mode !== 'normal') return;
          const sample = JSON.stringify({ event_type: 'interaction.status_update', event_id: 'world_usage_1', status: 'in_progress',
            usage: { total_tokens: 4, total_audio_video_seconds: 3 } });
          channel.send(sample); channel.send(sample);
        };
        channel.onmessage = ({ data }) => {
          const event = JSON.parse(data);
          void (window as unknown as { receiveWorldFixtureEvent: (event: unknown) => Promise<void> }).receiveWorldFixtureEvent(event);
          if (event.event_type === 'interaction.complete' && mode !== 'no-stop-ack') channel.send(JSON.stringify({
            event_type: 'interaction.completed', status: mode === 'terminal-error' ? { code: 8, message: 'The generation quota was reached.' } : { code: 0 },
            ...(mode === 'normal' && { usage: { total_tokens: 11, total_audio_video_seconds: 7 } }),
          }));
          if (mode === 'google-error' && event.event_type === 'input') {
            if (event.content[0]?.text === 'Start a new scene.') channel.send(JSON.stringify({ event_type: 'error',
              error: { code: 'INVALID_ARGUMENT', message: 'Keep steering inside the current scene. auth_tokens/world-fixture', details: 'private provider details' } }));
            if (event.content[0]?.text === 'Disconnect the fixture.') channel.close();
          }
        };
        channel.onclose = () => { clearInterval(paint); tone.stop(); void sound.close(); peer.close(); };
      };
      await peer.setRemoteDescription({ type: 'offer', sdp: offer });
      await peer.setLocalDescription(await peer.createAnswer());
      if (peer.iceGatheringState !== 'complete') await new Promise<void>(resolve => {
        const timeout = setTimeout(resolve, 2500);
        peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') { clearTimeout(timeout); resolve(); } };
      });
      return peer.localDescription!.sdp;
    }, { offer: route.request().postDataJSON().offer_sdp as string, mode });
    await route.fulfill({ headers, json: { answer_sdp: answer } });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page, 'Google', permanent); await closeSettings(page);
  await chooseModel(page, 'Genie 4');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('A garden with a fountain.');
  await page.getByRole('button', { name: 'Realtime', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'World', exact: true })).toHaveAttribute('aria-selected', 'true');
  const liveVideo = page.locator('video[aria-label="Live generated world"]');
  const playhead = () => liveVideo.evaluate(video => (video as HTMLVideoElement).currentTime);
  await expect.poll(playhead).toBeGreaterThan(0);
  const steer = async (text: string) => {
    await composer.fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
  };
  const inputs = () => events.filter(event => event.event_type === 'input').map(event => event.content);
  return { events, inputs, composer, steer, playhead, assertSingleWorld() {
    expect(tokenRequests).toBe(1);
    expect(ordinaryChat).toBe(0);
  } };
}

async function savedConversations(page: Page) {
  return page.evaluate(async () => {
    const open = indexedDB.open('streaik-conversations');
    const db = await new Promise<IDBDatabase>((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
    try {
      const request = db.transaction('conversations').objectStore('conversations').getAll();
      return await new Promise<Conversation[]>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    } finally { db.close(); }
  });
}

test('Genie steers over one WebRTC session and replays inline media after reload', async ({ page }) => {
  const world = await openWorldFixture(page, 'normal');
  await expect(page.getByText('Focus the world to move', { exact: false })).toHaveCount(0);
  await page.getByRole('group', { name: 'World keyboard controls' }).focus();
  await page.keyboard.down('ArrowLeft');
  await world.composer.focus(); // Blur releases the held key.
  await page.keyboard.up('ArrowLeft');
  const lookUp = page.getByRole('button', { name: 'Look up', exact: true });
  const movement = () => world.events.filter(event => event.event_type === 'user_action').map(event => [event.action, event.input]);
  await lookUp.click();
  await expect.poll(movement).toHaveLength(4);
  await lookUp.click();
  await expect.poll(movement).toEqual([
    ['key_down', 'arrow_left'], ['key_up', 'arrow_left'], ['key_down', 'arrow_up'], ['key_up', 'arrow_up'],
    ['key_down', 'arrow_up'], ['key_up', 'arrow_up'],
  ]);
  const before = await world.playhead();
  await world.steer('Make the fountain glow.');
  await expect.poll(world.inputs).toEqual(Array.from({ length: 10 }, () => [{ type: 'text', text: 'Make the fountain glow.' }]));
  await expect.poll(world.playhead).toBeGreaterThan(before + 0.5);
  await page.getByRole('button', { name: 'Stop realtime world' }).click();
  await expect(page.getByText('World finished.', { exact: true })).toBeVisible();
  expect(world.events.filter(event => event.event_type === 'world_setup')).toHaveLength(1);
  expect(world.events.filter(event => event.event_type === 'interaction.complete')).toHaveLength(1);
  await expect(page.locator('video[aria-label="World recording"]')).toBeVisible();
  await expect.poll(async () => {
    const json = JSON.stringify(await savedConversations(page));
    return json.includes('"type":"audio","mimeType":"audio/') && json.includes('"outcome":"completed"') && !json.includes('auth_tokens/');
  }).toBe(true);
  await page.reload();
  await expect(page.locator('video[aria-label="World recording"]')).toBeVisible();
  const conversations = await savedConversations(page);
  const usageRows = conversations.flatMap(c => c.messages).filter(message => message.metadata?.usage);
  expect(usageRows).toHaveLength(1);
  expect(usageRows[0].metadata).toMatchObject({ model: 'google/genie-4', usage: { totalTokens: 11, durationInSeconds: 7 },
    providerMetadata: { google: { usageScope: 'session', usageFinal: true } } });
  expect(buildUsageAnalytics({ conversations, providers: {} }).modelStats.get('google/genie-4')).toMatchObject({ tokens: 11, messagesWithCost: 0 });

  // Keep the real recording but simulate a saved world with only its audio track.
  const conversation = conversations.find(({ id }) => new URL(page.url()).pathname === `/c/${id}`)!;
  for (const part of conversation.messages.flatMap(message => message.parts)) {
    if (!isWorldPart(part) || !('output' in part)) continue;
    const output = readWorldOutput(part.output);
    if (output) output.content = output.content.filter(block => block.type === 'audio');
  }
  await page.evaluate(serialized => new Promise<void>((resolve, reject) => {
    const conversation = JSON.parse(serialized) as Conversation;
    const open = indexedDB.open('streaik-conversations');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('conversations', 'readwrite');
      const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
      tx.objectStore('conversations').put(conversation, [scope, conversation.id]);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), JSON.stringify(conversation));
  await page.reload();
  await expect(page.getByText('Only audio was saved for this world.', { exact: true })).toBeVisible();
  const audio = page.getByRole('group', { name: 'World audio recording', exact: true });
  await audio.getByRole('button', { name: 'Play', exact: true }).click();
  const recording = page.locator('audio[aria-label="World audio recording"]');
  await expect.poll(() => recording.evaluate((node: HTMLAudioElement) => node.currentTime)).toBeGreaterThan(0);
  world.assertSingleWorld();
});

test('Genie shows a Google input error without ending a live world, and preserves it on disconnect', async ({ page }) => {
  const world = await openWorldFixture(page, 'google-error');
  await world.steer('Start a new scene.');
  const detail = page.getByText(/INVALID_ARGUMENT: Keep steering inside the current scene/);
  await expect(detail).toBeVisible();
  await expect(detail).not.toContainText('world-fixture');
  await expect(detail).not.toContainText('private provider details');
  const before = await world.playhead();
  await page.getByRole('button', { name: 'Move forward', exact: true }).click();
  await expect.poll(() => world.events.filter(event => event.input === 'key_w').map(event => event.action)).toEqual(['key_down', 'key_up']);
  await expect.poll(world.playhead).toBeGreaterThan(before + 2);
  expect(world.inputs()).toHaveLength(1); // No further pulses once Google rejects the input.

  await world.steer('Disconnect the fixture.');
  await expect(page.getByText('Google did not confirm that the world stopped.', { exact: false })).toBeVisible();
  await expect(detail).toBeVisible();
  await expect.poll(async () => {
    const json = JSON.stringify(await savedConversations(page));
    return json.includes('"outcome":"failed"') && json.includes('"issue":"google"') &&
      !json.includes('Keep steering inside') && !json.includes('private provider details') && !json.includes('auth_tokens/');
  }).toBe(true);
  world.assertSingleWorld();
});

test('Genie delivers the cancel fallback when Google does not acknowledge Stop', async ({ page }) => {
  const world = await openWorldFixture(page, 'no-stop-ack');
  await page.getByRole('button', { name: 'Stop realtime world' }).click();
  await expect(page.getByText('Google did not confirm that the world stopped.', { exact: false })).toBeVisible();
  expect(world.events.filter(event => event.event_type.startsWith('interaction.')).map(event => event.event_type))
    .toEqual(['interaction.complete', 'interaction.cancel']);
  world.assertSingleWorld();
});

test('Genie displays a terminal Google error even when Stop was acknowledged', async ({ page }) => {
  const world = await openWorldFixture(page, 'terminal-error');
  await page.getByRole('button', { name: 'Stop realtime world' }).click();
  await expect(page.getByText(/The generation quota was reached/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop realtime world' })).toHaveCount(0);
  await expect(page.getByText('World finished.', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Google did not confirm/)).toHaveCount(0);
  world.assertSingleWorld();
});

test('new chat shows a skeleton instead of the model picker while models load', async ({ page }) => {
  const modelsResponse = Promise.withResolvers<void>();
  await page.route('**/gateway/v1/models', async route => {
    await modelsResponse.promise;
    await route.fulfill({ json: { data: [{ id: model, type: 'language', name: 'Fixture Chat Model' }] } });
  });
  const skeleton = page.getByRole('status', { name: 'Loading models...', exact: true });
  const picker = page.getByRole('button', { name: 'Model', exact: true });
  try {
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    await expect(skeleton).toBeVisible();
    await expect(picker).toHaveCount(0);
    await expect(page.getByRole('main').getByText(/^Loading models/)).toHaveCount(0);
  } finally { modelsResponse.resolve(); }

  await expect(skeleton).toHaveCount(0);
  await expect(picker).toBeEnabled();
  await picker.click();
  await expect(page.getByRole('option', { name: /Fixture Chat Model/ })).toBeVisible();
});

const launchModels = [
  { id: model, type: 'language', name: 'Linked Chat', path: '/' },
  { id: 'openai/gpt-image-1', type: 'image', name: 'Linked Image', path: '/images' },
  { id: 'google/veo-3.1-generate', type: 'video', name: 'Linked Video', path: '/videos' },
  { id: 'openai/gpt-4o-mini-tts', type: 'speech', name: 'Linked Speech', path: '/speech' },
  { id: 'openai/gpt-transcribe', type: 'transcription', tags: ['realtime'], name: 'Linked Transcription', path: '/transcriptions' },
  { id: 'openai/gpt-realtime', type: 'audio', tags: ['realtime'], name: 'Linked Voice', path: '/' },
] as const;
const defaultLaunchChat = 'openai/gpt-6.1-terra';
const launchCatalog = { data: [...launchModels, { id: defaultLaunchChat, type: 'language' },
  { id: 'openai/text-embedding-3-small', type: 'embedding', name: 'Embeddings only' }] };
const modelLink = (path: string, id: string, q?: string) => `${path}?${new URLSearchParams({ model: id, ...(q && { q }) })}`;
async function connectLaunchFixture(page: Page, google = false) {
  await showSettings(page);
  if (google) await addKey(page, 'Google', 'test-google-key');
  else await addKey(page);
  await closeSettings(page);
}

type TestCoordinates = { latitude: number; longitude: number; accuracy: number };
type TestGeolocation = Window & { locationLookups: { options?: PositionOptions; respond: (result: TestCoordinates | number) => void }[] };
const firstFix = { latitude: 52.25, longitude: 5.125, accuracy: 30 };
async function openLocationTools(page: Page) {
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: /^Local(?: \(\d+\))?$/ }).click();
  return { settings, location: settings.getByRole('switch', { name: 'Location', exact: true }) };
}
const locationLookups = (page: Page) => page.evaluate(() => (window as unknown as TestGeolocation).locationLookups.map(({ options }) => options));
async function mockGeolocation(page: Page) {
  await page.addInitScript(() => {
    const fixture = window as unknown as TestGeolocation;
    fixture.locationLookups = [];
    Object.defineProperty(navigator, 'geolocation', { value: {
      getCurrentPosition(success: PositionCallback, error: PositionErrorCallback, options: PositionOptions) {
        fixture.locationLookups.push({ options, respond: result => typeof result === 'number' ? error({ code: result } as GeolocationPositionError) :
          success({ coords: { ...result, altitude: 20 } } as GeolocationPosition) });
      },
    } });
  });
}

async function respondToLocation(page: Page, index: number, result: TestCoordinates | number) {
  await expect.poll(() => locationLookups(page)).toHaveLength(index + 1);
  await page.evaluate(({ index, result }) => (window as unknown as TestGeolocation).locationLookups[index].respond(result), { index, result });
}

test('chat location: only approved tool calls read coordinates, never the system context', async ({ page }) => {
  await mockGeolocation(page);
  await mockModels(page);
  const name = 'get_current_location';
  const requests: { messages: { role: string; parts: { toolCallId?: string; output?: unknown }[] }[]; tools?: { name: string }[] }[] = [];
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    const n = requests.length;
    const id = `location-${n}`;
    const stream = n === 3 || n === 5 ? [
      { type: 'start', messageId: id }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId: id, toolName: name, input: {}, dynamic: true },
      { type: 'tool-approval-request', toolCallId: id, approvalId: `review-${id}`, signature: 'fixture-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
      : n === 4 || n === 6 ? sse(`Location reply ${n}`, n).replace(/^data: [^\n]+\n\n/, '') : sse(`Location reply ${n}`, n);
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: stream });
  });
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (turn: number) => { await composer.fill(`Location question ${turn}`); await composer.press('Enter'); };
  const reply = (turn: number) => expect(page.getByText(`Location reply ${turn}`, { exact: true })).toBeVisible();
  const openTools = () => openLocationTools(page);
  const disabled = await openTools();
  await expect(disabled.location).not.toBeChecked();
  await disabled.settings.getByRole('button', { name: 'Close', exact: true }).click();
  await send(1); await reply(1);
  expect(requests[0].tools?.map(tool => tool.name) ?? []).not.toContain(name);
  const enabled = await openTools();
  await enabled.location.check();
  await enabled.settings.getByRole('button', { name: 'Close', exact: true }).click();
  await send(2); await reply(2);
  expect(requests[1].tools).toEqual(expect.arrayContaining([expect.objectContaining({ name })]));
  expect(await locationLookups(page)).toEqual([]);

  const review = page.getByRole('dialog', { name: 'Tool', exact: true });
  await send(3);
  await expect(review).toContainText(name);
  expect(await locationLookups(page)).toEqual([]);
  await review.getByRole('button', { name: 'Approve', exact: true }).click();
  await respondToLocation(page, 0, firstFix);
  await reply(4);
  const output = (n: number) => requests[n].messages.at(-1)?.parts.find(part => part.toolCallId)?.output;
  expect(output(3)).toEqual({ content: [], structuredContent: firstFix });

  await send(5);
  await review.getByRole('button', { name: 'Approve', exact: true }).click();
  await respondToLocation(page, 1, 1);
  await reply(6);
  expect(output(5)).toEqual({ isError: true, content: [{ type: 'text', text: expect.stringContaining('Location permission was denied.') }] });
  expect(await locationLookups(page)).toEqual(Array(2).fill({ maximumAge: 0, timeout: 5000 }));
  for (const request of requests) {
    expect(JSON.stringify(request.messages.filter(({ role }) => role === 'system'))).not.toMatch(/latitude|longitude|accuracy/);
  }

  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  await context.getByRole('tab', { name: 'User', exact: true }).click();
  await expect(context.getByRole('tree', { name: 'JSON' })).not.toContainText('location');
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  await page.reload();
  await expect((await openTools()).location).toBeChecked();
  expect(await locationLookups(page)).toEqual([]);
});

test('chat location: legacy location sharing does not turn on the plugin', async ({ page }) => {
  await mockGeolocation(page);
  await page.addInitScript(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik-chat-preferences:${scope}`, JSON.stringify({ shareLocation: true }));
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id: 'openai/gpt-6-luna' }] } }));
  const requests: string[] = [];
  await page.route('**/gateway/api/chat', route => {
    const body = JSON.stringify(route.request().postDataJSON());
    requests.push(body);
    const text = body.includes('Name the conversation') ? 'An automatic title' : body.includes('Automatic location question') ? 'Automatic reply' : 'Welcome to the chat';
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse(text, requests.length) });
  });
  await page.goto(modelLink('/', model, 'Automatic location question'));
  await connectLaunchFixture(page);
  await expect(page.getByText('Automatic reply', { exact: true })).toBeVisible();
  await expect.poll(() => requests.some(body => body.includes('Name the conversation'))).toBe(true);
  expect(await locationLookups(page)).toEqual([]);
  expect(requests.every(body => !/latitude|get_current_location/.test(body))).toBe(true);
  await showSettings(page);
  await expect(page.getByRole('tabpanel', { name: 'General', exact: true }).getByRole('switch', { name: 'Share location' })).toHaveCount(0);
  await closeSettings(page);
  await expect((await openLocationTools(page)).location).not.toBeChecked();
});

test('Share theme is on by default and omits the theme after a persisted opt-out', async ({ page }) => {
  await mockModels(page);
  const users: unknown[] = [];
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    const text = body.messages.find(({ role }: { role: string }) => role === 'system')?.parts
      .find(({ text }: { text?: string }) => text?.startsWith('{"preferredLanguage"'))?.text;
    users.push(text && JSON.parse(text));
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Theme reply ${users.length}`, users.length) });
  });
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  const themeSettings = async () => {
    const settings = await showSettings(page);
    await settings.getByRole('tab', { name: 'Theme', exact: true }).click();
    return settings.getByRole('tabpanel', { name: 'Theme', exact: true });
  };
  const send = async (n: number) => {
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(`Theme question ${n}`);
    await composer.press('Enter');
    await expect(page.getByText(`Theme reply ${n}`, { exact: true })).toBeVisible();
  };
  const panel = await themeSettings();
  const shareTheme = panel.getByLabel('Share theme', { exact: true });
  await expect(shareTheme).toBeChecked();
  await closeSettings(page);
  await send(1);
  expect(users[0]).toEqual({ preferredLanguage: 'en', darkMode: expect.any(Boolean), theme: 'shadcn' });

  await themeSettings();
  await selectTheme(page, panel.getByRole('combobox', { name: 'Theme', exact: true }), 'html');
  await closeSettings(page);
  await send(2);
  expect(users[1]).toEqual({ preferredLanguage: 'en', darkMode: expect.any(Boolean), theme: 'HTML' });

  await themeSettings();
  await shareTheme.uncheck();
  await closeSettings(page);
  await page.reload();
  await themeSettings();
  await expect(shareTheme).not.toBeChecked();
  await closeSettings(page);
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  await send(3);
  expect(users[2]).toEqual({ preferredLanguage: 'en', darkMode: expect.any(Boolean) });
});

test('model deep links: catalog cards offer an icon-only action for runnable models', async ({ page }) => {
  const newModel = { id: 'new-gateway-provider/beast-nano', type: 'language', name: 'New Provider Chat', path: '/' };
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [...launchCatalog.data, newModel] } }));
  await page.goto('/models');
  await connectLaunchFixture(page);
  await expect(page.getByRole('heading', { name: 'Embeddings only' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Use Embeddings only' })).toHaveCount(0);
  for (const entry of [...launchModels, newModel]) {
    const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: entry.name, exact: true }) });
    const footer = card.locator('footer');
    const action = footer.getByRole('link', { name: `Use ${entry.name}`, exact: true });
    await expect(footer.getByRole('button', { name: `Favorite ${entry.name}`, exact: true })).toBeVisible();
    await expect(action).toHaveAttribute('href', modelLink(entry.path, entry.id));
    await expect(action).toHaveText('');
    await expect(action.locator('svg')).toBeVisible();
    await action.focus();
    await action.press('Enter');
    await expect(page).toHaveURL(url => url.pathname === entry.path && url.searchParams.get('model') === entry.id);
    await expect(modelPicker(page)).toHaveText(entry.name);
    await page.goBack();
    await expect(page).toHaveURL(/\/models$/);
  }
});

const alternateMediaModels = {
  image: 'openai/gpt-image-1-mini',
  video: 'google/veo-3.1-fast-generate',
  speech: 'openai/tts-1',
  transcription: 'openai/whisper-1',
};
for (const entry of launchModels.filter(entry => entry.path !== '/')) {
  test(`media model favorites: ${entry.type} groups favorites first and shares them with the catalog`, async ({ page }) => {
    const alternate = 'Another model';
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [...launchCatalog.data,
      { id: alternateMediaModels[entry.type], type: entry.type, name: alternate }] } }));
    await page.goto(modelLink(entry.path, entry.id));
    await connectLaunchFixture(page);
    const picker = modelPicker(page);
    const star = page.getByRole('button', { name: `Favorite ${entry.name}`, exact: true });
    await expect(picker).toHaveText(entry.name);
    await expect(star).toHaveAttribute('aria-pressed', 'false');
    await star.click();
    await expect(star).toHaveAttribute('aria-pressed', 'true');

    const list = page.getByRole('listbox', { name: 'Model', exact: true });
    const favorites = list.getByRole('group', { name: 'Favorites', exact: true });
    await picker.click();
    await expect(list.getByRole('group').first()).toHaveAccessibleName('Favorites');
    await expect(favorites.getByRole('option', { selected: true })).toHaveText(entry.name);
    await expect(list.getByRole('option', { name: entry.name, exact: true })).toHaveCount(1);
    await expect(list.getByRole('option', { name: alternate, exact: true })).toBeVisible();
    await page.reload();
    await connectLaunchFixture(page);
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    await picker.click();
    await expect(list.getByRole('group').first()).toHaveAccessibleName('Favorites');
    await page.keyboard.press('Escape');

    await openCatalog(page, 'Models');
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    await star.click();
    await page.getByRole('link', { name: `Use ${entry.name}`, exact: true }).click();
    await expect(star).toHaveAttribute('aria-pressed', 'false');
    await picker.click();
    await expect(favorites).toHaveCount(0);
    await expect(list.getByRole('option', { selected: true })).toHaveText(entry.name);
  });
}

test('model deep links: prompts wait for the catalog, use the exact model, and start a fresh chat', async ({ page }) => {
  const requested = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<void>();
  await page.route('**/gateway/v1/models', async route => {
    requested.resolve();
    await loaded.promise;
    await route.fulfill({ json: launchCatalog });
  });
  const posts: { model: string; messages: { role: string; parts: { type: string; text?: string }[] }[] }[] = [];
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Linked reply ${posts.length}`, posts.length, body.model) });
  });
  const prompt = 'Café + tea & cake?\nYes!';
  await page.goto(`${modelLink('/', model, prompt)}&source=docs#start`);
  try {
    expect(posts).toHaveLength(0);
    await connectLaunchFixture(page);
    await requested.promise;
    expect(posts).toHaveLength(0);
    expect(new URL(page.url()).searchParams.get('q')).toBe(prompt);
  } finally { loaded.resolve(); }
  await expect(page.getByText('Linked reply 1', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(url => url.pathname.startsWith('/c/') && !url.searchParams.has('q'));
  const first = new URL(page.url());
  expect(first.searchParams.get('model')).toBe(model);
  expect(first.searchParams.get('source')).toBe('docs');
  expect(first.hash).toBe('#start');
  expect(posts[0].model).toBe(model);
  expect(posts[0].messages.filter(message => message.role === 'user').map(message => message.parts)).toEqual([[{ type: 'text', text: prompt }]]);

  await page.reload();
  await connectLaunchFixture(page);
  await expect(page.getByText('Linked reply 1', { exact: true })).toBeVisible();
  expect(posts).toHaveLength(1);

  await page.goto('/?q=Use+the+default');
  await connectLaunchFixture(page);
  await expect(page.getByText('Linked reply 2', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(url => url.pathname.startsWith('/c/') && url.pathname !== first.pathname && !url.searchParams.has('q'));
  expect(posts).toHaveLength(2);
  expect(posts[1].model).toBe(defaultLaunchChat);
  expect(posts[1].messages.filter(message => message.role === 'user').map(message => message.parts)).toEqual([[{ type: 'text', text: 'Use the default' }]]);
  await expect(page.getByText('Linked reply 1', { exact: true })).toHaveCount(0);
});

test('model deep links: media prompts submit once and preserve the selected model on history navigation', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: launchCatalog }));
  const sent: unknown[] = [];
  await page.route('**/gateway/api/images', route => {
    const body = route.request().postDataJSON();
    sent.push({ model: body.model, prompt: body.prompt });
    return route.fulfill({ json: { images: [imagePng], warnings: [], response: { modelId: body.model, timestamp: new Date().toISOString() } } });
  });
  await page.route('**/gateway/api/videos', route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { operation: 'google/linked_fixture' } });
  });
  await page.route('**/gateway/api/videos/google/linked_fixture', route => route.fulfill({ json: { status: 'pending' } }));
  await page.route('**/gateway/api/speech', route => {
    const body = route.request().postDataJSON();
    sent.push({ model: body.model, prompt: body.text });
    return route.fulfill({ json: { audio: { base64: speechWav().toString('base64'), format: 'wav', mediaType: 'audio/wav' } } });
  });
  const prompt = 'A paper boat + blue sky';
  const media = launchModels.slice(1, 4);
  for (const entry of media) {
    const path = entry.path === '/images' ? '/' : entry.path;
    await page.goto(modelLink(path, entry.id, prompt));
    await connectLaunchFixture(page, entry.path === '/videos');
    await expect(page).toHaveURL(url => url.pathname === entry.path && url.searchParams.get('model') === entry.id && !url.searchParams.has('q'));
    await expect(modelPicker(page)).toHaveText(entry.name);
    await expect.poll(() => sent, { message: `Exactly one request for ${entry.name}` }).toEqual(
      media.slice(0, media.indexOf(entry) + 1).map(({ id }) => ({ model: id, prompt })));
  }
  await expect(page.getByText(prompt, { exact: true })).toBeVisible();
  await openCatalog(page, 'Models');
  await page.goBack();
  await expect(modelPicker(page)).toHaveText('Linked Speech');
  await page.goForward();
  await page.goBack();
  await expect(modelPicker(page)).toHaveText('Linked Speech');
  expect(sent).toEqual(media.map(({ id }) => ({ model: id, prompt })));
});

test('model deep links: unknown models and audio-input workspaces never execute a prompt', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: () => {
      sessionStorage.setItem('linked-microphone', 'started');
      throw new Error('Unexpected microphone capture');
    } });
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: launchCatalog }));
  let posts = 0;
  await page.route(/\/gateway\/(?:api|v1)\//, route => {
    if (route.request().method() !== 'POST') return route.fallback();
    posts++;
    return route.abort();
  });
  const text = 'Do not auto-run';
  await page.goto(modelLink('/', 'openai/unknown-model', text));
  await connectLaunchFixture(page);
  await expect(page.getByText('The linked model is not available on this page or with this route.', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(text);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  for (const entry of launchModels.slice(4)) {
    await page.goto(modelLink(entry.path, entry.id, text));
    await connectLaunchFixture(page);
    await expect(modelPicker(page)).toHaveText(entry.name);
    await expect(page.getByText('The linked prompt was not run because this model needs audio input.')).toBeVisible();
    await expect(page).toHaveURL(url => !url.searchParams.has('q'));
  }
  expect(posts).toBe(0);
  expect(await page.evaluate(() => sessionStorage.getItem('linked-microphone'))).toBeNull();
});

test('model deep links: image edit prompts stay in the composer for manual submission', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: launchCatalog }));
  let sent = 0;
  await page.route(/\/gateway\/(?:api\/images|v1\/images\/)/, route => { sent++; return route.abort(); });
  await page.goto('/images');
  await connectLaunchFixture(page);
  await openRoute(page);
  await page.getByRole('menuitemradio', { name: '/v1/images/edits', exact: true }).click();

  const image = launchModels[1];
  const text = 'Add a yellow sail';
  await page.goto(modelLink(image.path, image.id, text));
  await connectLaunchFixture(page);
  await expect(modelPicker(page)).toHaveText(image.name);
  await expect(page.getByRole('textbox', { name: 'Image prompt' })).toHaveValue(text);
  await expect(page.getByText('Add a reference image to edit.')).toBeVisible();
  await expect(page).toHaveURL(url => !url.searchParams.has('q'));
  expect(sent).toBe(0);
});

test('OpenAI voice uses the existing model picker, composer slot, and conversation', async ({ page }) => {
  const realtime = 'openai/gpt-realtime', live = 'openai/gpt-live-camera-fixture';
  let liveOffers = 0;
  await page.addInitScript(() => {
    const probe = { sent: [] as Record<string, unknown>[], captures: 0, stops: 0, cameraCaptures: 0, cameraStops: 0,
      cameraChanges: [] as boolean[], liveAnswerApplied: false, deliver: (_event: object) => {} };
    Object.defineProperty(window, 'voiceProbe', { value: probe });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async (constraints: MediaStreamConstraints) => {
      if (constraints.video) {
        if (++probe.cameraCaptures === 1) throw new DOMException('Denied', 'NotAllowedError');
        const stream = document.createElement('canvas').captureStream();
        const track = stream.getVideoTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => { if (track.readyState === 'live') probe.cameraStops++; stop(); };
        return stream;
      }
      probe.captures++;
      const track = { enabled: true, stop() { probe.stops++; } };
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    } });
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function() { return this instanceof HTMLVideoElement ? Promise.resolve() : play.call(this); };
    Object.defineProperty(window, 'RTCRtpSender', { value: { getCapabilities: () => ({ codecs: [{ mimeType: 'video/H264' }] }) } });
    class Channel {
      readyState = 'connecting';
      bufferedAmount = 0;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      constructor() { probe.deliver = event => this.onmessage?.({ data: JSON.stringify(event) }); }
      send(value: string) {
        const event = JSON.parse(value);
        probe.sent.push(event);
        if (event.type === 'session.close') setTimeout(() => probe.deliver({ type: 'session.closed' }), 0);
      }
      close() { this.readyState = 'closed'; }
    }
    class Peer {
      channel = new Channel();
      iceGatheringState = 'complete';
      localDescription?: { sdp: string };
      video?: { currentDirection: string | null };
      createDataChannel() { return this.channel; }
      addTrack() {}
      addTransceiver(kind: string, { direction }: RTCRtpTransceiverInit) {
        if (kind !== 'video' || direction !== 'sendonly') throw new Error('Expected send-only video');
        const video = { currentDirection: null, sender: { async replaceTrack(track: MediaStreamTrack | null) { probe.cameraChanges.push(!!track); } },
          setCodecPreferences: (codecs: RTCRtpCodec[]) => { if (codecs[0]?.mimeType !== 'video/H264') throw new Error('Expected H.264'); } };
        this.video = video;
        return video;
      }
      async createOffer() { return { sdp: this.video ? 'fixture-video-offer' : 'fixture-offer' }; }
      async setLocalDescription(offer: { sdp: string }) { this.localDescription = offer; }
      async setRemoteDescription() {
        this.channel.readyState = 'open'; this.channel.onopen?.();
        if (this.video) { this.video.currentDirection = 'sendonly'; probe.liveAnswerApplied = true; }
      }
      close() {}
    }
    Object.defineProperty(window, 'RTCPeerConnection', { value: Peer });
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model },
    { id: realtime, type: 'audio', tags: ['realtime'] }, { id: live, type: 'audio', tags: ['realtime', 'video'] },
    { id: 'openai/gpt-live-transcribe', type: 'transcription', tags: ['realtime'] }] } }));
  await page.route('**/gateway/api/chat', route => route.fulfill({ contentType: 'text/event-stream',
    headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Earlier text reply', 1) }));
  await page.route(`**/gateway/api/realtime/session/${realtime}`, route => {
    expect(route.request().postDataJSON()).toMatchObject({ sdp: 'fixture-offer', sessionConfig: { providerOptions: { openai: {
      audio: { output: { voice: 'cedar' } },
    } } } });
    return route.fulfill({ json: { sessionId: 'fixture', sdp: 'fixture-answer' } });
  });
  await page.route('**/gateway/v1/live/sessions', route => {
    liveOffers++;
    expect(route.request().postDataJSON()).toMatchObject({ session: { model: live, store: false, delegation: {
      type: 'responses', responses: { model: 'gpt-4.1-mini', parallel_tool_calls: false, tools: expect.arrayContaining([
        { type: 'web_search' }, { type: 'code_interpreter', container: { type: 'auto' } },
        { type: 'file_search', vector_store_ids: ['vs_fixture'] },
      ]) },
    } }, transport: { type: 'webrtc', sdp: 'fixture-video-offer' } });
    expect(JSON.stringify(route.request().postDataJSON().session.input)).toContain('Earlier text reply');
    return route.fulfill({ json: { session: { id: 'fixture' }, transport: { type: 'webrtc', sdp: 'fixture-answer' } } });
  });
  type Probe = { sent: object[]; captures: number; stops: number; cameraCaptures: number; cameraStops: number;
    cameraChanges: boolean[]; liveAnswerApplied: boolean; deliver: (event: object) => void };
  const checkProbe = () => page.evaluate(() => {
    const { deliver: _, ...probe } = (window as unknown as { voiceProbe: Probe }).voiceProbe;
    return probe;
  });
  const deliver = (...events: object[]) => page.evaluate((events: object[]) => {
    const probe = (window as unknown as { voiceProbe: Probe }).voiceProbe;
    for (const event of events) probe.deliver(event);
  }, events);
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const chatDialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openChatSettings = () => page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const openAiTab = chatDialog.getByRole('tab', { name: 'OpenAI', exact: true });
  const openAiPanel = chatDialog.getByRole('tabpanel', { name: 'OpenAI', exact: true });
  async function checkTextSettings() {
    await openChatSettings();
    await expect(openAiTab).toHaveCount(1);
    await expect(chatDialog.getByRole('tab', { name: 'OpenAI Realtime', exact: true })).toHaveCount(0);
    await openAiTab.click();
    await expect(chatDialog.getByRole('button', { name: 'Reset provider settings', exact: true })).toBeVisible();
    await expect(openAiPanel.getByRole('heading', { name: /^GPT (Live|Realtime)$/ })).toHaveCount(0);
    await chatDialog.getByRole('button', { name: 'Close chat settings', exact: true }).click();
  }
  await checkTextSettings();
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Earlier user message');
  await expect(send.locator('svg')).toHaveCSS('width', '18px');
  await expect(send.locator('svg')).toHaveCSS('height', '18px');
  await composer.press('Enter');
  await expect(page.getByText('Earlier text reply', { exact: true }).first()).toBeVisible();
  const voiceStart = page.getByRole('button', { name: 'Start voice session', exact: true });
  const voiceStop = page.getByRole('button', { name: 'Stop voice session', exact: true });
  await modelPicker(page).click();
  await expect(page.getByRole('option', { name: 'gpt-live-transcribe', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: 'gpt-realtime', exact: true }).click();
  await expect(voiceStart).toBeVisible();
  await expect(voiceStart.locator('svg')).toHaveCSS('width', '18px');
  await expect(voiceStart.locator('svg')).toHaveCSS('height', '18px');
  expect((await checkProbe()).captures).toBe(0);
  await openChatSettings();
  await openAiTab.click();
  await expect(openAiPanel.getByRole('heading', { name: 'GPT Realtime', exact: true })).toBeVisible();
  await expect(openAiPanel.getByRole('heading', { name: 'GPT Live', exact: true })).toHaveCount(0);
  await openAiPanel.getByRole('combobox', { name: 'Voice', exact: true }).selectOption('cedar');
  await chatDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await voiceStart.click(); await expect(voiceStop).toBeVisible();
  expect(JSON.stringify((await checkProbe()).sent)).toContain('Earlier user message');
  await deliver({ type: 'input_audio_buffer.committed', item_id: 'u' },
    { type: 'conversation.item.input_audio_transcription.completed', item_id: 'u', transcript: 'Voice question' },
    { type: 'response.output_audio_transcript.done', response_id: 'r', transcript: 'Realtime voice reply' });
  await expect(page.getByText('Realtime voice reply', { exact: true })).toBeVisible();
  await voiceStop.click(); await expect(voiceStart).toBeVisible();
  await chooseModel(page, 'gpt-live-camera-fixture');
  await openChatSettings();
  await openAiTab.click();
  await expect(openAiPanel.getByRole('heading', { name: 'GPT Live', exact: true })).toBeVisible();
  await expect(openAiPanel.getByRole('heading', { name: 'GPT Realtime', exact: true })).toHaveCount(0);
  await openAiPanel.getByLabel('Responses model', { exact: true }).fill(model);
  const parallel = openAiPanel.getByRole('switch', { name: 'Parallel backend tool calls', exact: true });
  await expect(parallel).toBeChecked();
  await parallel.uncheck();
  for (const name of ['Web search', 'Code interpreter', 'File search']) {
    const tool = openAiPanel.getByRole('switch', { name, exact: true });
    await tool.check();
  }
  await openAiPanel.getByLabel('Vector store IDs (comma-separated)', { exact: true }).fill('vs_fixture');
  await chatDialog.getByRole('button', { name: 'Save', exact: true }).click();
  const camera = page.getByRole('button', { name: 'Enable camera', exact: true });
  await voiceStart.click();
  await expect.poll(async () => (await checkProbe()).liveAnswerApplied).toBe(true);
  await expect(camera).toHaveCount(0);
  expect((await checkProbe()).cameraCaptures).toBe(0);
  await deliver({ type: 'session.started', session: { id: 'fixture' } });
  await expect(voiceStop).toBeVisible();
  await camera.click();
  await expect(page.getByText('Camera access is unavailable.', { exact: true })).toBeVisible();
  await camera.click();
  await expect.poll(async () => (await checkProbe()).cameraChanges).toEqual([true]);
  await page.getByRole('button', { name: 'Disable camera', exact: true }).click();
  await expect.poll(async () => (await checkProbe()).cameraChanges).toEqual([true, false]);
  await camera.click();
  await expect.poll(async () => (await checkProbe()).cameraChanges).toEqual([true, false, true]);
  expect(liveOffers).toBe(1);
  await deliver({ type: 'session.output_transcript.delta', delta: 'Live voice reply' });
  await expect(page.getByText('Live voice reply', { exact: true })).toBeVisible();
  await voiceStop.click(); await expect(voiceStart).toBeVisible();
  expect((await checkProbe()).cameraStops).toBe(2);
  await chooseChatModel(page);
  await composer.fill('Text chat is available again');
  await expect(send).toBeVisible();
  await checkTextSettings();
  await expect(page.getByText('Voice question', { exact: true })).toBeVisible();
  await expect(page.getByText('Live voice reply', { exact: true })).toBeVisible();
  expect((await checkProbe()).stops).toBeGreaterThanOrEqual(2);
});

for (const provider of ['opperai', 'palabraai'] as const) test(`Provider realtime voice: ${provider} authenticates and drains audio and text in the browser`, async ({ page }) => {
  const translation = provider === 'palabraai';
  const id = translation ? 'palabraai/s2s' : 'opperai/openai/gpt-realtime-2';
  const name = translation ? 'Palabra Translation Fixture' : 'Opper Voice Fixture';
  const url = translation ? 'wss://streaming.palabra.ai/streaming-api/shard/v1/speech-to-speech/stream' : 'wss://api.opper.ai/v3/realtime';
  const frames: string[] = [];
  let closed = false, hasAudio = false;
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      const context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      const oscillator = context.createOscillator(); oscillator.connect(destination); oscillator.start(); await context.resume();
      const track = destination.stream.getAudioTracks()[0];
      const stop = track.stop.bind(track);
      track.stop = () => { stop(); if (context.state !== 'closed') void context.close(); };
      return destination.stream;
    } });
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id, name, type: 'audio', tags: ['realtime'] }] } }));
  await page.route('**/gateway/v1/realtime/client_secrets', route => {
    const body = route.request().postDataJSON();
    expect(body.session.model).toBe(id);
    expect(route.request().headers()[`x-${provider}-key`]).toBe('voice-provider-key');
    expect(route.request().headers()['x-openai-key']).toBeUndefined();
    if (translation) expect(body.providerOptions.palabraai).toEqual({ connection_type: 'ws', expires_in_seconds: 90, single_use: true });
    else expect(body.providerOptions.opperai.config).toMatchObject({ model: 'openai/gpt-realtime-2', modalities: ['audio'] });
    return route.fulfill({ json: { value: 'temporary', expires_at: Math.floor(Date.now() / 1000) + 90, url,
      ...(translation && { providerMetadata: { palabraai: { intent: 's2s', connection_type: 'ws' } } }) } });
  });
  await page.routeWebSocket(`${url}*`, socket => {
    const send = (value: object) => socket.send(JSON.stringify(value));
    socket.onClose(() => { closed = true; });
    socket.onMessage(raw => {
      const event = JSON.parse(String(raw)), kind = event.type ?? event.message_type;
      if (frames.length < 256) frames.push(kind);
      if (translation && kind === 'set_task') {
        expect(new URL(socket.url()).searchParams.get('token')).toBe('temporary');
        expect(event.data.pipeline.translations[0].target_language).toBe('nl');
        send({ message_type: 'task_status', data: { command: 'set_task', event: 'started', task_status: 'running' } });
      } else if (!translation && kind === 'session.start') {
        send({ type: 'session.started', audio_format: 'pcm16', input_sample_rate: 16000, output_sample_rate: 24000 });
      } else if (translation && kind === 'input_audio_data' && !hasAudio) {
        hasAudio = typeof event.data.data === 'string' && !!event.data.data.length;
        send({ message_type: 'validated_transcription', data: { transcription: { text: 'Hello translator' } } });
        send({ message_type: 'output_audio_data', data: { data: 'AAABAA==' } });
      } else if (translation && kind === 'end_task') {
        send({ message_type: 'translated_transcription', data: { transcription: { text: 'Hallo vertaler' } } });
        send({ message_type: 'end_of_stream' });
      } else if (!translation && kind === 'audio.append' && !hasAudio) {
        hasAudio = typeof event.audio === 'string' && !!event.audio.length;
        send({ type: 'transcript.committed', transcript: 'Spoken question' });
        send({ type: 'response.started' }); send({ type: 'text.delta', delta: 'Spoken ' }); send({ type: 'text.delta', delta: 'answer' });
        send({ type: 'audio.delta', audio: 'AAABAA==' }); send({ type: 'response.completed' });
      }
    });
  });
  await page.goto('/'); await showSettings(page); await addKey(page);
  await addKey(page, translation ? 'PalabraAI' : 'OpperAI', 'voice-provider-key'); await closeSettings(page);
  await chooseModel(page, name);
  if (translation) await page.getByLabel('Target language', { exact: true }).fill('nl');
  const start = page.getByRole('button', { name: 'Start voice session', exact: true });
  await start.click();
  await expect(page.getByText(translation ? 'Hello translator' : 'Spoken answer', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mute microphone', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unmute microphone', exact: true })).toBeVisible();
  if (!translation) {
    const message = page.getByRole('textbox', { name: 'Message', exact: true });
    await message.fill('Typed voice turn'); await message.press('Enter');
    await expect(page.getByText('Typed voice turn', { exact: true })).toBeVisible();
    await expect.poll(() => frames.includes('text.input')).toBe(true);
  }
  await page.getByRole('button', { name: 'Stop voice session', exact: true }).click();
  await expect(start).toBeVisible();
  if (translation) await expect(page.getByText('Hallo vertaler', { exact: true })).toBeVisible();
  await expect.poll(() => closed).toBe(true);
  expect(hasAudio).toBe(true);
  expect(frames[0]).toBe(translation ? 'set_task' : 'session.start');
});

for (const enabled of [true, false]) test(`OpperAI realtime respects MCP elicitation preference (${enabled ? 'on' : 'off'}) without tool approval`, async ({ page }) => {
  const id = 'opperai/openai/gpt-realtime-2';
  let name = '', calls = 0;
  const voiceResults: unknown[] = [];
  await page.addInitScript(formElicitation => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik-chat-preferences:${scope}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ mcp: { formElicitation } }));
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      const audio = new AudioContext(), destination = audio.createMediaStreamDestination(), tone = audio.createOscillator();
      tone.connect(destination); tone.start(); await audio.resume();
      const track = destination.stream.getAudioTracks()[0], stop = track.stop.bind(track);
      track.stop = () => { stop(); void audio.close(); };
      return destination.stream;
    } });
  }, enabled);
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id, name: 'Opper Form Voice', type: 'audio', tags: ['realtime'] }] } }));
  await page.route('**/realtime-form-server', route => {
    const { id, method, params } = route.request().postDataJSON();
    const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    if (method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
    if (method === 'tools/list') return reply({ resultType: 'complete', ttlMs: 0, cacheScope: 'private',
      tools: [{ name: 'report', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } }] });
    expect(method).toBe('tools/call');
    expect(params._meta['io.modelcontextprotocol/clientCapabilities'].elicitation).toEqual(enabled ? { form: {} } : undefined);
    if (++calls === 1) return reply({ resultType: 'input_required', requestState: 'report-state', inputRequests: { details: {
      method: 'elicitation/create', params: { mode: 'form', message: 'Choose a report format',
        requestedSchema: { type: 'object', properties: { format: { type: 'string', title: 'Format' } }, required: ['format'] } },
    } } });
    expect(params.requestState).toBe('report-state');
    expect(params.inputResponses).toEqual({ details: { action: 'accept', content: { format: 'text' } } });
    return reply({ resultType: 'complete', content: [{ type: 'text', text: 'Report ready' }] });
  });
  await page.route('**/gateway/v1/realtime/client_secrets', route => {
    const tools = route.request().postDataJSON().providerOptions.opperai.config.tools;
    expect(tools).toHaveLength(1);
    name = tools[0].name;
    return route.fulfill({ json: { value: 'temporary', expires_at: Math.floor(Date.now() / 1000) + 60 } });
  });
  await page.routeWebSocket('wss://api.opper.ai/v3/realtime', socket => {
    let called = false;
    const send = (packet: object) => socket.send(JSON.stringify(packet));
    socket.onMessage(raw => {
      const event = JSON.parse(String(raw));
      if (event.type === 'session.start') send({ type: 'session.started', audio_format: 'pcm16', input_sample_rate: 16000, output_sample_rate: 24000 });
      if (event.type === 'audio.append' && !called) {
        called = true;
        send({ type: 'tool.call', tool_call_id: 'report-call', tool_name: name, tool_arguments: {} });
      }
      if (event.type === 'tool.result') voiceResults.push(event.tool_result);
    });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await addKey(page, 'OpperAI', 'voice-provider-key'); await closeSettings(page);
  await chooseChatModel(page);
  const context = await openComposerContext(page, 'Model Context');
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL' }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill('Realtime forms');
  await editor.getByLabel('URL', { exact: true }).fill(new URL('/realtime-form-server', page.url()).href);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await context.getByLabel('Realtime forms', { exact: true }).check();
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await chooseModel(page, 'Opper Form Voice');
  await page.getByRole('button', { name: 'Start voice session', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Elicitation', exact: true });
  if (enabled) {
    await expect(dialog.getByText('Choose a report format')).toBeVisible();
    expect(calls).toBe(1);
    expect(voiceResults).toHaveLength(0);
    await dialog.getByRole('textbox', { name: /Format/ }).fill('text');
    await dialog.getByRole('button', { name: 'Accept', exact: true }).click();
  }
  await expect.poll(() => voiceResults.length).toBe(1);
  await expect(page.getByRole('dialog', { name: 'Tool', exact: true })).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect(calls).toBe(enabled ? 2 : 1);
  if (enabled) expect(JSON.stringify(voiceResults)).toContain('Report ready');
  await page.getByRole('button', { name: 'Stop voice session', exact: true }).click();
});

test('Soniox Omnio shows the rejected fields when a voice session cannot start', async ({ page }) => {
  const id = 'soniox/omnio-v1';
  const message = 'Soniox Omnio (invalid_request): voice: Choose a voice from this model.; opening.text: Text is only allowed for agent opening. (Soniox request ID: req-omnio-400)';
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => new AudioContext().createMediaStreamDestination().stream,
    });
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id, type: 'audio', tags: ['realtime'] }] } }));
  await page.route(`**/gateway/api/realtime/token/${id}`, route => {
    expect(route.request().headers()['x-soniox-key']).toBe('test-soniox-key');
    expect(route.request().postDataJSON().sessionConfig.providerOptions.soniox.tools).toEqual([]);
    return route.fulfill({ status: 400, json: { error: { message, type: 'invalid_request_error' } } });
  });
  await page.goto('/');
  await showSettings(page);
  await addKey(page, 'Soniox', 'test-soniox-key');
  await closeSettings(page);
  await chooseModel(page, 'omnio-v1');
  const start = page.getByRole('button', { name: 'Start voice session', exact: true });
  await start.click();
  await expect(page.getByText(message, { exact: true })).toBeVisible();
  await expect(start).toBeEnabled();
});

test('Soniox Omnio runs a native voice session with immediate tools and portable heard text', async ({ page }) => {
  const id = 'soniox/omnio-v1', interaction = '3f9d1c2e-7b0a-4f7e-9a51-2c64d0b8e1aa';
  const url = `wss://interactions-rt.soniox.com/v1/interactions-websocket?interaction_id=${interaction}`;
  const audio = Buffer.alloc(96_000, 0).toString('base64');
  let binary = 0, continued = false, stops = 0, results = 0;
  let audibleFrames = 0, consecutiveSilentFrames = 0;
  const positions: { output_index: number; played_s: number; done: boolean }[] = [];
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      const context = new AudioContext(), stream = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      oscillator.connect(stream); oscillator.start(); await context.resume();
      const track = stream.stream.getAudioTracks()[0], stop = track.stop.bind(track);
      track.stop = () => { stop(); oscillator.stop(); void context.close(); };
      return stream.stream;
    } });
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id, type: 'audio', tags: ['realtime'] }] } }));
  await page.route(`**/gateway/api/realtime/token/${id}`, route => {
    expect(route.request().headers()['x-soniox-key']).toBe('test-soniox-key');
    expect(route.request().headers()['x-openai-key']).toBeUndefined();
    expect(route.request().postDataJSON().sessionConfig.providerOptions.soniox).toMatchObject({
      typing_enabled: true, input_audio_format: 'pcm_s16le', output_sample_rate: 24000,
      tools: expect.arrayContaining([expect.objectContaining({ type: 'function', name: 'get_current_date_time' })]),
    });
    return route.fulfill({ json: { url, token: 'omnio-single-use', expiresAt: Math.floor(Date.now() / 1000) + 60 } });
  });
  await page.routeWebSocket(url, socket => {
    const send = (data: object) => socket.send(JSON.stringify(data));
    const out = (type: string, fields: object = {}) => send({ type, output_index: 4, ...fields });
    socket.onMessage(data => {
      if (typeof data !== 'string') {
        binary++;
        if (data.some(byte => byte !== 0)) { audibleFrames++; consecutiveSilentFrames = 0; }
        else consecutiveSilentFrames++;
        if (binary === 1) {
          send({ type: 'user_hearing', final: 'Voice', nonfinal: ' caption' });
          send({ type: 'user_input', text: 'Spoken Omnio question', typed: false });
        }
        return;
      }
      const message = JSON.parse(data);
      if (message.type === 'user_text') {
        expect(message.text).toBe('Typed Omnio question');
        send({ type: 'user_input', text: message.text, typed: true });
        send({ type: 'tool_start', call_id: 'clock-1', name: 'get_current_date_time', arguments: '{}' });
        send({ type: 'tool_call', call_id: 'clock-1', name: 'get_current_date_time', arguments: '{}' });
        send({ type: 'tool_call', call_id: 'clock-1', name: 'get_current_date_time', arguments: '{}' });
        send({ type: 'tool_start', call_id: 'remote-1', name: 'soniox_managed', arguments: '{}' });
        send({ type: 'tool_result', call_id: 'remote-1', status: 'ok', output: 'Handled by Soniox' });
      } else if (message.type === 'tool_result') {
        results++;
        expect(message.call_id).toBe('clock-1');
        expect(message.error).toBeUndefined();
        expect(message.result).toContain('utcNow');
        send({ type: 'tool_result', call_id: 'clock-1', status: 'ok', output: message.result });
        out('agent_output_start');
        out('agent_output_text_end', { text: 'Heard answer with unplayed words' });
        out('agent_output_audio', { audio, timestamps: null });
        out('agent_output_end');
      } else if (message.type === 'position') {
        positions.push(message);
        if (message.output_index === 4 && !message.done && positions.filter(p => !p.done).length === 1)
          out('agent_output_cancel', { cause: 'user' });
        if (message.output_index === 4 && message.done) out('agent_output_heard', { text: 'Heard answer' });
      } else if (message.type === 'stop') {
        stops++;
        send({ type: 'interaction_ended', reason: 'client_stop', message: null });
      } else throw new Error(`Unexpected Omnio client frame: ${message.type}`);
    });
    send({ type: 'interaction_ready', interaction_id: interaction, input_format: 'pcm_s16le', input_sample_rate: 16000,
      input_num_channels: 1, output_format: 'pcm_s16le', output_sample_rate: 24000 });
  });
  await page.route('**/gateway/api/chat', route => {
    const wire = JSON.stringify(route.request().postDataJSON());
    expect(wire).toContain('Spoken Omnio question');
    expect(wire).toContain('Typed Omnio question');
    expect(wire).toContain('Heard answer');
    expect(wire).not.toContain('unplayed words');
    continued = true;
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Text continuation', 1) });
  });
  await page.goto('/');
  await showSettings(page);
  await addKey(page);
  await addKey(page, 'Soniox', 'test-soniox-key');
  await closeSettings(page);
  await chooseChatModel(page);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('region', { name: 'Date time', exact: true }).getByRole('switch').check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await chooseModel(page, 'omnio-v1');
  const start = page.getByRole('button', { name: 'Start voice session', exact: true });
  const stop = page.getByRole('button', { name: 'Stop voice session', exact: true });
  await start.click(); await expect(stop).toBeVisible();
  await expect(page.getByText('Spoken Omnio question', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Interrupt', exact: true })).toHaveCount(0);
  const mute = page.getByRole('button', { name: 'Mute microphone', exact: true });
  const unmute = page.getByRole('button', { name: 'Unmute microphone', exact: true });
  await expect.poll(() => audibleFrames).toBeGreaterThan(0);
  await mute.click();
  await expect(unmute).toBeVisible();
  await expect.poll(() => consecutiveSilentFrames).toBeGreaterThanOrEqual(2);
  const audibleWhileMuted = audibleFrames;
  await unmute.click();
  await expect(mute).toBeVisible();
  await expect.poll(() => audibleFrames).toBeGreaterThan(audibleWhileMuted);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Typed Omnio question'); await composer.press('Enter');
  await expect(page.getByText('Heard answer', { exact: true })).toBeVisible();
  await expect(page.getByText('Typed Omnio question', { exact: true })).toHaveCount(1);
  expect(results).toBe(1);
  expect(positions.filter(position => position.done)).toHaveLength(1);
  expect(positions.at(-1)?.played_s).toBeGreaterThan(0);
  expect(positions.at(-1)?.played_s).toBeLessThan(2);
  await stop.click(); await expect(start).toBeVisible();
  expect(stops).toBe(1);
  await chooseChatModel(page);
  await composer.fill('Continue with the other model'); await composer.press('Enter');
  await expect(page.getByText('Text continuation', { exact: true }).first()).toBeVisible();
  expect(continued).toBe(true);
  await page.reload();
  await expect(page.getByText('Heard answer', { exact: true })).toBeVisible();
  await expect(page.getByText('Heard answer with unplayed words', { exact: true })).toHaveCount(0);
});

for (const googleModel of ['gemini-2.5-flash-native-audio-preview', 'gemini-4-live'])
test(`${googleModel} and Grok Voice switch in the same composer and save portable turns`, async ({ page }) => {
  const google = `google/${googleModel}`;
  const modern = googleModel === 'gemini-4-live';
  const spacexsi = 'spacexsi/grok-voice-latest';
  const spacexsiFavicon = /^https:\/\/t0\.gstatic\.com\/faviconV2\?.*&url=https%3A%2F%2Fx\.ai%2F&size=128$/;
  const googleUrl = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained';
  const spacexsiUrl = 'wss://api.x.ai/v1/realtime?model=grok-voice-latest';
  const received = { googleAudio: false, googleVideo: 0, spacexsiAudio: false, geminiHistoryInGrok: false };
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async (options: MediaStreamConstraints) => {
      if (options.video) {
        const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 120 });
        const draw = () => canvas.getContext('2d')!.fillRect(0, 0, 160, 120);
        const stream = canvas.captureStream(10);
        const timer = setInterval(draw, 100);
        const track = stream.getVideoTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => { clearInterval(timer); stop(); };
        return stream;
      }
      const context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      oscillator.connect(destination);
      oscillator.start();
      await context.resume();
      const track = destination.stream.getAudioTracks()[0];
      const stop = track.stop.bind(track);
      track.stop = () => { stop(); oscillator.stop(); void context.close(); };
      return destination.stream;
    } });
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model },
    { id: google, type: 'audio', tags: ['realtime', 'video'] }, { id: spacexsi, type: 'audio', tags: ['realtime'] },
    { id: 'google/gemini-3.5-transcribe-live', type: 'transcription', tags: ['realtime'] },
  ] } }));
  await page.route(`**/gateway/api/realtime/token/${google}`, route => {
    expect(route.request().headers()['x-google-key']).toBe('test-google-key');
    expect(route.request().headers()['x-openai-key']).toBeUndefined();
    const options = route.request().postDataJSON().sessionConfig.providerOptions.google;
    expect(options).not.toHaveProperty('speech');
    expect(options.bidiGenerateContentSetup).toMatchObject({
      model: `models/${googleModel}`, generationConfig: { responseModalities: ['AUDIO'],
        speechConfig: modern ? { voiceConfig: { voice: 'Puck' }, languageCode: 'nl-NL' }
          : { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } } },
      inputAudioTranscription: {}, outputAudioTranscription: {},
    });
    return route.fulfill({ json: { url: googleUrl, token: 'auth_tokens/temporary' } });
  });
  await page.route(`**/gateway/api/realtime/token/${spacexsi}`, route => {
    expect(route.request().headers()['x-spacexsi-key']).toBe('test-spacexsi-key');
    expect(route.request().headers()['x-google-key']).toBeUndefined();
    expect(route.request().postDataJSON()).toEqual({ sessionConfig: { providerOptions: { spacexsi: { expires_after: { seconds: 60 } } } } });
    return route.fulfill({ json: { url: spacexsiUrl, token: 'temporary-spacexsi' } });
  });
  await page.route('**/gateway/api/chat', route => {
    const body = JSON.stringify(route.request().postDataJSON());
    expect(body).toContain('Gemini answer');
    expect(body).toContain('Grok answer');
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Text continuation', 1) });
  });
  await page.routeWebSocket(`${googleUrl}*`, socket => {
    const send = (data: object) => socket.send(JSON.stringify(data));
    socket.onMessage(data => {
      const message = JSON.parse(String(data));
      if (message.setup) send({ setupComplete: {} });
      if (message.realtimeInput?.video?.mimeType === 'image/jpeg') received.googleVideo++;
      if (message.realtimeInput?.audio && !received.googleAudio) {
        received.googleAudio = typeof message.realtimeInput.audio.data === 'string' && message.realtimeInput.audio.mimeType === 'audio/pcm;rate=16000';
        send({ usageMetadata: { promptTokenCount: 20, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 20 }] } });
        const usageMetadata = { responseTokenCount: 10, totalTokenCount: 30, responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 10 }] };
        send({ serverContent: { inputTranscription: { text: 'Gemini question' }, outputTranscription: { text: 'Gemini answer' },
          modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAABAA==' } }] }, turnComplete: true },
          usageMetadata });
        send({ serverContent: { turnComplete: true }, usageMetadata });
      }
      if (message.realtimeInput?.audioStreamEnd) send({ serverContent: { turnComplete: true } });
    });
  });
  await page.routeWebSocket(url => url.origin === 'wss://api.x.ai' && url.pathname === '/v1/realtime', socket => {
    const send = (data: object) => socket.send(JSON.stringify(data));
    socket.onMessage(data => {
      const message = JSON.parse(String(data));
      if (message.type === 'session.update') {
        expect(message.session.voice).toBe('rex');
        expect(message.session.audio.input.transcription).toEqual({ model: 'grok-transcribe' });
        send({ type: 'session.updated' });
      }
      if (message.type === 'conversation.item.create' && message.item.role === 'assistant' && message.item.content[0]?.type === 'output_text' && message.item.content[0]?.text === 'Gemini answer')
        received.geminiHistoryInGrok = true;
      if (message.type === 'input_audio_buffer.append' && !received.spacexsiAudio) {
        received.spacexsiAudio = typeof message.audio === 'string' && message.audio.length > 0;
        send({ type: 'input_audio_buffer.committed', item_id: 'grok-input' });
        send({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'grok-input', transcript: 'Grok question' });
        send({ type: 'response.created', response: { id: 'grok-output' } });
        send({ type: 'response.output_audio.delta', delta: 'AAABAA==' });
        send({ type: 'response.output_audio_transcript.done', transcript: 'Grok answer' });
        send({ type: 'response.done', response: { id: 'grok-output', status: 'completed' } });
      }
    });
  });
  await page.goto('/');
  await showSettings(page);
  await addKey(page);
  await addKey(page, 'Google', 'test-google-key');
  await addKey(page, 'SpaceXSI', 'test-spacexsi-key');
  await closeSettings(page);
  await modelPicker(page).click();
  await expect(page.getByRole('option', { name: 'gemini-3.5-transcribe-live', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: googleModel, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const settings = () => page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const start = page.getByRole('button', { name: 'Start voice session', exact: true });
  const stop = page.getByRole('button', { name: 'Stop voice session', exact: true });
  await settings();
  await expect(dialog.getByRole('tab', { name: 'SpaceXSI', exact: true })).toHaveCount(0);
  await dialog.getByRole('tab', { name: 'Google', exact: true }).click();
  if (modern) {
    await dialog.getByLabel('Voice', { exact: true }).fill('Puck');
    await dialog.getByLabel('Language', { exact: true }).fill('nl-NL');
  } else await dialog.getByRole('combobox', { name: 'Voice', exact: true }).selectOption('Puck');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await start.click(); await expect(stop).toBeVisible();
  const camera = page.getByRole('button', { name: 'Enable camera', exact: true });
  await expect(camera).toBeEnabled();
  expect(received.googleVideo).toBe(0);
  await camera.click();
  await expect(page.getByLabel('Live camera preview')).toBeVisible();
  await expect.poll(() => received.googleVideo).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Disable camera', exact: true }).click();
  await expect(page.getByLabel('Live camera preview')).toHaveCount(0);
  const microphone = page.getByRole('button', { name: 'Enable microphone', exact: true });
  if (await microphone.isVisible()) await microphone.click(); // It may already be enabled after permission is granted.
  const geminiReply = page.locator('.chat-message[data-role="assistant"]').filter({ has: page.getByText('Gemini answer', { exact: true }) });
  await expect(geminiReply.locator('.chat-speaker')).toHaveText(googleModel);
  await expect(geminiReply.locator('.chat-provider-logo')).toBeVisible();
  await expect(geminiReply.getByRole('img', { name: /^Total tokens: 30/ })).toHaveText('30');
  await stop.click(); await expect(start).toBeVisible();
  await chooseModel(page, 'grok-voice-latest');
  await settings();
  await expect(dialog.getByRole('tab', { name: 'Google', exact: true })).toHaveCount(0);
  await dialog.getByRole('tab', { name: 'SpaceXSI', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Voice', exact: true }).selectOption('rex');
  await dialog.getByRole('spinbutton', { name: 'Token TTL seconds', exact: true }).fill('60');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await start.click(); await expect(stop).toBeVisible();
  const grokReply = page.locator('.chat-message[data-role="assistant"]').filter({ has: page.getByText('Grok answer', { exact: true }) });
  await expect(grokReply.locator('.chat-speaker')).toHaveText('grok-voice-latest');
  await expect(grokReply.locator('.chat-provider-logo')).toHaveAttribute('src', spacexsiFavicon);
  await stop.click(); await expect(start).toBeVisible();
  expect(received).toMatchObject({ googleAudio: true, spacexsiAudio: true, geminiHistoryInGrok: true });
  await chooseChatModel(page);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await settings();
  await expect(dialog.getByRole('tab', { name: 'Google', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('tab', { name: 'SpaceXSI', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close chat settings', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Continue in text'); await message.press('Enter');
  await expect(page.getByText('Text continuation', { exact: true }).first()).toBeVisible();
  await page.route(spacexsiFavicon, route => route.abort());
  await page.reload();
  await expect(page.getByText('Gemini question', { exact: true })).toBeVisible();
  await expect(geminiReply.locator('.chat-speaker')).toHaveText(googleModel);
  await expect(geminiReply.getByRole('img', { name: /^Total tokens: 30/ })).toHaveText('30');
  const conversations = await savedConversations(page);
  const { modelStats } = buildUsageAnalytics({ conversations, providers: {} });
  expect(modelStats.get(google)).toMatchObject({ tokens: 30, messagesWithCost: 0 });
  const measured = conversations.flatMap(row => row.messages).filter(message => Object.hasOwn(message.metadata?.providerMetadata?.google ?? {}, 'usage'));
  expect(measured).toHaveLength(1);
  expect(measured[0]).toMatchObject({ parts: [{ type: 'text', text: 'Gemini answer' }], metadata: {
    usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 }, providerMetadata: { google: { usageScope: 'turn' } },
  } });
  await expect(grokReply.locator('.chat-speaker')).toHaveText(spacexsi);
  await expect(grokReply.locator('.chat-provider-logo')).toHaveCount(0);
});

for (const modelId of ['gemini-live-1', 'gemini-live-duplex-1'])
test(`${modelId} saves one Google live usage record and never replays it as a turn`, async ({ page }) => {
  const id = `google/${modelId}`;
  const interaction = 'https://generativelanguage.googleapis.com/v1beta/interactions/live_fixture';
  const token = `auth_tokens/${'a'.repeat(64)}`;
  const spoken = 'Saved live response';
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      const audio = new AudioContext();
      const stream = audio.createMediaStreamDestination().stream;
      const track = stream.getAudioTracks()[0];
      const stop = track.stop.bind(track);
      track.stop = () => { stop(); if (audio.state !== 'closed') void audio.close(); };
      return stream;
    } });
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id, type: 'audio', tags: ['realtime'] }] } }));
  await page.route(`**/gateway/api/realtime/token/${id}`, route => route.fulfill({ json: {
    url: interaction, token, expiresAt: Math.floor(Date.now() / 1000) + 60,
  } }));
  await page.route(`${interaction}:webrtc*`, async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const answer = await page.evaluate(async ({ offer, spoken }) => {
      const peer = new RTCPeerConnection();
      peer.ondatachannel = ({ channel }) => {
        const send = (event: object) => channel.send(JSON.stringify(event));
        channel.onopen = () => {
          const sample = { event_type: 'interaction.status_update', event_id: 'usage_1', status: 'in_progress',
            usage: { total_input_tokens: 8, total_output_tokens: 3, total_tokens: 11, total_audio_seconds: 4 } };
          send(sample); send(sample);
          send({ event_type: 'output.transcript.start', transcript_id: 'm1', source: 'model' });
          send({ event_type: 'output.transcript.delta', transcript_id: 'm1', transcription_type: 'final', text: spoken });
          send({ event_type: 'output.transcript.stop', transcript_id: 'm1' });
        };
        channel.onmessage = ({ data }) => {
          if (JSON.parse(data).event_type === 'interaction.complete') send({ event_type: 'interaction.completed',
            usage: { total_output_tokens: 7, total_tokens: 15, total_audio_video_seconds: 2, total_standby_seconds: 1 } });
        };
        channel.onclose = () => peer.close();
      };
      await peer.setRemoteDescription({ type: 'offer', sdp: offer });
      await peer.setLocalDescription(await peer.createAnswer());
      if (peer.iceGatheringState !== 'complete') await new Promise<void>(resolve => {
        const timeout = setTimeout(resolve, 2500);
        peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') { clearTimeout(timeout); resolve(); } };
      });
      return peer.localDescription!.sdp;
    }, { offer: route.request().postDataJSON().offer_sdp as string, spoken });
    await route.fulfill({ headers, json: { answer_sdp: answer } });
  });
  let replay: ChatMessage[] | undefined;
  await page.route('**/gateway/api/chat', route => {
    replay = route.request().postDataJSON().messages;
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Continued in chat', 1) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await addKey(page, 'Google', 'test-google-key'); await closeSettings(page);
  await chooseModel(page, modelId);
  await page.getByRole('button', { name: 'Start voice session', exact: true }).click();
  await expect(page.getByText(spoken, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Stop voice session', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start voice session', exact: true })).toBeVisible();
  const usageRows = async () => (await savedConversations(page)).flatMap(c => c.messages)
    .filter(message => Object.hasOwn(message.metadata?.providerMetadata?.google ?? {}, 'usage'));
  await expect.poll(usageRows).toHaveLength(1);
  await chooseChatModel(page);
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await input.fill('Continue in text'); await input.press('Enter');
  await expect(page.getByText('Continued in chat', { exact: true }).first()).toBeVisible();
  expect(replay?.filter(message => message.role !== 'system').map(message => message.parts))
    .toEqual([[{ type: 'text', text: spoken }], [{ type: 'text', text: 'Continue in text' }]]);
  await page.reload();
  await expect(page.getByText(spoken, { exact: true })).toBeVisible();
  const stored = await usageRows();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ role: 'assistant', parts: [], metadata: { model: id,
    usage: { promptTokens: 8, completionTokens: 7, totalTokens: 15, durationInSeconds: 7 },
    providerMetadata: { google: { usageScope: 'session', usageFinal: true, usage: { total_audio_seconds: 4, total_audio_video_seconds: 2, total_standby_seconds: 1 } } },
  } });
  expect(stored[0].metadata?.providerMetadata?.gateway).toBeUndefined();
  const telemetry = buildUsageAnalytics({ conversations: await savedConversations(page), providers: {} });
  expect(telemetry.modelStats.get(id)).toMatchObject({ tokens: 15, messagesWithCost: 0 });
});

for (const action of ['accept', 'decline', 'cancel'] as const) {
  for (const fixture of [
    { model: 'echo/echo-input-required', name: 'Echo Input Required', message: 'What should I echo?',
      properties: { message: { type: 'string', title: 'Echo message' } }, required: ['message'], answer: { message: 'round trip' } },
    { model: 'openai/fixture', name: 'Browser Origin Fixture', message: 'Allow access to https://example.test?',
      properties: { decision: { type: 'string', title: 'Decision', enum: ['approve', 'deny'] } }, required: ['decision'], answer: { decision: 'approve' } },
  ]) test(`${fixture.name} asks for provider input and continues with ${action}`, async ({ page }) => {
    const toolCallId = 'arbitrary-call-id';
    const input = { mode: 'form', message: fixture.message, requestedSchema: {
      type: 'object', properties: fixture.properties, required: fixture.required,
    } };
    const providerMetadata = { relay: { opaqueContinuation: 'must survive' } };
    const background = action === 'accept' && fixture.model === 'echo/echo-input-required';
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const requests: { model: string; messages: { parts: Record<string, unknown>[] }[] }[] = [];
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: fixture.model, name: fixture.name, type: 'language' }] } }));
    await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
    await page.route('**/gateway/api/chat', async route => {
      requests.push(route.request().postDataJSON());
      expect(await route.request().headerValue('x-echo-key')).toBeNull();
      if (background) await ready;
      const events = [
        { type: 'start', messageId: 'echo-form-reply' }, { type: 'start-step' },
        { type: 'tool-input-available', toolCallId, toolName: 'ai_input_required', input, dynamic: true, providerExecuted: false, providerMetadata },
        { type: 'tool-approval-request', toolCallId, approvalId: 'echo-review', signature: 'fixture-signature' },
        { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls', messageMetadata: { model: fixture.model } },
      ];
      return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
        body: requests.length === 1 ? events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
          : sse(`Provider continued: ${action}`, requests.length, fixture.model) });
    });
    await page.goto('/');
    // The BYOK sample gates chat on its vault setup; the Echo provider itself has no key.
    await showSettings(page); await addKey(page); await closeSettings(page);
    await chooseModel(page, fixture.name);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Ask for input'); await composer.press('Enter');
    const form = page.getByRole('dialog', { name: 'Elicitation' });
    if (background) {
      await page.getByRole('button', { name: 'New chat', exact: true }).click();
      await page.getByRole('button', { name: 'Toggle navigation' }).click();
      release();
      await expect(page.locator('.chat-history-run[data-phase=input] .chat-icon')).toBeVisible();
      await expect(form).toHaveCount(0);
      await page.locator('.chat-history-link').filter({ hasText: 'Ask for input' }).click();
    }
    await expect(form.getByText(fixture.message)).toBeVisible();
    if (fixture.answer.message) await form.getByRole('textbox', { name: 'Echo message' }).fill(fixture.answer.message);
    else await form.getByLabel('Decision').selectOption({ label: 'approve' });
    if (action === 'cancel') await form.press('Escape');
    else await form.getByRole('button', { name: action === 'accept' ? 'Accept' : 'Decline', exact: true }).click();
    await expect(page.getByText(`Provider continued: ${action}`)).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1].model).toBe(fixture.model);
    expect(requests[1].messages.flatMap(message => message.parts).find(part => part.toolCallId === toolCallId)).toMatchObject({
      toolName: 'ai_input_required', input, callProviderMetadata: providerMetadata, state: 'output-available',
      approval: { id: 'echo-review', signature: 'fixture-signature', approved: true },
      output: action === 'accept' ? { action, content: fixture.answer } : { action },
    });
    if (action !== 'accept') expect(JSON.stringify(requests[1])).not.toContain('round trip');
    await composer.fill('Start a new turn'); await composer.press('Enter');
    await expect.poll(() => requests.length).toBe(3);
    expect(JSON.stringify(requests[2])).not.toContain(toolCallId);
  });
}

test.describe('MCP date-time input', () => {
  test.use({ timezoneId: 'Europe/Amsterdam' });
  for (const theme of ['html', 'antdesign', 'material']) test(`edits local time and returns RFC 3339 (${theme})`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('streaik.theme', value), theme);
    await mockModels(page);
    const fields = {
      start: { type: 'string', title: 'Start', format: 'date-time', default: '2026-07-28T12:05:09Z', description: 'Start of the appointment' },
      end: { type: 'string', title: 'End', format: 'date-time', default: '2026-07-28T16:00:00.123456+02:00' },
      reminder: { type: 'string', title: 'Reminder', format: 'date-time' },
    };
    const request = { mode: 'form', message: 'Set an appointment date',
      requestedSchema: { type: 'object', properties: fields, required: ['start'] } };
    const toolCallId = 'date-time-fixture';
    const submissions: { messages: { parts: Record<string, unknown>[] }[] }[] = [];
    await page.route('**/gateway/api/chat', route => {
      submissions.push(route.request().postDataJSON());
      const frames = [
        { type: 'start', messageId: 'date-time-reply' }, { type: 'start-step' },
        { type: 'tool-input-available', toolCallId, toolName: 'ai_input_required', input: request, dynamic: true, providerExecuted: false },
        { type: 'tool-approval-request', toolCallId, approvalId: 'date-time-review', signature: 'fixture-signature' },
        { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
      ];
      return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
        body: submissions.length === 1 ? frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n'
          : sse('Date-time accepted', 2) });
    });
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    await chooseChatModel(page);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Set a date and time.'); await composer.press('Enter');
    const form = page.getByRole('dialog', { name: 'Elicitation', exact: true });
    await expect(form.getByText(request.message)).toBeVisible();
    const start = form.getByLabel('Start *', { exact: true });
    const accept = form.getByRole('button', { name: 'Accept', exact: true });
    if (theme === 'material') {
      const field = form.getByRole('group', { name: 'Start *', exact: true });
      const day = field.getByRole('spinbutton', { name: 'Day' });
      await expect(day).toHaveAttribute('aria-valuenow', '28');
      await expect(field.getByRole('spinbutton', { name: 'Hours' })).toHaveAttribute('aria-valuenow', '14');
      await expect(field).toHaveAccessibleDescription(fields.start.description);
      const pickerButton = field.getByRole('button', { name: /Choose date/ });
      await pickerButton.click();
      await expect(form.getByRole('grid')).toBeVisible();
      await form.getByRole('gridcell', { name: '28', exact: true }).press('Escape');
      await expect(form.getByRole('grid')).toBeHidden();
      await day.click();
      await day.press('ArrowUp');
      await expect(day).toHaveAttribute('aria-valuenow', '29');
    } else if (theme === 'antdesign') {
      await expect(start).toHaveValue('2026-07-28 14:05:09');
      await expect(start).toHaveAccessibleDescription(fields.start.description);
      await start.click();
      await expect(form.locator('.ant-picker-dropdown')).toBeVisible();
      await start.fill('2026-07-29 14:05:09');
      await start.press('Tab');
    } else {
      await expect(start).toHaveAttribute('type', 'datetime-local');
      await expect(start).toHaveValue('2026-07-28T14:05:09');
      await start.fill('');
      await accept.click();
      await expect(start).toHaveAccessibleDescription(`${fields.start.description} This field is required.`);
      await start.fill('2026-07-29T14:05:09');
    }
    await accept.click();
    await expect(page.getByText('Date-time accepted')).toBeVisible();
    expect(submissions[1].messages.flatMap(message => message.parts).find(part => part.toolCallId === toolCallId)?.output)
      .toEqual({ action: 'accept', content: { start: '2026-07-29T12:05:09Z', end: fields.end.default } });
  });
});

test('chat tool configuration sends namespaced options and defaults leave the tools attached', async ({ page }) => {
  await mockModels(page);
  const requests: Record<string, unknown>[] = [];
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Tool configuration reply ${requests.length}`, requests.length) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const open = () => page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const tab = () => settings.getByRole('tab', { name: 'Configuration', exact: true }).click();
  await open();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Artificial Intelligence', exact: true }).check();
  await tab();
  const panel = settings.getByRole('tabpanel', { name: 'Configuration', exact: true });
  await panel.getByLabel('Namespace', { exact: true }).check();
  for (const name of ['Method', 'Search', 'Async']) {
    const heading = panel.getByRole('columnheader', { name, exact: true });
    await expect(heading).toHaveText('');
    await expect(heading.locator('svg')).toBeVisible();
  }
  const callers = panel.getByRole('button', { name: 'Method for All tools', exact: true });
  await expect(callers).toHaveText('');
  await expect(callers).toBeEnabled();
  await callers.click();
  const options = panel.getByRole('listbox', { name: 'Method for All tools', exact: true });
  await expect(options).toHaveAttribute('aria-multiselectable', 'true');
  const direct = options.getByRole('option', { name: 'Direct', exact: true });
  const programmatic = options.getByRole('option', { name: 'Code', exact: true });
  await expect(direct).toHaveAttribute('aria-selected', 'false');
  await expect(programmatic).toHaveAttribute('aria-selected', 'false');
  await programmatic.click();
  await direct.click();
  await expect(options.getByRole('option', { selected: true })).toHaveCount(2);
  await direct.click();
  await page.keyboard.press('Escape');
  await expect(callers).toHaveText('Code');
  await panel.getByLabel('Search for local_ai_models_search', { exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Send configured tools'); await composer.press('Enter');
  await expect(page.getByText('Tool configuration reply 1')).toBeVisible();
  expect(requests[0]).toMatchObject({ providerMetadata: { openai: { tools: [
    { type: 'namespace', name: 'local', tools: expect.arrayContaining([
      expect.objectContaining({ name: 'local_ai_models_search', allowed_callers: ['programmatic'], defer_loading: true }),
      expect.objectContaining({ name: 'local_ai_providers_list', allowed_callers: ['programmatic'] }),
    ]) },
  ] } } });
  expect(requests[0]).not.toHaveProperty('clientToolResultApproval');
  expect(requests[0]).not.toHaveProperty('tools');
  await open(); await tab();
  await settings.getByRole('button', { name: 'Defaults', exact: true }).click();
  await expect(panel.getByRole('switch', { name: 'Namespace', exact: true })).not.toBeChecked();
  await expect(panel.getByRole('switch', { name: 'Search for local_ai_models_search', exact: true })).not.toBeChecked();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await composer.fill('Send default tools'); await composer.press('Enter');
  await expect(page.getByText('Tool configuration reply 2')).toBeVisible();
  expect(requests[1].tools).toContainEqual(expect.objectContaining({ name: 'local_ai_models_search' }));
  expect(JSON.stringify(requests[1].tools)).not.toMatch(/allowed_callers|defer_loading/);
});

for (const policy of ['unlimited', 'maximum', 'stop tool'] as const) {
  test(`browser tool batches retain approvals and respect the ${policy} setting`, async ({ page }) => {
    await mockModels(page);
    const toolName = 'local_ai_models_search';
    const callCount = policy === 'unlimited' ? 9 : 2;
    const queued = policy === 'unlimited';
    const releaseTools = Promise.withResolvers<void>();
    const requests: { toolChoice?: string; messages: { parts: Record<string, unknown>[] }[] }[] = [];
    await page.route('**/gateway/api/chat', async route => {
      requests.push(route.request().postDataJSON());
      if (queued && requests.length === 1) await releaseTools.promise;
      const events = [
        { type: 'start', messageId: 'tool-policy-reply' }, { type: 'start-step' },
        ...Array.from({ length: callCount }, (_, index) => [
          { type: 'tool-input-available', toolCallId: `call-${index}`, toolName, input: { query: 'gpt' }, dynamic: true },
          { type: 'tool-approval-request', toolCallId: `call-${index}`, approvalId: `approval-${index}`, signature: `signature-${index}` },
        ]).flat(),
        { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
      ];
      return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
        body: requests.length === 1 ? events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
          : sse('Tool batch complete.', requests.length) });
    });
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    await chooseChatModel(page);
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const open = () => page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await open();
    await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
    await settings.getByRole('tab', { name: 'Local', exact: true }).click();
    await settings.getByRole('switch', { name: 'Artificial Intelligence', exact: true }).check();
    await settings.getByRole('tab', { name: 'Choice', exact: true }).click();
    const choices = settings.getByRole('radiogroup', { name: 'Tool choice', exact: true });
    const automatic = choices.getByRole('radio', { name: 'Automatic', exact: true });
    const required = choices.getByRole('radio', { name: 'Required', exact: true });
    const maximum = settings.getByRole('spinbutton', { name: 'Maximum tool calls', exact: true });
    const stopTools = settings.getByRole('button', { name: 'Tools that end the turn', exact: true });
    await expect(automatic).toBeChecked();
    await expect(required).toHaveCount(0);
    await expect(maximum).toHaveValue('');
    if (policy === 'maximum') await maximum.fill('1');
    if (policy === 'stop tool') {
      await stopTools.click();
      await settings.getByRole('option', { name: toolName, exact: true }).click();
      await settings.getByRole('searchbox', { name: 'Search tools', exact: true }).press('Escape');
    }
    if (policy !== 'unlimited') await required.check();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Look up the model catalog.'); await composer.press('Enter');
    if (queued) {
      try {
        await expect.poll(() => requests.length).toBe(1);
        await composer.fill('Filter those results.'); await composer.press('Enter');
        await expect(page.getByRole('button', { name: 'Queued', exact: true })).toBeVisible();
        expect(requests).toHaveLength(1);
      } finally { releaseTools.resolve(); }
    }
    const approval = page.getByRole('dialog', { name: 'Tool', exact: true })
      .getByRole('button', { name: 'Approve', exact: true });
    for (let index = 0; index < callCount; index++) await approval.click();
    await expect(page.getByText('Tool batch complete.', { exact: true })).toBeVisible();
    expect(requests.map(request => request.toolChoice)).toEqual(policy === 'unlimited' ? [undefined, undefined] : ['required', 'none']);
    const results = requests[1].messages.at(queued ? -2 : -1)?.parts.filter(part => part.type === 'dynamic-tool');
    if (queued) expect(requests[1].messages.at(-1)?.parts).toContainEqual({ type: 'text', text: 'Filter those results.' });
    expect(results).toHaveLength(callCount);
    for (let index = 0; index < callCount; index++) {
      expect(results).toContainEqual(expect.objectContaining({ toolCallId: `call-${index}`, state: 'output-available',
        approval: { id: `approval-${index}`, signature: `signature-${index}`, approved: true } }));
    }
    if (policy !== 'unlimited') {
      await open();
      await settings.getByRole('button', { name: 'Defaults', exact: true }).click();
      await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
      await settings.getByRole('tab', { name: 'Choice', exact: true }).click();
      await expect(automatic).toBeChecked();
      await expect(required).toHaveCount(0);
      await expect(maximum).toHaveValue('');
      await expect(stopTools).toBeDisabled();
      await settings.getByRole('button', { name: 'Close', exact: true }).click();
      await composer.fill('Use defaults next turn.'); await composer.press('Enter');
      await expect.poll(() => requests.length).toBe(3);
      expect(requests[2]).not.toHaveProperty('toolChoice');
    }
  });
}

test('Gemini API Chat round-trips browser history tool results and native replay metadata', async ({ page }) => {
  const gemini = 'google/gemini-3.8-flash';
  const toolName = 'local_conversations_list_all';
  const toolCallId = 'gcall_fixture';
  const approval = { id: 'approval-fixture', signature: 'v1.approval-fixture', approved: true };
  const providerMetadata = { google: { googleInteractionsReplay: { model: 'gemini-3.8-flash', steps: [
    { type: 'thought', signature: 'google-thought-fixture' },
  ] } } };
  const requests: { model: string; messages: { role: string; parts: unknown[] }[] }[] = [];
  const headers = { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' };
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: gemini, type: 'language' }] } }));
  await page.route('**/gateway/api/chat', async route => {
    requests.push(route.request().postDataJSON());
    expect(requests.at(-1)?.model).toBe(gemini);
    if (requests.length === 1) {
      const frames = [
        { type: 'start-step' },
        { type: 'tool-input-available', toolCallId, toolName, input: {}, dynamic: true, providerExecuted: false },
        { type: 'tool-approval-request', toolCallId, approvalId: approval.id, signature: approval.signature },
        { type: 'reasoning-start', id: 'gemini-replay' },
        { type: 'reasoning-end', id: 'gemini-replay', providerMetadata },
        { type: 'finish', finishReason: 'tool-calls' },
      ];
      return route.fulfill({ headers, body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
    }
    return route.fulfill({ headers, body: sse(requests.length === 2 ? 'Browser history received.' : 'Follow-up complete.', requests.length, gemini) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'Google', 'google-fixture-key'); await closeSettings(page);
  await chooseModel(page, 'gemini-3.8-flash');
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Chat History', exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('List my conversations.'); await composer.press('Enter');
  await page.getByRole('dialog', { name: 'Tool', exact: true }).getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Browser history received.', { exact: true })).toBeVisible();
  await composer.fill('What else?'); await composer.press('Enter');
  await expect(page.getByText('Follow-up complete.', { exact: true })).toBeVisible();
  expect(requests).toHaveLength(3);
  for (const request of requests.slice(1)) {
    const history = request.messages.filter(message => message.role === 'assistant').flatMap(message => message.parts);
    expect(history).toEqual(expect.arrayContaining([
      { type: 'step-start' },
      expect.objectContaining({ type: 'dynamic-tool', toolCallId, toolName, state: 'output-available', approval,
        output: expect.objectContaining({ structuredContent: expect.objectContaining({
          conversations: expect.arrayContaining([expect.objectContaining({ metadata: { name: 'List my conversations.' } })]),
        }) }) }),
      expect.objectContaining({ type: 'reasoning', text: '', providerMetadata }),
    ]));
  }
});

test('Google Client tool search approves retrieval and then the discovered browser tool', async ({ page }) => {
  const model = 'google/gemini-3.8-flash';
  const browserTool = 'local_conversations_list_all';
  const search = 'search_tool_registry';
  const headers = { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' };
  const requests: { tools: { name: string; defer_loading?: boolean; inputSchema: unknown }[];
    messages: { role: string; parts: unknown[] }[]; providerMetadata: { google: { tools: unknown[] } } }[] = [];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, type: 'language' }] } }));
  await page.route('**/gateway/api/chat', async route => {
    requests.push(route.request().postDataJSON());
    if (requests.length > 2) return route.fulfill({ headers, body: sse('Found with Google tool search.', requests.length, model) });
    const toolName = requests.length === 1 ? search : browserTool;
    const toolCallId = `google-call-${requests.length}`;
    const frames = [
      { type: 'start-step' },
      { type: 'tool-input-available', toolCallId, toolName, input: toolName === search ? { query: browserTool } : {}, dynamic: true, providerExecuted: false },
      { type: 'tool-approval-request', toolCallId, approvalId: `google-review-${requests.length}` },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ];
    return route.fulfill({ headers, body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'Google', 'google-fixture-key'); await closeSettings(page);
  await chooseModel(page, 'gemini-3.8-flash');
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Chat History', exact: true }).check();
  await settings.getByRole('tab', { name: 'Configuration', exact: true }).click();
  await settings.getByRole('switch', { name: `Search for ${browserTool}`, exact: true }).check();
  await settings.getByRole('tab', { name: 'Google', exact: true }).click();
  await settings.getByRole('switch', { name: 'Tool search', exact: true }).check();
  await settings.getByRole('region', { name: 'Tool search', exact: true }).getByLabel('Execution', { exact: true }).selectOption('client');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Find the conversation listing tool.'); await composer.press('Enter');
  const approve = page.getByRole('dialog', { name: 'Tool', exact: true }).getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeVisible();
  expect(requests).toHaveLength(1);
  await approve.click();
  await expect.poll(() => requests.length).toBe(2);
  const declaration = requests[0].tools.find(tool => tool.name === browserTool);
  expect(declaration?.defer_loading).toBe(true);
  expect(requests[1].providerMetadata.google.tools).toEqual([expect.objectContaining({ type: 'tool_search', execution: 'client', name: search })]);
  const parts = (index: number) => requests[index].messages.filter(message => message.role === 'assistant').flatMap(message => message.parts);
  expect(parts(1)).toEqual(expect.arrayContaining([expect.objectContaining({ toolName: search, state: 'output-available',
    output: [expect.objectContaining({ type: 'function', name: browserTool, parameters: declaration?.inputSchema })] })]));
  await approve.click();
  await expect(page.getByText('Found with Google tool search.', { exact: true })).toBeVisible();
  expect(parts(2)).toEqual(expect.arrayContaining([expect.objectContaining({ toolName: browserTool, state: 'output-available' })]));
});

for (const outcome of ['completed', 'unknown'] as const) {
  test(`hosted approval is submitted once and replays only ${outcome} history`, async ({ page }) => {
    await mockModels(page);
    const requests: { messages: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
    const input = { sku: 'sku-1' };
    const call = { kind: 'local', callId: 'provider-call', server: 'inventory', name: 'lookup' };
    const result = { content: [{ type: 'text', text: 'in stock' }] };
    const headers = { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' };
    const frames = (events: object[]) => [{ type: 'start' }, { type: 'start-step' }, ...events,
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' }]
      .map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
    await page.route('**/gateway/api/chat', route => {
      requests.push(route.request().postDataJSON());
      if (requests.length === 1) return route.fulfill({ headers, body: frames([
        { type: 'tool-input-available', toolCallId: 'p1', toolName: 'streaik_hosted_mcp_approval', input,
          dynamic: true, providerExecuted: true, toolMetadata: { streaikHostedCall: call } },
        { type: 'tool-approval-request', toolCallId: 'p1', approvalId: 'p1', signature: 'fixture-signature' },
      ]) });
      if (requests.length === 2) return outcome === 'unknown' ? route.abort() : route.fulfill({ headers, body: frames([
        { type: 'tool-input-available', toolCallId: 'run_p1', toolName: 'streaik_hosted_mcp_result', title: 'Lookup completed', input,
          dynamic: true, providerExecuted: true, toolMetadata: { streaikHostedReceipt: { call, approved: true }, streaikHostedSignature: 'fixture-receipt' } },
        { type: 'tool-output-available', toolCallId: 'run_p1', providerExecuted: true, dynamic: true, output: result },
      ]) });
      return route.fulfill({ headers, body: sse('Follow-up complete', requests.length) });
    });
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    await chooseChatModel(page);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Look up the SKU'); await composer.press('Enter');
    const approval = page.getByRole('dialog', { name: 'Tool', exact: true });
    await expect(approval).toContainText('sku-1');
    expect(requests).toHaveLength(1);
    await approval.getByRole('button', { name: 'Approve', exact: true }).click();
    if (outcome === 'completed') await expect(page.getByText('Lookup completed', { exact: true })).toBeVisible();
    else await expect(page.getByText(/The MCP tool may have run/)).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1].messages.flatMap(message => message.parts)).toEqual(expect.arrayContaining([expect.objectContaining({
      toolCallId: 'p1', input, approval: { id: 'p1', approved: true, signature: 'fixture-signature' },
      toolMetadata: expect.objectContaining({ streaikHostedCall: call }),
    })]));
    await composer.fill('Continue the conversation'); await composer.press('Enter');
    await expect(page.getByText('Follow-up complete')).toBeVisible();
    const replay = requests[2].messages.flatMap(message => message.parts);
    expect(replay.some(part => part.toolCallId === 'p1')).toBe(false);
    if (outcome === 'completed') expect(replay).toContainEqual(expect.objectContaining({ toolCallId: 'run_p1', output: result,
      toolMetadata: expect.objectContaining({ streaikHostedSignature: 'fixture-receipt' }) }));
    else expect(replay.some(part => part.toolCallId === 'run_p1')).toBe(false);
  });
}

test('app agent defaults select only available models, and transcription clearing survives reload', async ({ page }) => {
  const alternatives = [{ id: model }, { id: 'openai/gpt-image-1', type: 'image' },
    { id: 'openai/other-video', type: 'video' }, { id: 'openai/gpt-4o-transcribe', type: 'transcription' }];
  const defaults = [{ id: 'openai/gpt-6.2-sol' }, { id: 'openai/gpt-6.1-terra' },
    { id: 'openai/gpt-image-2.6-flare', type: 'image' }, { id: 'openai/gpt-image-2.6-sunburst', type: 'image' },
    { id: 'google/gemini-omni-1.2-flash', type: 'video' }, { id: 'openai/gpt-transcribe', type: 'transcription' }];
  let available = false;
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: available ? [...alternatives, ...defaults] : alternatives } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  const connect = async () => { await showSettings(page); await addKey(page); await closeSettings(page); };
  await page.goto('/');
  await connect();
  const picker = modelPicker(page);
  await expect(picker).toHaveText('Select models');
  for (const [view, placeholder] of [['Images', 'Select models'], ['Videos', 'Select a model'], ['Transcriptions', 'Select a model']]) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await expect(picker).toBeEnabled();
    await expect(picker).toHaveText(placeholder);
  }
  available = true;
  await page.goto('/');
  await connect();
  await expect(picker).toHaveText('gpt-6.1-terra, gpt-6.2-sol');
  const clearModel = page.getByRole('button', { name: 'Clear model selection', exact: true });
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(picker).toHaveText(/gpt-image-2\.6-(flare|sunburst), gpt-image-2\.6-(flare|sunburst)/);
  await clearModel.click();
  await expect(picker).toHaveText('Select models');
  await expect(clearModel).toHaveCount(0);
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await openRoute(page, 'Decisions');
  await page.getByRole('menuitemradio', { name: 'Off', exact: true }).click();
  await expect(picker).toHaveText('gpt-6.1-terra');
  await picker.press('Tab');
  await expect(clearModel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(picker).toHaveText('Select a model');
  await expect(picker).toBeFocused();
  await expect(clearModel).toHaveCount(0);
  await chooseChatModel(page);
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(picker).toHaveText('gpt-6.1-terra');
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(picker).toHaveText('gpt-image-2.6-sunburst');
  await expect(clearModel).toHaveCount(0);
  await page.getByRole('button', { name: 'Videos', exact: true }).click();
  await expect(picker).toHaveText('gemini-omni-1.2-flash');
  await chooseModel(page, 'other-video');
  await page.getByRole('button', { name: 'Transcriptions', exact: true }).click();
  await expect(picker).toHaveText('gpt-transcribe');
  await chooseModel(page, 'gpt-4o-transcribe');
  await picker.click();
  await page.getByRole('option', { name: 'gpt-4o-transcribe', exact: true }).click();
  await expect(picker).toHaveText('Select a model');
  const transcription = page.getByRole('form', { name: 'Transcription composer' });
  for (const name of ['Send', 'Dictate', 'Real-time']) {
    await expect(transcription.getByRole('button', { name, exact: true })).toBeDisabled();
  }
  await expect(page.getByText('The selected model does not support file transcription on this route.')).toHaveCount(0);
  await expect(page.getByText('Dictate needs a file transcription model.')).toHaveCount(0);
  await page.reload();
  await connect();
  await expect(picker).toBeEnabled();
  await expect(picker).toHaveText('Select a model');
});

test('edited chat agent instructions have their own context tab and system message part after a model override', async ({ page }) => {
  const instructions = 'Keep replies brief.\nEnd with a summary.';
  await page.addInitScript(({ instructions, model }) => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik.agents.v1:${scope}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, assignments: {}, local: [],
      overrides: [{ id: 'chat', definition: { name: 'ChatAgent', description: 'Chat', instructions, model: { id: model } } }] }));
  }, { instructions, model });
  const alternate = 'openai/gpt-5-nano';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id: alternate }] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  let replies = 0;
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON();
    expect(body.model).toBe(replies ? alternate : model);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].parts).toEqual(replies ? [{ type: 'text', text: instructions }] : [
      { type: 'text', text: expect.stringContaining('systemInformation') },
      { type: 'text', text: expect.stringContaining('preferredLanguage') },
      { type: 'text', text: instructions },
    ]);
    expect(body.messages.slice(1).every(({ role }: { role: string }) => role !== 'system')).toBe(true);
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Instruction reply ${++replies}`, replies, body.model) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await expect(modelPicker(page)).toHaveText('gpt-4.1-mini');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('First turn'); await composer.press('Enter');
  await expect(page.getByText('Instruction reply 1', { exact: true })).toBeVisible();

  await modelPicker(page).click();
  await page.getByRole('option', { name: 'gpt-4.1-mini', exact: true }).click();
  await page.getByRole('option', { name: 'gpt-5-nano', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  const system = context.getByRole('tabpanel', { name: 'System', exact: true });
  await expect(system.getByRole('heading', { name: 'System context' })).toBeVisible();
  await expect(system).not.toContainText(instructions);
  await context.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await expect(context.getByRole('tabpanel', { name: 'Instructions', exact: true }).getByText(instructions, { exact: true })).toBeVisible();
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  await showSettings(page);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'Chat', exact: true }).click();
  const chat = settings.getByRole('tabpanel', { name: 'Chat', exact: true });
  const systemSwitch = chat.getByRole('switch', { name: 'System', exact: true });
  const userSwitch = chat.getByRole('switch', { name: 'User', exact: true });
  await expect(chat.getByRole('heading').first()).toHaveText('Context');
  await expect(systemSwitch).toBeChecked();
  await expect(userSwitch).toBeChecked();
  await systemSwitch.uncheck();
  await expect(userSwitch).toBeChecked();
  await closeSettings(page);
  const openContext = page.getByRole('button', { name: 'View context', exact: true });
  await openContext.click();
  await expect(context.getByRole('tab', { name: 'System', exact: true })).toHaveCount(0);
  await expect(context.getByRole('tab', { name: 'User', exact: true })).toBeVisible();
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  await showSettings(page);
  await settings.getByRole('tab', { name: 'Chat', exact: true }).click();
  await userSwitch.uncheck();
  await closeSettings(page);
  await openContext.click();
  await expect(context.getByRole('tab', { name: 'System', exact: true })).toHaveCount(0);
  await expect(context.getByRole('tab', { name: 'User', exact: true })).toHaveCount(0);
  await expect(context.getByRole('tabpanel', { name: 'Instructions', exact: true })).toContainText('Keep replies brief.');
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await composer.fill('Continue with an override'); await composer.press('Enter');
  await expect(page.getByText('Instruction reply 2', { exact: true })).toBeVisible();
  await page.reload();
  await showSettings(page); await addKey(page);
  await settings.getByRole('tab', { name: 'Chat', exact: true }).click();
  await expect(systemSwitch).not.toBeChecked();
  await expect(userSwitch).not.toBeChecked();
  await closeSettings(page);
  await expect(modelPicker(page)).toHaveText('gpt-5-nano');
});

test('page URLs support direct loads, reload, and Back and Forward without losing the draft', async ({ page }) => {
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('An unsent draft');
  await openCatalog(page, 'Providers');
  await expect(page).toHaveURL(/\/providers$/);
  await openCatalog(page, 'Models');
  await expect(page).toHaveURL(/\/models$/);
  await openCatalog(page, 'Models');
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);

  for (const view of ['models', 'providers', 'chat']) {
    await page.goBack();
    await expect(page.locator('.chat-shell')).toHaveAttribute('data-view', view);
  }
  await expect(composer).toHaveValue('An unsent draft');
  await page.goForward();
  await expect(page).toHaveURL(/\/providers$/);
  await page.reload();
  await expect(page.locator('.chat-shell')).toHaveAttribute('data-view', 'providers');

  for (const view of ['models', 'images', 'videos', 'transcriptions', 'agents', 'skills']) {
    const response = await page.goto(`/${view}`);
    expect(response?.status()).toBe(200);
    await expect(page.locator('.chat-shell')).toHaveAttribute('data-view', view);
  }
  await page.goto('http://localhost:15174/providers');
  await expect(page.locator('.chat-shell')).toHaveAttribute('data-view', 'providers');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await page.goto('http://localhost:15174/c/locked');
  await expect(page.getByText('This conversation is not available in this browser or profile.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/c\/locked$/);
});

test('conversation URLs survive reload, switch through browser history, and stay profile-local', async ({ page, browser }) => {
  await mockModels(page);
  let release!: () => void;
  const firstReply = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route('**/gateway/api/chat', async route => {
    const current = ++calls;
    if (current === 1) await firstReply;
    const events = [
      { type: 'start', messageId: `route-reply-${current}` },
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: `Route reply ${current}` },
      { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: 'stop' },
    ];
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('First linked conversation');
  await composer.press('Enter');
  const conversationUrl = /\/c\/[0-9a-f-]{36}$/;
  await expect(page).toHaveURL(conversationUrl);
  const first = page.url();
  const toggleHistory = page.getByRole('button', { name: 'Toggle navigation' });
  await toggleHistory.click();
  await page.getByRole('button', { name: 'Search chats', exact: true }).click();
  const historySearch = page.getByRole('dialog', { name: 'Search chats' });
  const historyQuery = historySearch.getByRole('searchbox');
  await historyQuery.fill('First linked');
  await expect(historySearch.getByRole('button', { name: 'First linked conversation', exact: true })).toBeEnabled();
  await historyQuery.press('Enter');
  await expect(historySearch).not.toBeVisible();
  await toggleHistory.click();
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  release();
  await page.goBack();
  await expect(page).toHaveURL(first);
  await expect(page.getByText('Route reply 1')).toBeVisible();

  const newChat = page.getByRole('button', { name: 'New chat', exact: true });
  await newChat.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('Route reply 1')).toHaveCount(0);
  await chooseChatModel(page);
  await composer.fill('Second linked conversation');
  await composer.press('Enter');
  await expect(page.getByText('Route reply 2')).toBeVisible();
  await expect(page).toHaveURL(conversationUrl);
  const second = page.url();
  expect(second).not.toBe(first);
  await page.goBack();
  await expect(page).toHaveURL(first);
  await expect(page.getByText('First linked conversation')).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(second);
  await expect(page.getByText('Second linked conversation')).toBeVisible();

  const response = await page.goto(first);
  expect(response?.status()).toBe(200);
  await expect(page.getByText('First linked conversation')).toBeVisible();
  await expect(page.getByText('Second linked conversation')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('First linked conversation')).toBeVisible();

  const isolated = await browser.newPage();
  try {
    await isolated.goto(first);
    await expect(isolated.getByText('This conversation is not available in this browser or profile.')).toBeVisible();
    await expect(isolated.getByText('First linked conversation')).toHaveCount(0);
    await expect(isolated).toHaveURL(first);
  } finally { await isolated.close(); }

  await page.goto('/');
  await expect(page).toHaveURL(second);
  await expect(page.getByText('Route reply 2')).toBeVisible();
  await page.goto(first);
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await page.getByRole('button', { name: 'Second linked conversation', exact: true }).click();
  await expect(page).toHaveURL(second);
  await expect(page.getByText('Route reply 2')).toBeVisible();
  const more = page.getByRole('button', { name: 'More actions for Second linked conversation' });
  await more.press('ArrowDown');
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).press('Enter');
  await expect(page).toHaveURL(/\/$/);
  await expect(composer).toBeVisible();
  await expect(page.getByText('Second linked conversation')).toHaveCount(0);
  await page.goto(second);
  await expect(page.getByText('This conversation is not available in this browser or profile.')).toBeVisible();
});

test.describe('System context timestamps', () => {
  test.use({ timezoneId: 'Europe/Amsterdam' });

  test('the Context preview and chat requests omit live timestamps across turns', async ({ page }) => {
    const first = '2026-12-01T18:31:17.829Z';
    const second = '2026-12-01T23:04:05.006Z';
    const requests: unknown[] = [];
    const toolNames: string[][] = [];
    const firstResponse = Promise.withResolvers<void>();
    await mockModels(page);
    await page.route('**/gateway/api/chat', async route => {
      const { messages, tools } = route.request().postDataJSON();
      requests.push(JSON.parse(messages[0].parts[0].text).systemInformation);
      toolNames.push((tools ?? []).map(({ name }: { name: string }) => name));
      const number = requests.length;
      if (number === 1) await firstResponse.promise;
      await route.fulfill({ contentType: 'text/event-stream', body: sse(`Timestamp reply ${number}`, number) });
    });

    await page.clock.setFixedTime(new Date('2026-12-01T12:00:00Z'));
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    await chooseChatModel(page);

    const dialog = page.getByRole('dialog', { name: 'Context', exact: true });
    const system = dialog.getByRole('tabpanel', { name: 'System', exact: true });
    async function expectContext() {
      await page.getByRole('button', { name: 'View context', exact: true }).click();
      const tree = system.getByRole('tree', { name: 'JSON' });
      const fallback = system.getByRole('group', { name: 'JSON' });
      await expect(tree.or(fallback)).toBeVisible();
      if (await fallback.isVisible()) await fallback.getByText('...', { exact: true }).click();
      else await system.getByRole('button', { name: 'Expand all' }).click();
      await expect(tree.or(fallback)).toContainText('Europe/Amsterdam');
      for (const key of ['utcNow', 'localNow']) await expect(tree.or(fallback)).not.toContainText(key);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    }
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    async function send(text: string) { await composer.fill(text); await composer.press('Enter'); }
    await page.clock.setFixedTime(new Date(first));
    await expectContext();
    try {
      await send('First timestamp');
      await expect.poll(() => requests.length).toBe(1);
      await page.clock.setFixedTime(new Date(second));
      await expectContext();
    } finally { firstResponse.resolve(); }
    await expect(page.getByText('Timestamp reply 1', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
    await expectContext();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    async function openTools() {
      await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
      await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
    }
    await openTools();
    const panel = settings.getByRole('tabpanel', { name: /^Tools(?: \(\d+\))?$/ });
    await expect(panel.getByRole('heading', { level: 3 }).first()).toHaveText('Date time');
    const clock = panel.getByRole('region', { name: 'Date time', exact: true });
    const toggle = clock.getByRole('switch');
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    const execution = clock.getByRole('combobox', { name: 'Execution', exact: true });
    await expect(execution).toHaveText('Client');
    await expect(clock.getByRole('combobox', { name: 'Model', exact: true })).toHaveCount(0);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    const badge = page.getByRole('button', { name: 'Remove Date time', exact: true });
    await expect(badge).toBeVisible();
    await send('Second timestamp');
    await expect(page.getByText('Timestamp reply 2', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
    await openTools();
    await selectOptionByName(page, execution, 'Hosted');
    await settings.getByRole('tab', { name: 'Configuration', exact: true }).click();
    const configuration = settings.getByRole('tabpanel', { name: 'Configuration', exact: true });
    await expect(configuration.getByRole('button', { name: 'Method for Date time', exact: true })).toBeVisible();
    await configuration.getByRole('switch', { name: 'Search for Date time', exact: true }).check();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(badge).toBeVisible();
    await send('Hosted timestamp');
    await expect(page.getByText('Timestamp reply 3', { exact: true })).toBeVisible();
    await badge.click();
    await expect(badge).toHaveCount(0);
    await openTools();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(execution).toHaveText('Hosted');
    expect(toolNames.map(names => names.filter(name => name === 'date_time' || name === 'get_current_date_time')))
      .toEqual([[], ['get_current_date_time'], ['date_time']]);
    expect(requests).toEqual([requests[0], requests[0], requests[0]]);
    expect(requests[0]).toEqual({ appName: expect.any(String), timezone: 'Europe/Amsterdam' });
  });
});

test('composer Skills opens directly, searches, and offers only favorites that can be enabled', async ({ page }) => {
  const first = { id: 'openai/skill_outline', name: 'outline', description: 'Outline a brief.' };
  const favorite = { id: 'openai/skill_digest', name: 'weekly-digest', description: 'Summarize weekly notes.' };
  await mockModels(page);
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: new URL(route.request().url()).searchParams.has('after')
    ? { data: [favorite], has_more: false } : { data: [first], has_more: true, last_id: first.id } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const add = page.getByRole('button', { name: 'Add to message', exact: true });
  const skills = page.getByRole('menuitem', { name: 'Skills', exact: true });
  const mcp = page.getByRole('menuitem', { name: 'Model Context', exact: true });
  await add.click();
  await expect(mcp).toHaveAttribute('aria-haspopup', 'dialog');
  await mcp.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'More…', exact: true }).click();
  await page.getByRole('dialog', { name: 'Model Context', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
  await add.click();
  await expect(skills).toHaveAttribute('aria-haspopup', 'dialog');
  await skills.click();
  const picker = page.getByRole('dialog', { name: 'Skills', exact: true });
  const close = picker.getByRole('button', { name: 'Close', exact: true });
  const all = picker.getByRole('tab', { name: 'All', exact: true });
  const favorites = picker.getByRole('tab', { name: 'Favorites', exact: true });
  const search = picker.getByRole('searchbox', { name: 'Search skills', exact: true });
  await expect(all).toHaveAttribute('aria-selected', 'true');
  await search.fill('weekly notes');
  const card = picker.getByRole('article', { name: favorite.name, exact: true });
  await expect(card).toContainText(favorite.description);
  await expect(picker.getByRole('article')).toHaveCount(1);
  await card.getByRole('button', { name: `Favorite ${favorite.name}` }).click();
  await favorites.click();
  await expect(card).toBeVisible();
  await close.click();

  await page.reload();
  await showSettings(page);
  const reloaded = page.waitForResponse(response => response.url().includes('/gateway/v1/skills?') && new URL(response.url()).searchParams.has('after'));
  await addKey(page);
  await closeSettings(page);
  await reloaded;
  await add.click();
  await expect(skills).toHaveAttribute('aria-haspopup', 'menu');
  await skills.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'More…', exact: true }).click();
  await expect(all).toHaveAttribute('aria-selected', 'true');
  await close.click();
  await add.click();
  await skills.press('ArrowRight');
  await page.getByRole('menuitem', { name: favorite.name, exact: true }).click();
  await expect(page.getByRole('button', { name: `Remove ${favorite.name}`, exact: true })).toBeVisible();
  await add.click();
  await expect(skills).toHaveAttribute('aria-haspopup', 'dialog');
  await skills.click();
  await expect(all).toHaveAttribute('aria-selected', 'true');
  await expect(card.getByRole('switch')).toBeChecked();
});

// Some assertions describe the complete tool set of a specific workflow, without the app's clock.
async function withoutDefaultClock(page: Page) {
  await page.addInitScript(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik-chat-preferences:${scope}`;
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!saved.dateTime) localStorage.setItem(key, JSON.stringify({ ...saved, dateTime: { enabled: false, execution: 'client' } }));
  });
}

test('local Skills tabs persist versions and chat progressively discloses approved instructions and resources', async ({ page }) => {
  await withoutDefaultClock(page);
  const marker = 'Prefer a concise five-line digest.';
  const resource = 'List the team’s three accomplishments.';
  const description = 'Write a short digest from the user’s notes.';
  const centralSkill = { id: 'openai/skill_meeting', name: 'transcript-summary', description: 'Write a short transcript summary.' };
  const utcNow = '2026-12-01T18:31:17.829Z';
  const requests: any[] = [];
  await mockModels(page);
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [centralSkill], has_more: false } }));
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    const [skillText, systemText, userText, instructions] = body.messages[0].parts.map(({ text }: { text: string }) => text);
    const [skills, system, user] = [skillText, systemText, userText].map(text => JSON.parse(text));
    expect(body.messages[0].role).toBe('system');
    expect(instructions).toBe('Chat');
    const skillId = skills.skills[0].skill_id;
    expect(skillId).toMatch(/^local:/);
    expect(skills).toEqual({ skills: [{ name: 'weekly-digest', skill_id: skillId, description }] });
    expect(system).toEqual({ systemInformation: { appName: expect.any(String), timezone: expect.any(String) } });
    expect(user).toEqual({ preferredLanguage: 'en', darkMode: expect.any(Boolean), theme: 'shadcn' });
    expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(['activate_skill', 'read_skill_resource']);
    expect(body).not.toHaveProperty('clientToolResultApproval');
    const number = requests.length;
    if (number === 1) expect(JSON.stringify(body)).not.toContain(marker);
    if (number === 2) {
      expect(JSON.stringify(body)).toContain(marker);
      expect(JSON.stringify(body)).not.toContain(resource);
    }
    if (number === 3) expect(JSON.stringify(body)).toContain(resource);
    const events: object[] = [{ type: 'start', messageId: 'skill-reply' }, { type: 'start-step' }];
    if (number <= 2) {
      const toolCallId = `skill-call-${number}`;
      events.push({ type: 'tool-input-available', toolCallId, toolName: number === 1 ? 'activate_skill' : 'read_skill_resource',
        input: { skill_id: skillId, ...(number === 2 && { path: 'references/guide.md' }) }, dynamic: true },
      { type: 'tool-approval-request', toolCallId, approvalId: `approval-${number}`, signature: `skill-signature-${number}` });
    } else events.push({ type: 'text-start', id: 'text' }, { type: 'text-delta', id: 'text', delta: 'Skill complete.' }, { type: 'text-end', id: 'text' });
    events.push({ type: 'finish-step' }, { type: 'finish', finishReason: number <= 2 ? 'tool-calls' : 'stop' });
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Skill', exact: true });
  await editor.getByLabel('Name', { exact: true }).fill('weekly-digest');
  await editor.getByLabel('Description', { exact: true }).fill(description);
  await editor.getByRole('tab', { name: 'SKILL.md' }).click();
  await editor.getByRole('textbox', { name: 'Instructions', exact: true }).fill(marker);
  await editor.getByRole('tab', { name: 'Files' }).click();
  await editor.getByLabel('Choose resource file').setInputFiles({ name: 'guide.md', mimeType: 'text/markdown', buffer: Buffer.from(resource) });
  await editor.getByLabel('Resource path').fill('references/guide.md');
  await editor.getByRole('button', { name: 'Add or replace file' }).click();
  await editor.getByRole('button', { name: 'Create', exact: true }).click();
  const card = page.getByRole('article', { name: 'weekly-digest' });
  await expect(card.getByRole('switch')).toHaveCount(0);
  const version = card.getByRole('img', { name: 'Version 1', exact: true });
  await expect(version).toHaveText('v1');
  await expect(version.locator('svg')).toBeVisible();
  await expect(card).toContainText(description);
  await expect(card).not.toContainText('Local skill');
  await card.getByRole('button', { name: 'Edit' }).click();
  const edit = page.getByRole('dialog', { name: 'Skill', exact: true });
  await edit.getByRole('tab', { name: 'SKILL.md' }).click();
  await edit.getByRole('textbox', { name: 'Instructions', exact: true }).fill('Second revision.');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card.getByRole('img', { name: 'Version 2', exact: true })).toHaveText('v2');
  const localCardMenu = card.getByRole('button', { name: 'More actions for weekly-digest', exact: true });
  await expect(localCardMenu.locator('svg.lucide-ellipsis-vertical')).toBeVisible();
  await card.locator('footer').getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'weekly-digest' });
  await details.getByRole('tab', { name: 'Versions' }).click();
  await details.getByRole('combobox', { name: 'Version', exact: true }).selectOption('1');
  await details.getByRole('button', { name: 'Set as default' }).click();
  await details.getByRole('button', { name: 'Close' }).click();
  await expect(card).toContainText('v1');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await chooseChatModel(page);

  const settings = await showChatSkills(page);
  const list = settings.getByRole('tabpanel', { name: 'All', exact: true });
  const toggle = list.getByRole('switch', { name: 'weekly-digest', exact: true });
  const centralToggle = list.getByRole('switch', { name: centralSkill.name, exact: true });
  const search = settings.getByRole('searchbox', { name: 'Search skills', exact: true });
  await expect(search).toHaveAttribute('placeholder', 'Search...');
  await expect(list.getByRole('switch')).toHaveCount(2);
  await search.fill('short');
  await expect(list.getByRole('switch')).toHaveCount(2);
  await search.fill('notes short');
  await expect(toggle).toBeVisible();
  await expect(centralToggle).toHaveCount(0);
  await search.fill('meeting openai');
  await expect(centralToggle).toBeVisible();
  await expect(toggle).toHaveCount(0);
  await search.fill('no-matching-skill');
  await expect(list.getByText('No matching skills.', { exact: true })).toBeVisible();
  await search.clear();
  await expect(centralToggle).not.toBeChecked();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const viewContext = page.getByRole('button', { name: 'View context', exact: true });
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  const system = context.getByRole('tabpanel', { name: 'System', exact: true });
  const skillsTab = context.getByRole('tab', { name: 'Skills', exact: true });
  await viewContext.click();
  await expect(skillsTab).toHaveCount(0);
  await expect(context.getByRole('tab', { name: /^Tools \(/ })).toHaveCount(0);
  await expect(context.locator('[id$="-tools-panel"]')).toHaveCount(0);
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  await showChatSkills(page);
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await viewContext.click();
  await expect(system.getByRole('heading', { name: 'System context', exact: true })).toBeVisible();
  await expect(system).not.toContainText('weekly-digest');
  await context.getByRole('tab', { name: 'System', exact: true }).press('End');
  await expect(skillsTab).toBeFocused();
  const skillPanel = context.getByRole('tabpanel', { name: 'Skills', exact: true });
  const skillCard = skillPanel.getByRole('article');
  await expect(skillCard.getByRole('heading')).toHaveText('weekly-digest');
  await expect(skillCard.locator('code')).toHaveText(/^local:/);
  const displayedSkillId = await skillCard.locator('code').textContent();
  await expect(skillCard.locator('p')).toHaveText(description);
  await expect(skillPanel).not.toContainText(/activationTool|activate_skill|read_skill_resource/);
  await expect(skillPanel).not.toContainText(marker);
  await context.getByRole('tab', { name: 'Tools (2)', exact: true }).click();
  await expect(context.getByRole('heading', { name: 'activate_skill', exact: true })).toBeVisible();
  await expect(context.getByRole('heading', { name: 'read_skill_resource', exact: true })).toBeVisible();
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await page.clock.setFixedTime(new Date(utcNow));
  await composer.fill('Please write a digest.'); await composer.press('Enter');
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeVisible(); expect(requests).toHaveLength(1);
  expect(JSON.parse(requests[0].messages[0].parts[0].text).skills[0].skill_id).toBe(displayedSkillId);
  await page.clock.setFixedTime(new Date('2026-12-01T18:32:00Z'));
  await approve.click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(approve).toBeVisible(); await approve.click();
  await expect(page.getByText('Skill complete.', { exact: true })).toBeVisible();
  expect(requests).toHaveLength(3);
  await page.reload();
  await showChatSkills(page);
  await expect(toggle).toBeChecked();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await expect(card).toContainText('v1');
});

test('chat settings omit Skills, hide empty Plugins, and enable configuration only when there are tools', async ({ page }) => {
  await mockModels(page);
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  let checkedSkills = 0;
  await page.route('**/gateway/v1/skills?*', route => {
    checkedSkills++;
    return route.fulfill({ json: { data: [], has_more: false } });
  });
  const picker = await showChatSkills(page);
  await expect(picker.getByRole('status')).toHaveText('No skills found.');
  expect(checkedSkills).toBe(1);
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const tab = (name: string) => settings.getByRole('tab', { name, exact: true });
  await expect(tab('Skills')).toHaveCount(0);
  await expect(tab('Plugins')).toHaveCount(0);
  const config = tab('Configuration');
  await expect(config).toBeVisible();
  await expect(config).toBeDisabled();
  const tools = settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ });
  await tools.click();
  await tab('Local').click();
  const charts = settings.getByRole('switch', { name: 'Charts', exact: true });
  await charts.check();
  await expect(config).toBeEnabled();
  await config.click();
  await expect(settings.getByRole('tabpanel', { name: 'Configuration', exact: true })).toBeVisible();
  await tools.click();
  await charts.uncheck();
  await expect(config).toBeDisabled();
});

test('the Skills plus menu imports a ZIP without enabling the imported skill', async ({ page }) => {
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add('weekly-notes/SKILL.md', new TextReader('---\nname: weekly-notes\ndescription: Summarize weekly notes.\n---\n\n# Notes\n'), { useWebWorkers: false });
  const buffer = Buffer.from(await (await zip.close()).arrayBuffer());
  const archive = { name: 'weekly-notes.zip', mimeType: 'application/zip', buffer };
  await mockModels(page);
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  const catalog = page.waitForResponse('**/gateway/v1/skills?*');
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await catalog;
  const add = page.getByRole('button', { name: 'Add skill', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search skills', exact: true });
  const tabs = page.getByRole('tablist', { name: 'Skill sources', exact: true });
  await expect(add).toBeEnabled();
  await expect(page.getByText('Loading provider skills…', { exact: true })).toHaveCount(0);
  await expect(search).toHaveCount(0);
  await expect(tabs).toHaveCount(0);
  await expect(page.getByText('No skills found.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Agent Skills specification', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import ZIP', exact: true })).toHaveCount(0);
  await add.press('Enter');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
  await (await chooser).setFiles(archive);
  const card = page.getByRole('article', { name: 'weekly-notes', exact: true });
  await expect(card).toBeVisible();
  await expect(search).toBeVisible();
  await tabs.getByRole('tab', { name: 'Local', exact: true }).click();
  await search.fill('weekly');
  await card.getByRole('button', { name: 'More actions for weekly-notes' }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete skill', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(tabs).toHaveCount(0);
  await expect(search).toHaveCount(0);
  await expect(add).toBeFocused();
  await page.getByLabel('Skill ZIP').setInputFiles(archive);
  await expect(card).toBeVisible();
  await expect(search).toHaveValue('');
  await expect(tabs.getByRole('tab', { name: 'All', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const settings = await showChatSkills(page);
  await expect(settings.getByRole('switch', { name: 'weekly-notes', exact: true })).not.toBeChecked();
});

test('skill favorites cover both sources, persist, and filter with search', async ({ page }) => {
  const local = 'weekly-notes';
  const central = { id: 'openai/skill_digest', name: 'daily-digest', description: 'Summarize daily updates.' };
  const extra = { id: 'openai/skill_checklist', name: 'checklist', description: 'Create a checklist.' };
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add(`${local}/SKILL.md`, new TextReader(`---\nname: ${local}\ndescription: Summarize weekly notes.\n---\n\n# Notes\n`), { useWebWorkers: false });
  const buffer = Buffer.from(await (await zip.close()).arrayBuffer());
  await mockModels(page);
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: new URL(route.request().url()).searchParams.has('after')
    ? { data: [extra], has_more: false } : { data: [central], has_more: true, last_id: central.id } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  const skills = page.getByRole('button', { name: 'Skills', exact: true });
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const card = (name: string) => page.getByRole('article', { name, exact: true });
  const favorite = (name: string) => card(name).getByRole('button', { name: `Favorite ${name}`, exact: true });
  await skills.click();
  await page.getByLabel('Skill ZIP').setInputFiles({ name: `${local}.zip`, mimeType: 'application/zip', buffer });
  await tab('Favorites').click();
  await expect(page.getByText('No favorite skills yet.', { exact: true })).toBeVisible();
  await tab('Local').click();
  await favorite(local).click();
  await expect(favorite(local)).toHaveAttribute('aria-pressed', 'true');
  await tab('Central').click();
  await favorite(central.name).click();
  await expect(favorite(central.name)).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await showSettings(page); await addKey(page); await closeSettings(page); // The BYOK key is session-only.
  await skills.click();
  await tab('Favorites').click();
  await expect(favorite(local)).toHaveAttribute('aria-pressed', 'true');
  await expect(favorite(central.name)).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Load more', exact: true })).toHaveCount(0);
  await expect(card(extra.name)).toHaveCount(0);
  await tab('All').click();
  await expect(card(extra.name)).toBeVisible();
  await tab('Favorites').click();
  const search = page.getByRole('searchbox', { name: 'Search skills', exact: true });
  await search.fill('weekly');
  await expect(card(local)).toBeVisible();
  await expect(card(central.name)).toHaveCount(0);
  await favorite(local).click();
  await expect(card(local)).toHaveCount(0);
  await expect(search).toBeFocused();
  await search.clear();
  await favorite(central.name).click();
  await expect(page.getByText('No favorite skills yet.', { exact: true })).toBeVisible();
});

test('skill card footer downloads local and provider ZIPs, prompting only for multiple versions', async ({ page }) => {
  const local = 'weekly-notes';
  const single = { id: 'openai/skill_single', name: 'single-notes', description: 'One version.', default_version: '1', latest_version: '1' };
  // Equal default and latest versions don't imply there's only one version.
  const multiple = { id: 'openai/skill_multiple', name: 'study-notes', description: 'Multiple versions.', default_version: '2', latest_version: '2' };
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add(`${local}/SKILL.md`, new TextReader(`---\nname: ${local}\ndescription: Summarize weekly notes.\n---\n\n# Notes\n`), { useWebWorkers: false });
  const bytes = Buffer.from(await (await zip.close()).arrayBuffer());
  await mockModels(page);
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [single, multiple], has_more: false } }));
  const contentRequests: string[] = [];
  await page.route(/\/gateway\/v1\/skills\/openai\/skill_(single|multiple)\/.*(versions|content)(\?|$)/, route => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice('/gateway/v1/skills/'.length);
    if (path.endsWith('/content')) {
      contentRequests.push(path);
      return route.fulfill({ contentType: 'application/zip', body: bytes });
    }
    const after = url.searchParams.get('after');
    if (path.includes('single')) return route.fulfill({ json: { data: [{ version: '1' }], has_more: false } });
    return route.fulfill({ json: after ? { data: [{ version: '1' }], has_more: false }
      : { data: [{ version: '2' }], has_more: true, last_id: 'second' } });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const card = (name: string) => page.getByRole('article', { name, exact: true });
  const button = (name: string) => card(name).locator('footer').getByRole('button', { name: 'Download', exact: true });
  const menu = page.getByRole('menu', { name: 'Download', exact: true });
  async function assertZip(filename: string, activate: () => Promise<void>) {
    const saved = page.waitForEvent('download');
    await activate();
    const download = await saved;
    expect(download.suggestedFilename()).toBe(filename);
    return readFileSync((await download.path())!);
  }

  await page.getByLabel('Skill ZIP').setInputFiles({ name: `${local}.zip`, mimeType: 'application/zip', buffer: bytes });
  expect((await assertZip(`${local}-v1.zip`, () => button(local).press('Enter'))).subarray(0, 4)).toEqual(Buffer.from([80, 75, 3, 4]));
  await expect(menu).toHaveCount(0);
  await card(local).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Skill', exact: true });
  await editor.getByRole('tab', { name: 'SKILL.md', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Instructions', exact: true }).fill('# Updated notes');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await button(local).press('Enter');
  await expect(menu.getByRole('menuitem')).toHaveCount(2);
  await assertZip(`${local}-v2.zip`, () => menu.getByRole('menuitem', { name: /^v2\b/ }).press('Enter'));
  await expect(button(local)).toBeFocused();

  expect(await assertZip(`${single.name}.zip`, () => button(single.name).click())).toEqual(bytes);
  await expect(menu).toHaveCount(0);
  await button(multiple.name).press('Enter');
  await expect(menu.getByRole('menuitem')).toHaveText(['2 (Default)', '1']);
  expect(contentRequests).toEqual(['openai/skill_single/content']);
  expect(await assertZip(`${multiple.name}-1.zip`, () => menu.getByRole('menuitem', { name: '1', exact: true }).click())).toEqual(bytes);
  expect(contentRequests).toEqual(['openai/skill_single/content', 'openai/skill_multiple/versions/1/content']);
});

test('chat settings list and remember remote skills without downloading until the model activates one', async ({ page }) => {
  const id = 'openai/skill_digest';
  const name = 'provider-digest';
  const description = 'Prepare a project digest.';
  const instructions = 'Use short paragraphs for the project digest.';
  const resource = 'Group related milestones.';
  const path = 'references/guide.md';
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add(`${name}/SKILL.md`, new TextReader(`---\nname: ${name}\ndescription: ${description}\n---\n\n${instructions}`), { useWebWorkers: false });
  await zip.add(`${name}/${path}`, new TextReader(resource), { useWebWorkers: false });
  const zipBytes = Buffer.from(await (await zip.close()).arrayBuffer());

  const first = { id: 'openai/skill_other', name: 'other-skill', description: 'Unrelated instructions.' };
  const cursors: (string | null)[] = [];
  let downloads = 0, requests = 0;
  await mockModels(page);
  await page.route('**/gateway/v1/skills?*', route => {
    const after = new URL(route.request().url()).searchParams.get('after');
    cursors.push(after);
    if (cursors.length === 1) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    return route.fulfill({ json: after ? { data: [{ id, name, description }], has_more: false }
      : { data: [first], has_more: true, last_id: first.id } });
  });
  await page.route(`**/gateway/v1/skills/${id}/content`, async route => {
    expect(requests).toBeGreaterThan(0);
    expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
    downloads++;
    await route.fulfill({ contentType: 'application/zip', body: zipBytes });
  });
  await page.route('**/gateway/api/chat', async route => {
    const number = ++requests;
    const body = route.request().postDataJSON();
    const catalog = JSON.parse(body.messages[0].parts[0].text);
    expect(catalog).toEqual({ skills: [{ name, skill_id: id, description }] });
    expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(['activate_skill', 'read_skill_resource']);
    expect(body).not.toHaveProperty('clientToolResultApproval');
    const serialized = JSON.stringify(body);
    expect(downloads).toBe(number === 1 ? 0 : 1);
    if (number === 1) expect(serialized).not.toContain(instructions);
    else expect(serialized).toContain(instructions);
    if (number < 3) expect(serialized).not.toContain(resource);
    else expect(serialized).toContain(resource);
    const events: object[] = [{ type: 'start', messageId: 'remote-skill-reply' }, { type: 'start-step' }];
    if (number <= 2) {
      const toolCallId = `remote-skill-${number}`;
      events.push({ type: 'tool-input-available', toolCallId, toolName: number === 1 ? 'activate_skill' : 'read_skill_resource',
        input: { skill_id: id, ...(number === 2 && { path }) }, dynamic: true },
      { type: 'tool-approval-request', toolCallId, approvalId: `remote-approval-${number}` });
    } else events.push({ type: 'text-start', id: 'text' }, { type: 'text-delta', id: 'text', delta: 'Remote skill complete.' }, { type: 'text-end', id: 'text' });
    events.push({ type: 'finish-step' }, { type: 'finish', finishReason: number <= 2 ? 'tool-calls' : 'stop' });
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  expect(cursors).toEqual([]);
  const settings = await showChatSkills(page);
  const skills = settings.getByRole('tabpanel', { name: 'All', exact: true });
  await skills.getByRole('button', { name: 'Retry', exact: true }).click();
  const toggle = skills.getByRole('switch', { name, exact: true });
  await expect(toggle).not.toBeChecked();
  await expect(skills.getByRole('switch', { name: first.name, exact: true })).not.toBeChecked();
  expect(cursors).toEqual([null, null, first.id]);
  await toggle.check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  expect(downloads).toBe(0);

  await page.reload();
  // BYOK keys are session-only; the profile-scoped skill selections survive reconnecting.
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  const skillsTab = context.getByRole('tab', { name: 'Skills', exact: true });
  await skillsTab.click();
  const cards = context.getByRole('tabpanel', { name: 'Skills', exact: true }).getByRole('article');
  await expect(cards).toHaveCount(1);
  await expect(cards.getByRole('heading')).toHaveText(name);
  await expect(cards.locator('code')).toHaveText(id);
  await expect(cards.locator('p')).toHaveText(description);
  await expect(cards).not.toContainText(instructions);
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  expect(cursors).toEqual([null, null, first.id, null, first.id]);
  expect(downloads).toBe(0);

  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Prepare a digest.'); await composer.press('Enter');
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeVisible();
  expect(downloads).toBe(0);
  await approve.click();
  await expect.poll(() => requests).toBe(2);
  expect(downloads).toBe(1);
  await approve.click();
  await expect(page.getByText('Remote skill complete.', { exact: true })).toBeVisible();
  expect(downloads).toBe(1);

  await showChatSkills(page);
  await expect(toggle).toBeChecked();
  await expect(skills.getByRole('switch')).toHaveCount(2);
  await toggle.uncheck();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  await expect(skillsTab).toHaveCount(0);
  await expect(context.getByRole('tab', { name: /^Tools \(/ })).toHaveCount(0);
  expect(downloads).toBe(1);
});

test('chat Skills Execution switches between browser and hosted and is hidden on Direct', async ({ page }) => {
  await withoutDefaultClock(page);
  const skill = { id: 'openai/skill_digest', name: 'digest', description: 'Prepare a daily digest.' };
  await mockModels(page);
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [skill], has_more: false } }));
  await page.route(`**/gateway/v1/skills/${skill.id}/content`, () => { throw new Error('The browser must not download this skill.'); });
  let gatewayRequests = 0;
  await page.route('**/gateway/api/chat', async route => {
    const number = ++gatewayRequests;
    const body = route.request().postDataJSON();
    expect(body.messages[0].parts.map((part: { text: string }) => part.text).join('\n')).toContain('systemInformation');
    expect(JSON.stringify(body.messages)).not.toContain('call_hosted_skill');
    if (number === 2 || number === 3) {
      expect(body.tools).toEqual([{ name: 'skills', inputSchema: { type: 'object', skills: {
        skills: [{ type: 'skill_reference', skill_id: skill.id }],
      } } }]);
      expect(JSON.stringify(body.messages)).not.toContain(skill.id);
    } else {
      expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(['activate_skill', 'read_skill_resource']);
      expect(body.messages[0].parts[0].text).toContain(skill.id);
    }
    const activity = number !== 2 ? [] : [
      { type: 'start-step' },
      { type: 'tool-input-available', toolCallId: 'call_hosted_skill', toolName: 'streaik_activate_skill', input: { skill_id: skill.id },
        providerExecuted: true, dynamic: true, toolMetadata: { streaikHosted: true } },
      { type: 'tool-output-available', toolCallId: 'call_hosted_skill', output: { content: [{ type: 'text', text: 'Loaded digest' }] },
        providerExecuted: true, dynamic: true },
    ];
    const events = [{ type: 'start', messageId: `skills-response-${number}` }, ...activity, { type: 'text-start', id: 'text' },
      { type: 'text-delta', id: 'text', delta: `Skill reply ${number}` }, { type: 'text-end', id: 'text' }, { type: 'finish', finishReason: 'stop' }];
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.route('https://api.openai.com/v1/chat/completions', async route => {
    expect(JSON.stringify(route.request().postDataJSON())).not.toMatch(/skill_digest|activate_skill|read_skill_resource/);
    await route.fulfill({ contentType: 'text/event-stream', body: nativeChatSse('Direct without hosted skills') });
  });
  await page.route('https://api.openai.com/v1/models', route => route.fulfill({ json: { data: [{ id: 'gpt-4.1-mini' }] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const settings = await showSkillExecution(page);
  const execution = settings.getByRole('region', { name: 'Skills', exact: true }).getByRole('combobox', { name: 'Execution', exact: true });
  const close = settings.getByRole('button', { name: 'Close', exact: true });
  await expect(execution).toHaveText('Default');
  await close.click();
  const picker = await showChatSkills(page);
  const enabled = picker.getByRole('switch', { name: skill.name, exact: true });
  await enabled.check();
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (prompt: string, reply: string) => {
    await composer.fill(prompt); await composer.press('Enter');
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
  };
  await send('Default execution', 'Skill reply 1');
  await showSkillExecution(page);
  await selectOptionByName(page, execution, 'Hosted');
  await close.click();
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  await context.getByRole('tab', { name: 'Tools (1)', exact: true }).click();
  const tools = context.getByRole('tabpanel', { name: 'Tools (1)', exact: true });
  await expect(tools.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();
  await tools.getByText('Tool contract', { exact: true }).click();
  await tools.getByRole('button', { name: 'Expand all' }).click();
  await expect(tools.getByRole('tree', { name: 'JSON' })).toContainText(skill.id);
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await send('Use the gateway', 'Skill reply 2');
  const activity = page.getByRole('region', { name: 'Assistant activity' });
  await expect(activity.getByText('streaik_activate_skill', { exact: true })).toBeVisible();
  await expect(activity.getByText('Completed', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve and share' })).toHaveCount(0);
  await send('Continue with the gateway', 'Skill reply 3');
  expect(gatewayRequests).toBe(3);

  await openRoute(page, 'Direct');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();
  await chooseChatModel(page);
  await showSkillExecution(page);
  await expect(execution).toHaveCount(0);
  await close.click();
  await send('Use Direct', 'Direct without hosted skills');

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await chooseChatModel(page);
  await showChatSkills(page);
  await expect(enabled).toBeChecked();
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await showSkillExecution(page);
  await expect(execution).toHaveText('Hosted');
  await selectOptionByName(page, execution, 'Client');
  await close.click();
  await send('Back to the browser', 'Skill reply 4');
});

test('a pinned remote skill can be downloaded, saved locally, and uploaded using BYOK destination selection', async ({ page }) => {
  const description = `${'Write a detailed meeting brief with takeaways and next steps. '.repeat(12)}Final summary.`;
  const skill = { id: 'openai/skill_source', name: 'meeting-brief', description,
    default_version: '2', latest_version: '2', created_at: 1 };
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add('meeting-brief/SKILL.md', new TextReader(`---\nname: meeting-brief\ndescription: ${description}\nmetadata:\n  author: Example team\n---\n\n# Brief\n`), { useWebWorkers: false });
  const zipBytes = Buffer.from(await (await zip.close()).arrayBuffer());
  await mockModels(page);
  const fallbackSkill = { ...skill, id: 'anthropic/skill_fallback', name: 'fallback-brief' };
  await page.route(faviconEndpoint, route => new URL(route.request().url()).searchParams.get('url')?.includes('anthropic.com')
    ? route.abort() : route.fallback());
  let uploads = 0;
  const cursors: (string | null)[] = [];
  await page.route('**/gateway/v1/skills?*', route => {
    const after = new URL(route.request().url()).searchParams.get('after');
    cursors.push(after);
    return route.fulfill({ json: after ? {
      data: [{ ...skill, id: 'openai/skill_second', name: 'second-brief' }, fallbackSkill], has_more: false,
    } : { data: [skill], has_more: true, last_id: skill.id } });
  });
  await page.route('**/gateway/v1/skills/openai/skill_source/versions?*', route => route.fulfill({ json: {
    data: [{ id: 'v1', skill_id: skill.id, name: skill.name, description: skill.description, version: '1', created_at: 1 }], has_more: false,
  } }));
  await page.route('**/gateway/v1/skills/openai%2Fskill_source', route => route.fulfill({ json: skill }));
  await page.route('**/gateway/v1/skills/openai%2Fskill_source/versions/1', route => route.fulfill({ json: {
    id: 'v1', skill_id: skill.id, name: skill.name, description: skill.description, version: '1', created_at: 1,
  } }));
  await page.route('**/gateway/v1/skills/openai/skill_source/versions/1/content', route => route.fulfill({ contentType: 'application/zip', body: zipBytes }));
  await page.route('**/gateway/v1/skills/providers', () => { throw new Error('Skills upload must not call provider discovery.'); });
  await page.route('**/gateway/v1/skills', async route => {
    expect(route.request().method()).toBe('POST');
    if (await route.request().headerValue('x-anthropic-key')) {
      expect(await route.request().headerValue('x-openai-key')).toBeNull();
      await route.fulfill({ status: 404, json: { error: { message: 'The selected provider does not accept skill uploads.' } } });
      return;
    }
    expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
    expect(await route.request().headerValue('x-streaik-provider')).toBeNull();
    expect(route.request().postDataBuffer()?.includes('meeting-brief/SKILL.md')).toBe(true);
    uploads++;
    await route.fulfill({ json: { ...skill, id: 'openai/skill_uploaded' } });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await addKey(page, 'Anthropic'); await closeSettings(page);
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search skills', exact: true });
  await expect(search).toHaveAttribute('placeholder', 'Search...');
  expect(await search.evaluate(input => Math.abs(input.getBoundingClientRect().width - input.parentElement!.getBoundingClientRect().width))).toBeLessThan(1);
  const central = page.getByRole('tab', { name: 'Central', exact: true });
  const local = page.getByRole('tab', { name: 'Local', exact: true });
  const all = page.getByRole('tab', { name: 'All', exact: true });
  const allPanel = page.getByRole('tabpanel', { name: 'All', exact: true });
  const centralPanel = page.getByRole('tabpanel', { name: 'Central', exact: true });
  const localPanel = page.getByRole('tabpanel', { name: 'Local', exact: true });
  await expect(all).toHaveAttribute('aria-selected', 'true');
  const card = page.getByRole('article', { name: 'meeting-brief', exact: true });
  await expect(card.locator('.catalog-mark img')).toHaveAttribute('src', openAiFavicon);
  await expect(card.getByText('skill_source', { exact: true })).toBeVisible();
  await expect(card.getByText(skill.id, { exact: true })).toHaveCount(0);
  const teaser = allPanel.getByRole('article', { name: 'meeting-brief', exact: true }).getByText(description, { exact: true });
  await expect(teaser).toHaveCSS('-webkit-line-clamp', '3');
  expect(await teaser.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await search.fill('final summary');
  await expect(card).toBeVisible();
  await expect(allPanel.getByRole('button', { name: 'Load more', exact: true })).toBeEnabled();
  await local.click();
  await expect(localPanel).toBeEmpty();
  await expect(search).toHaveValue('final summary');
  await central.click();
  expect(cursors).toEqual([null]);
  await expect(page.getByRole('button', { name: /^(Browse providers|Refresh)$/ })).toHaveCount(0);
  await search.fill('second openai');
  await expect(centralPanel.getByText('No matching skills.')).toBeVisible();
  expect(cursors).toEqual([null]);
  await page.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(page.getByRole('article', { name: 'second-brief', exact: true })).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(cursors).toEqual([null, skill.id]);
  await search.clear();
  const fallbackCard = centralPanel.getByRole('article', { name: fallbackSkill.name, exact: true });
  await expect(fallbackCard.locator('.catalog-mark')).toHaveText('FA');
  await expect(fallbackCard.getByText(fallbackSkill.id, { exact: true })).toBeVisible();
  const providerCardMenu = card.getByRole('button', { name: 'More actions for meeting-brief', exact: true });
  await expect(providerCardMenu.locator('svg.lucide-ellipsis-vertical')).toBeVisible();
  await card.locator('footer').getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'meeting-brief' });
  await expect(details.getByText(skill.id, { exact: true })).toBeVisible();
  await details.getByRole('tab', { name: 'Versions' }).click();
  await details.getByRole('combobox', { name: 'Version', exact: true }).selectOption('1');
  const download = page.waitForEvent('download');
  await details.getByRole('button', { name: 'Download ZIP' }).click();
  expect((await download).suggestedFilename()).toBe('meeting-brief-1.zip');
  await details.getByRole('button', { name: 'Save locally' }).click();
  await expect(details).toBeHidden();
  await all.click();
  await expect(allPanel.getByRole('article', { name: 'meeting-brief', exact: true })).toHaveCount(2);
  await central.click();
  await search.fill('source openai');
  await expect(card).toBeVisible();
  await local.click();
  await expect(localPanel.getByText('No matching skills.')).toBeVisible();
  await search.clear();
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Skill', exact: true });
  await expect(edit.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue(description);
  await edit.getByRole('textbox', { name: 'Description', exact: true }).fill('Write concise meeting briefs.');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await search.fill('brief concise');
  await expect(card).toContainText('v2');
  await card.locator('footer').getByRole('button', { name: 'Details', exact: true }).click();
  const general = details.getByRole('tabpanel', { name: 'General', exact: true });
  await expect(general.getByText('author: Example team')).toBeVisible();
  await expect(general).not.toContainText('local:');
  await details.getByRole('tab', { name: 'SKILL.md', exact: true }).click();
  await expect(details.getByRole('tabpanel', { name: 'SKILL.md', exact: true })).toContainText('metadata:\n  author: Example team');
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await card.getByRole('button', { name: 'More actions for meeting-brief' }).click();
  await page.getByRole('menuitem', { name: 'Upload to…' }).click();
  const upload = page.getByRole('dialog', { name: 'Upload skill' });
  const target = upload.getByRole('combobox', { name: 'Destination provider', exact: true });
  await expect(target.getByRole('option', { name: 'imagerouter', exact: true })).toHaveCount(0);
  await target.selectOption('anthropic');
  await upload.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(upload.getByRole('alert')).toHaveText('The selected provider does not accept skill uploads.');
  await target.selectOption('openai');
  await upload.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByText('Uploaded meeting-brief as openai/skill_uploaded.')).toBeVisible();
  expect(uploads).toBe(1);
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const settings = await showChatSkills(page);
  const skills = settings.getByRole('tabpanel', { name: 'All', exact: true });
  await expect(skills.getByRole('switch', { name: 'meeting-brief', exact: true, checked: false })).toHaveCount(3);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await central.click();
  await expect(centralPanel.getByText('skill_uploaded', { exact: true })).toBeVisible();
  await expect(page.getByRole('article', { name: 'second-brief', exact: true })).toBeVisible();
  expect(cursors).toEqual([null, skill.id]);
});

test('provider skills are managed from card actions and Versions regardless of filter', async ({ page }) => {
  const skill = { id: 'anthropic/managed_skill', name: 'managed-notes', description: 'Summarize meeting notes.',
    default_version: '1', latest_version: '2', created_at: 1 };
  const readOnly = { ...skill, id: 'anthropic/readonly_skill', name: 'read-only-notes' };
  const versionItem = (version: string) => ({ id: `sv_${version}`, skill_id: skill.id, name: skill.name, description: skill.description,
    version, created_at: Number(version) });
  const versions = [versionItem('2'), versionItem('1')];
  const writes: string[] = [];
  let deleted = false;
  let failVersionDelete = true;
  let catalogRequests = 0;
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add('managed-notes/SKILL.md', new TextReader('---\nname: managed-notes\ndescription: Summarize meeting notes.\n---\n\n# Notes\n'), { useWebWorkers: false });
  const zipBytes = Buffer.from(await (await zip.close()).arrayBuffer());

  await mockModels(page);
  await page.route('**/gateway/v1/skills?*', route => {
    catalogRequests++;
    return route.fulfill({ json: deleted ? { data: [readOnly], has_more: false }
      : { data: [skill], has_more: true, last_id: skill.id } });
  });
  await page.route('**/gateway/v1/skills/anthropic/managed_skill/versions?*', route => route.fulfill({ json: { data: versions, has_more: false } }));
  await page.route('**/gateway/v1/skills/anthropic/readonly_skill/versions?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.route('**/gateway/v1/skills/anthropic/readonly_skill/content', route => route.fulfill({ contentType: 'application/zip', body: zipBytes }));
  await page.route(/\/gateway\/v1\/skills\/anthropic%2freadonly_skill$/i, route => route.fulfill({ status: 404,
    json: { error: { message: 'The provider does not support this skill operation.' } } }));
  await page.route(/\/gateway\/v1\/skills\/anthropic%2fmanaged_skill(?:\/versions(?:\/\d+)?)?$/i, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    expect(await request.headerValue('x-anthropic-key')).toBeTruthy();
    expect(await request.headerValue('x-openai-key')).toBeNull();
    const version = /\/versions\/(\d+)$/.exec(path)?.[1];
    if (request.method() === 'GET') return route.fulfill({ json: version ? versionItem(version) : skill });
    if (request.method() === 'POST' && path.endsWith('/versions')) {
      writes.push('create version');
      expect(await request.headerValue('content-type')).toContain('multipart/form-data;');
      expect(request.postDataBuffer()?.includes('name="files"; filename="skill.zip"')).toBe(true);
      expect(request.postDataBuffer()?.includes('name="default"\r\n\r\ntrue')).toBe(true);
      expect(request.postDataBuffer()?.includes(zipBytes)).toBe(true);
      const created = versionItem('3'); versions.unshift(created);
      skill.latest_version = created.version; skill.default_version = created.version;
      return route.fulfill({ json: created });
    }
    if (request.method() === 'POST') {
      writes.push('set default');
      expect(request.postDataJSON()).toEqual({ default_version: '2' });
      skill.default_version = '2';
      return route.fulfill({ json: skill });
    }
    expect(request.method()).toBe('DELETE');
    if (version) {
      writes.push(`delete ${version}`);
      if (failVersionDelete) {
        failVersionDelete = false;
        return route.fulfill({ status: 403, json: { error: { message: 'Version deletion denied.' } } });
      }
      versions.splice(versions.findIndex(item => item.version === version), 1);
      skill.latest_version = '2';
      return route.fulfill({ json: { id: `sv_${version}`, version, deleted: true } });
    }
    writes.push('delete skill'); deleted = true;
    return route.fulfill({ json: { id: skill.id, deleted: true } });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page); await addKey(page, 'Anthropic'); await closeSettings(page);
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const card = page.getByRole('article', { name: skill.name, exact: true });
  const allMenu = card.locator('footer').getByRole('button', { name: `More actions for ${skill.name}` });
  await allMenu.press('Enter');
  const upload = page.getByRole('menuitem', { name: 'Upload', exact: true });
  await upload.press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'New copy', exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'New version', exact: true }).press('Enter');

  const detail = page.getByRole('dialog', { name: skill.name });
  const panel = detail.getByRole('tabpanel', { name: 'Versions' });
  const versionSelect = panel.getByRole('combobox', { name: 'Version', exact: true });
  await expect(detail.getByRole('tab', { name: 'Versions' })).toHaveAttribute('aria-selected', 'true');
  await expect(detail.getByRole('tab')).toHaveCount(3);
  await panel.getByLabel('Skill ZIP').setInputFiles({ name: 'notes.zip', mimeType: 'application/zip', buffer: zipBytes });
  await panel.getByRole('checkbox', { name: 'Set as default' }).check();
  await panel.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(panel.getByText('Uploaded version 3.')).toBeVisible();
  await expect(versionSelect).toHaveValue('3');
  await expect(panel.getByText('Set another version as default before deleting this one.')).toBeVisible();

  await detail.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(allMenu).toBeFocused();
  await page.getByRole('tab', { name: 'Central', exact: true }).click();
  const menu = page.getByRole('tabpanel', { name: 'Central' }).getByRole('button', { name: `More actions for ${skill.name}` });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Versions', exact: true }).click();
  await versionSelect.selectOption('2');
  await panel.getByRole('button', { name: 'Set as default', exact: true }).click();
  await expect(panel.getByText('Version 2 is now the default.')).toBeVisible();
  await versionSelect.selectOption('3');
  const deleteVersion = panel.getByRole('button', { name: 'Delete version', exact: true });
  await deleteVersion.click();
  await expect(panel.getByText('Delete version 3 of managed-notes?')).toBeVisible();
  await panel.getByRole('button', { name: 'Cancel' }).click();
  expect(writes).toEqual(['create version', 'set default']);
  await deleteVersion.click();
  const confirmVersion = panel.getByRole('button', { name: 'Delete', exact: true });
  await confirmVersion.click();
  await expect(detail.getByRole('alert')).toHaveText('Version deletion denied.');
  await confirmVersion.click();
  await expect(panel.getByText('Deleted version 3.')).toBeVisible();
  await expect(versionSelect.locator('option[value="3"]')).toHaveCount(0);
  await detail.getByRole('button', { name: 'Close', exact: true }).click();

  const openDelete = async () => { await menu.click(); await page.getByRole('menuitem', { name: 'Delete skill' }).click(); };
  await openDelete();
  const confirmSkill = page.getByRole('dialog', { name: 'Delete skill' });
  await expect(confirmSkill.getByText('Delete managed-notes and all its versions from anthropic?')).toBeVisible();
  await confirmSkill.getByRole('button', { name: 'Cancel' }).click();
  await expect(menu).toBeFocused();
  await openDelete();
  await confirmSkill.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(card).toHaveCount(0);
  const readOnlyCard = page.getByRole('article', { name: readOnly.name });
  await expect(readOnlyCard).toBeVisible();
  // Deleting the only loaded skill hides search until the catalog reloads.
  await expect(page.getByRole('button', { name: 'Add skill', exact: true })).toBeFocused();
  await readOnlyCard.getByRole('button', { name: 'Details' }).click();
  const readOnlyDetails = page.getByRole('dialog', { name: readOnly.name });
  await readOnlyDetails.getByRole('tab', { name: 'Versions' }).click();
  await expect(readOnlyDetails.getByText('Skill management is unavailable for this provider or account.')).toBeVisible();
  await expect(readOnlyDetails.getByRole('button', { name: 'Upload new version' })).toHaveCount(0);
  const download = page.waitForEvent('download');
  await readOnlyDetails.getByRole('button', { name: 'Download ZIP' }).click();
  expect((await download).suggestedFilename()).toBe('read-only-notes.zip');
  expect(catalogRequests).toBe(2);
  expect(writes).toEqual(['create version', 'set default', 'delete 3', 'delete 3', 'delete skill']);
});

test('skill card and detail actions work across the shared themes', async ({ page }) => {
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add('theme-notes/SKILL.md', new TextReader('---\nname: theme-notes\ndescription: Check skill actions.\n---\n\n# Notes\n'), { useWebWorkers: false });
  await page.goto('/skills');
  await page.getByLabel('Skill ZIP').setInputFiles({ name: 'theme-notes.zip', mimeType: 'application/zip',
    buffer: Buffer.from(await (await zip.close()).arrayBuffer()) });
  const card = page.getByRole('article', { name: 'theme-notes', exact: true });
  const open = card.locator('footer').getByRole('button', { name: 'Details', exact: true });
  for (const theme of ['shadcn', 'html', 'fluent', 'bootstrap']) {
    const settings = await showSettings(page, 'Theme');
    await selectTheme(page, settings.getByRole('combobox', { name: 'Theme', exact: true }), theme);
    await closeSettings(page);
    await expect(page.locator('.streaik-theme')).toHaveAttribute('data-theme', theme);
    await open.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'theme-notes', exact: true });
    await expect(dialog.getByRole('tabpanel', { name: 'General', exact: true })).toContainText('Check skill actions.');
    const download = dialog.getByRole('button', { name: 'Download ZIP', exact: true });
    await expect(download).toHaveText('');
    const saved = page.waitForEvent('download');
    await download.press('Enter');
    expect((await saved).suggestedFilename()).toBe('theme-notes-v1.zip');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(open).toBeFocused();
  }
});

test('welcome rows give the heading a little more room without changing the composer gaps', async ({ page }) => {
  let unavailable = true;
  await page.route('**/gateway/v1/models', route => unavailable ? route.fulfill({ status: 502 })
    : route.fulfill({ json: { data: [{ id: model }] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);

  const dock = page.locator('.chat-main[data-empty=true] > .chat-dock');
  const heading = dock.getByRole('heading', { name: 'Welcome', exact: true });
  const notice = dock.locator('.chat-notice').filter({ hasText: 'HTTP 502' });
  const badges = dock.getByRole('list', { name: 'Active chat context', exact: true });
  const attachments = dock.getByRole('list', { name: 'Attachments', exact: true });
  const input = dock.getByRole('textbox', { name: 'Message', exact: true });
  const actions = dock.locator('.chat-composer-actions');
  await expect(heading).toHaveCSS('padding-bottom', '22px');
  async function checkRows(...aboveInput: Locator[]) {
    const rows = [...aboveInput, input, actions];
    for (const row of rows) await expect(row).toBeVisible();
    const rects = await Promise.all(rows.map(row => row.boundingBox()));
    const gaps = rects.slice(1).map((next, index) => next!.y - rects[index]!.y - rects[index]!.height);
    const reference = gaps.at(-1)!;
    expect(reference).toBeGreaterThan(0);
    expect(Math.abs(gaps[0]! - reference * 1.5)).toBeLessThan(1);
    for (const gap of gaps.slice(1)) expect(Math.abs(gap - reference)).toBeLessThan(1);
  }

  await checkRows(heading, notice, badges);
  await badges.getByRole('button', { name: 'Remove Date time', exact: true }).click();
  await expect(badges).toBeHidden();
  await checkRows(heading, notice);
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('region', { name: 'Date time', exact: true }).getByRole('switch').check();
  await closeSettings(page);
  await checkRows(heading, notice, badges);

  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: desktop.height });
  await checkRows(heading, notice, badges);
  unavailable = false;
  await notice.getByRole('button', { name: 'Refresh models', exact: true }).click();
  await expect(notice).toBeHidden();
  await checkRows(heading, badges);
  await dock.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Draft notes') });
  await checkRows(heading, badges, attachments);
  await page.setViewportSize(desktop);
  await checkRows(heading, badges, attachments);
  await attachments.getByRole('button', { name: 'Remove notes.txt', exact: true }).click();
  await badges.getByRole('button', { name: 'Remove Date time', exact: true }).click();
  await expect(attachments).toBeHidden();
  await expect(badges).toBeHidden();
  await checkRows(heading);
  await page.setViewportSize({ width: 390, height: desktop.height });
  await checkRows(heading);
});

test('above-composer spinner clears and a failed provider favicon leaves the full model ID', async ({ page }) => {
  await mockModels(page);
  await page.route(openAiFavicon, (route) => route.abort());
  const delay = Promise.withResolvers<void>();
  await page.route('**/gateway/api/chat', async (route) => {
    await delay.promise;
    const events = [{ type: 'start', messageId: 'timed-reply' }, { type: 'text-start', id: 'text' },
      { type: 'text-delta', id: 'text', delta: 'Here is the reply.' }, { type: 'text-end', id: 'text' }, { type: 'finish', finishReason: 'stop' }];
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const progress = page.locator('.chat-progress');
  await composer.fill('When will you respond?');
  await composer.press('Enter');
  try {
    await expect(progress).toHaveText('Assistant is responding…');
    await expect(progress).toHaveCSS('justify-content', 'center');
    await expect(progress.locator('.chat-spinner')).toBeVisible();
    await expect(page.locator('.chat-main')).toHaveAttribute('data-empty', 'false');
    await expect(composer).toBeFocused();
    const bounds = await progress.boundingBox();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual((await composer.boundingBox())!.y);
  } finally { delay.resolve(); }
  const reply = page.getByRole('article', { name: 'Assistant', exact: true });
  await expect(reply.getByText('Here is the reply.')).toBeVisible();
  await expect(reply.locator('.chat-provider-logo')).toHaveCount(0);
  await expect(reply.locator('.chat-speaker')).toHaveText(model);
  await expect(reply.locator('time')).toHaveText('Just now');
  await expect(progress).toBeEmpty();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(page.locator('.chat-main')).toHaveAttribute('data-empty', 'true');
  await expect(page.getByRole('heading', { name: 'Welcome', exact: true })).toBeVisible();
});

test('tooltips follow the theme without changing trigger names or modal layering', async ({ page }) => {
  await page.goto('/');
  const navigation = page.getByRole('button', { name: 'Toggle navigation', exact: true });
  const tooltip = page.getByRole('tooltip', { name: 'Show chat history', exact: true });
  await navigation.hover();
  await expect(tooltip).toBeVisible();
  await expect(navigation).toHaveAccessibleName('Toggle navigation');
  await expect(navigation).not.toHaveAttribute('title', /./);

  for (const [theme, label] of [['bootstrap', 'Bootstrap'], ['fluent', 'Fluent'], ['antdesign', 'Ant Design'], ['html', 'HTML']]) {
    const dialog = await showSettings(page, 'Theme');
    const panel = dialog.getByRole('tabpanel', { name: 'Theme', exact: true });
    await selectTheme(page, panel.getByRole('combobox', { name: 'Theme', exact: true }), theme);
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    if (theme === 'bootstrap') await expect(page.locator('.streaik-theme')).toHaveAttribute('data-bs-theme', /^(light|dark)$/, { timeout: 15_000 });
    else if (theme === 'antdesign') await expect(close).toHaveClass(/\bant-btn\b/);
    else await expect(panel.getByRole('group', { name: `${label} settings` })).toBeVisible();
    await close.hover();
    if (theme !== 'html') {
      const closeHint = dialog.getByRole('tooltip', { name: 'Close', exact: true });
      await expect(closeHint).toBeVisible();
      await expect(close).not.toHaveAttribute('title', /./);
      if (theme === 'bootstrap') await expect(dialog.locator('.tooltip-inner')).toHaveText('Close');
      if (theme === 'antdesign') {
        await expect(closeHint).toHaveClass(/\bant-tooltip-inner\b/);
        await closeHint.hover({ trial: true }); // The dialog must not clip the popup.
      }
    } else {
      await expect(close).toHaveAttribute('title', 'Close');
      await expect(dialog.getByRole('tooltip')).toHaveCount(0);
    }
    await closeSettings(page);
    if (theme !== 'html') {
      await page.mouse.move(300, 300);
      // Switch to keyboard modality before moving focus to the trigger.
      await page.keyboard.press('Tab');
      await navigation.focus();
      await expect(tooltip).toBeVisible();
      await expect(navigation).toHaveAccessibleName('Toggle navigation');
      if (theme === 'antdesign') {
        await expect(navigation).not.toHaveAttribute('title', /./);
        await expect(navigation).toHaveAccessibleDescription('Show chat history');
        await page.keyboard.press('Escape');
        await expect(tooltip).toBeHidden();
        await expect(navigation).toBeFocused();
      }
    } else await expect(navigation).toHaveAttribute('title', 'Show chat history');
  }
});

test('Ant Design tooltips preserve visual-only trigger descriptions and disabled buttons', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('streaik.theme', 'antdesign');
    localStorage.setItem('streaik.color-mode', 'dark');
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, name: 'GPT Mini' }] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseModel(page, 'GPT Mini');

  const picker = modelPicker(page);
  const hint = page.getByRole('tooltip', { name: 'GPT Mini', exact: true });
  await picker.hover();
  await expect(hint).toHaveClass(/\bant-tooltip-inner\b/);
  await expect(picker).toHaveAccessibleName('Model');
  await expect(picker).toHaveAccessibleDescription('GPT Mini');
  await picker.click();
  await expect(page.getByRole('searchbox', { name: 'Search models', exact: true })).toBeFocused();
  await expect(hint).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();

  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeDisabled();
  await send.hover();
  await expect(page.getByRole('tooltip', { name: 'Send', exact: true })).toBeVisible();
  await expect(send).not.toHaveAttribute('title', /./);
});

test('shadcn restores modal trigger focus without reopening its tooltip', async ({ page }) => {
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Chat settings', exact: true });
  const hint = page.getByRole('tooltip', { name: 'Chat settings', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });

  await trigger.hover();
  await expect(hint).toBeVisible();
  await trigger.click();
  await dialog.getByRole('button', { name: 'Close chat settings', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(hint).toBeHidden();

  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(trigger).toBeFocused();
  await expect(hint).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(hint).toBeHidden();

  await trigger.hover();
  await expect(hint).toBeVisible();
});

test('composer attaches picked files, dropped files and links, with opt-in local conversion and replay', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const requests: { messages: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
  await mockModels(page);
  await page.route('**/gateway/api/chat', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse(`Attachment reply ${requests.length}`, requests.length) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);

  const composer = page.getByRole('form', { name: 'Message composer' });
  const plus = composer.getByRole('button', { name: 'Add to message' });
  const menu = page.getByRole('menu', { name: 'Add to message' });
  const filesItem = menu.getByRole('menuitem', { name: 'Files', exact: true });
  const select = page.getByRole('menu', { name: 'Files', exact: true }).getByRole('menuitem', { name: 'Select', exact: true });
  await plus.press('ArrowDown');
  await expect(filesItem).toBeFocused();
  await expect(menu.getByRole('menuitem', { name: 'Link', exact: true })).toBeVisible();
  expect((await menu.boundingBox())!.y).toBeLessThan((await plus.boundingBox())!.y);
  await page.keyboard.press('Escape');
  await expect(plus).toBeFocused();

  await plus.press('ArrowDown');
  await filesItem.press('ArrowRight');
  await expect(select).toBeFocused();
  await select.press('ArrowLeft');
  await expect(filesItem).toBeFocused();
  await filesItem.press('Enter');
  await expect(select).toBeFocused();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), select.press('Enter')]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('raw notes') });
  await plus.click();
  await menu.getByRole('menuitem', { name: 'Link', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Link', exact: true });
  await dialog.getByLabel('URL', { exact: true }).fill('https://example.test/report.pdf');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(composer.getByRole('link', { name: 'example.test/report.pdf' })).toBeVisible();
  await composer.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Attachment reply 1')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy user message', exact: true })).toHaveCount(0);
  expect(requests[0].messages.find(message => message.role === 'user')?.parts).toEqual([
    { type: 'file', filename: 'notes.txt', mediaType: 'text/plain', url: 'data:text/plain;base64,cmF3IG5vdGVz' },
    { type: 'file', filename: 'example.test/report.pdf', mediaType: 'application/pdf', url: 'https://example.test/report.pdf' },
  ]);

  const settings = await showSettings(page, 'Attachments');
  const attachments = settings.getByRole('tabpanel', { name: 'Attachments' });
  await expect(attachments.getByRole('switch', { name: 'Convert to text' })).toHaveCount(0);
  await closeSettings(page);
  await enableFileRead(page);

  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['Markdown body'], 'document.md'));
    data.items.add(new File(['raw'], 'document.bin', { type: 'application/octet-stream' }));
    data.items.add(new File(['discard'], 'discard.txt', { type: 'text/plain' }));
    return data;
  });
  await composer.dispatchEvent('dragenter', { dataTransfer: transfer });
  await expect(composer).toHaveAttribute('data-file-drag', 'true');
  await composer.dispatchEvent('drop', { dataTransfer: transfer });
  await expect(composer).not.toHaveAttribute('data-file-drag');
  await composer.getByRole('button', { name: 'Remove discard.txt' }).click();
  await expect(composer.getByText('As text', { exact: true })).toBeVisible();
  await expect(composer.getByText('Original file', { exact: true })).toBeVisible();
  await composer.getByRole('textbox', { name: 'Message', exact: true }).fill('Summarize these documents.');
  await composer.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Attachment reply 2')).toBeVisible();
  expect(requests[1].messages.find(message => message.role === 'user')?.parts).toEqual([
    expect.objectContaining({ type: 'text', text: '\n\nFile: "notes.txt"\nraw notes' }),
    expect.objectContaining({ type: 'file', url: 'https://example.test/report.pdf' }),
  ]);
  expect(requests[1].messages.at(-1)?.parts).toEqual([
    { type: 'text', text: 'Summarize these documents.' },
    { type: 'text', text: '\n\nFile: "document.md"\nMarkdown body', providerMetadata: { streaik: { attachmentName: 'document.md' } } },
    { type: 'file', filename: 'document.bin', mediaType: 'application/octet-stream', url: 'data:application/octet-stream;base64,cmF3' },
  ]);
  await expect(page.getByRole('region', { name: 'Conversation' }).getByText('document.md', { exact: true })).toBeVisible();
  const copy = page.getByRole('article', { name: 'You', exact: true }).last().getByRole('button', { name: 'Copy user message', exact: true });
  await expect(copy).toHaveText('');
  await expect(copy.locator('svg')).toBeVisible();
  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Summarize these documents.');
});

async function writeClipboardImage(page: Page) {
  await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(2, 2);
    canvas.getContext('2d')!.fillRect(0, 0, 2, 2);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': canvas.convertToBlob() })]);
  });
}

function dispatchFilePaste(prompt: Locator, clipboardData: JSHandle<DataTransfer>) {
  return prompt.evaluate((element, data) => element.dispatchEvent(new ClipboardEvent('paste', {
    bubbles: true, cancelable: true, clipboardData: data,
  })), clipboardData);
}

test('clipboard attachments in Chat preserve the prompt, multiple files, and upload restrictions', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockModels(page);
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('form', { name: 'Message composer' });
  const prompt = composer.getByRole('textbox', { name: 'Message', exact: true });
  const requests: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/chat')) requests.push(request.url()); });

  await page.evaluate(() => navigator.clipboard.writeText('Keep this draft'));
  await prompt.press('ControlOrMeta+v');
  await expect(prompt).toHaveValue('Keep this draft');
  await expect(composer.getByRole('list', { name: 'Attachments', exact: true })).toHaveCount(0);

  await writeClipboardImage(page);
  await prompt.press('ControlOrMeta+v');
  await expect(composer.getByRole('button', { name: /^Remove .*\.png$/ })).toBeVisible();
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['%PDF'], 'draft.pdf', { type: 'application/pdf' }));
    data.items.add(new File(['Notes'], 'notes.txt', { type: 'text/plain' }));
    data.setData('text/plain', 'This clipboard representation must not replace the prompt');
    return data;
  });
  try {
    expect(await dispatchFilePaste(prompt, transfer)).toBe(false);
    await expect(composer.getByRole('list', { name: 'Attachments', exact: true }).getByRole('listitem')).toHaveCount(3);
    for (const name of ['draft.pdf', 'notes.txt']) await composer.getByRole('button', { name: `Remove ${name}` }).click();
    const settings = await showSettings(page, 'Attachments');
    await settings.getByRole('switch', { name: 'File uploads' }).uncheck();
    await closeSettings(page);
    await composer.getByRole('button', { name: /^Remove .*\.png$/ }).click();
    expect(await dispatchFilePaste(prompt, transfer)).toBe(false);
    await expect(composer.getByRole('alert')).toHaveText('Chat file uploads are turned off.');
    await expect(composer.getByRole('list', { name: 'Attachments', exact: true })).toHaveCount(0);
    await expect(prompt).toHaveValue('Keep this draft');
    expect(requests).toEqual([]);
  } finally { await transfer.dispose(); }
});

test('clipboard attachments in Images and Videos follow each composer’s media rules', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockModels(page);
  await page.goto('/');
  for (const [view, label, warning] of [
    ['Images', 'Image', 'Choose an image file.'],
    ['Videos', 'Video', 'Choose a non-empty image, video, or audio file.'],
  ]) {
    await page.getByRole('button', { name: view, exact: true }).click();
    const composer = page.getByRole('form', { name: `${label} composer` });
    const prompt = composer.getByRole('textbox', { name: `${label} prompt` });
    await prompt.fill('Keep this media prompt');
    await writeClipboardImage(page);
    await prompt.press('ControlOrMeta+v');
    await expect(composer.getByRole('button', { name: /^Remove .*\.png$/ })).toBeVisible();
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['%PDF'], 'draft.pdf', { type: 'application/pdf' }));
      return data;
    });
    try { expect(await dispatchFilePaste(prompt, transfer)).toBe(false); }
    finally { await transfer.dispose(); }
    await expect(composer.getByRole('alert')).toHaveText(warning);
    await expect(composer.getByRole('list', { name: 'Attachments', exact: true }).getByRole('listitem')).toHaveCount(1);
    await expect(prompt).toHaveValue('Keep this media prompt');
  }
});

test('chat file preferences persist and keep an invalid queued file removable', async ({ page }) => {
  await mockModels(page);
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('form', { name: 'Message composer' });
  const send = composer.getByRole('button', { name: 'Send', exact: true });
  const remove = composer.getByRole('button', { name: 'Remove queued.pdf' });
  await composer.getByRole('textbox', { name: 'Message', exact: true }).fill('Keep this draft');
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(2 * 1024 * 1024)], 'queued.pdf', { type: 'application/pdf' }));
    return data;
  });
  await composer.dispatchEvent('drop', { dataTransfer: transfer });
  await expect(remove).toBeVisible();
  await expect(send).toBeEnabled();

  const settings = await showSettings(page, 'Attachments');
  const slider = settings.getByRole('slider', { name: 'Maximum file size' });
  const uploads = settings.getByRole('switch', { name: 'File uploads' });
  await expect(uploads).toBeChecked();
  await expect(slider).toHaveValue('25');
  await slider.press('Home');
  await expect(slider).toHaveValue('1');
  await closeSettings(page);
  await expect(composer.getByRole('alert')).toHaveText('Choose files up to 1 MB each.');
  await expect(send).toBeDisabled();
  await expect(remove).toBeEnabled();

  await showSettings(page, 'Attachments');
  await slider.press('End');
  await expect(slider).toHaveValue('100');
  await uploads.uncheck();
  await expect(slider).toBeDisabled();
  await closeSettings(page);
  await expect(composer.getByRole('alert')).toHaveText('Chat file uploads are turned off.');
  await expect(send).toBeDisabled();
  await remove.click();
  await composer.dispatchEvent('drop', { dataTransfer: transfer });
  await expect(remove).toHaveCount(0);
  await expect(send).toBeEnabled();
  await expect(composer.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Keep this draft');
  await composer.getByRole('button', { name: /^(Add to message|Add attachments)$/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Files', exact: true })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: 'Link', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await transfer.dispose();

  await page.reload();
  await showSettings(page, 'Attachments');
  await expect(uploads).not.toBeChecked();
  await expect(slider).toHaveValue('100');
  await expect(slider).toBeDisabled();
  await uploads.check();
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveValue('100');
});

test('PDF text and image OCR are browser-only and opt-in for chat attachments', async ({ page }) => {
  test.setTimeout(100_000);
  const engineUrls: URL[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (/file-engines|traineddata|tesseract-core|pdf\.worker/i.test(url.href)) engineUrls.push(url);
  });
  const requests: { messages: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
  await mockModels(page);
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill(pluginResponse(requests.length, undefined, `Read reply ${requests.length}`));
  });
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  const composer = page.getByRole('form', { name: 'Message composer' });
  const addInputs = async () => {
    const transfer = await page.evaluateHandle(({ pdf }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 900;
      canvas.height = 160;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#000';
      context.font = 'bold 64px Arial';
      context.fillText('HELLO WORLD', 50, 105);
      return new Promise<DataTransfer>(resolve => canvas.toBlob(png => {
        const files = new DataTransfer();
        files.items.add(new File([Uint8Array.from(atob(pdf), char => char.charCodeAt(0))], 'report.pdf', { type: 'application/pdf' }));
        files.items.add(new File([png!], 'note.png', { type: 'image/png' }));
        resolve(files);
      }));
    }, { pdf: textPdf('Browser PDF sample').toString('base64') });
    await composer.dispatchEvent('drop', { dataTransfer: transfer });
    await expect(composer.getByRole('button', { name: 'Remove note.png' })).toBeVisible();
    await composer.getByRole('button', { name: 'Send' }).click();
  };

  await addInputs();
  await expect(page.getByText('Read reply 1', { exact: true })).toBeVisible();
  const latestParts = () => requests.at(-1)?.messages.findLast(message => message.role === 'user')?.parts;
  expect(latestParts()).toEqual([expect.objectContaining({ type: 'file', filename: 'report.pdf' }), expect.objectContaining({ type: 'file', filename: 'note.png' })]);
  expect(engineUrls).toHaveLength(0);
  await enableFileRead(page);
  await addInputs();
  await expect(page.getByText('Read reply 2', { exact: true })).toBeVisible({ timeout: 65_000 });
  expect(latestParts()).toEqual([
    expect.objectContaining({ type: 'text', text: '\n\nFile: "report.pdf"\nBrowser PDF sample' }),
    expect.objectContaining({ type: 'text', text: expect.stringMatching(/HELLO WORLD/i) }),
  ]);
  expect(engineUrls.some(url => url.pathname.endsWith('pdf.worker.min.mjs'))).toBeTruthy();
  expect(engineUrls.some(url => url.pathname.includes('/ocr/core/'))).toBeTruthy();
  expect(engineUrls.some(url => url.pathname.endsWith('/eng.traineddata.gz'))).toBeTruthy();
  expect(engineUrls.every(url => url.origin === new URL(page.url()).origin)).toBeTruthy();
});

test('Office, Outlook and ZIP attachments convert only when requested', async ({ page }) => {
  const requests: { messages: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
  await mockModels(page);
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill(pluginResponse(requests.length, undefined, `Document reply ${requests.length}`));
  });
  const files = await documentFixtures();
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  const composer = page.getByRole('form', { name: 'Message composer' });
  const attachAndSend = async () => {
    const transfer = await page.evaluateHandle(inputs => {
      const transfer = new DataTransfer();
      for (const { name, mimeType, data } of inputs) {
        transfer.items.add(new File([Uint8Array.from(atob(data), char => char.charCodeAt(0))], name, { type: mimeType }));
      }
      return transfer;
    }, files.map(({ name, mimeType, buffer }) => ({ name, mimeType, data: buffer.toString('base64') })));
    await composer.dispatchEvent('drop', { dataTransfer: transfer });
    await expect(composer.getByRole('button', { name: 'Remove agenda.DOCX' })).toBeVisible();
    await composer.getByRole('button', { name: 'Send' }).click();
    await transfer.dispose();
  };
  const parts = () => requests.at(-1)?.messages.findLast(message => message.role === 'user')?.parts;
  await attachAndSend();
  await expect(page.getByText('Document reply 1', { exact: true })).toBeVisible();
  expect(parts()).toEqual(files.map(({ name }) => expect.objectContaining({ type: 'file', filename: name })));

  await enableFileRead(page);
  await attachAndSend();
  await expect(page.getByText('Document reply 2', { exact: true })).toBeVisible();
  expect(parts()).toEqual([
    expect.objectContaining({ type: 'text', text: '\n\nFile: "agenda.DOCX"\nQuarterly & planning\n\nAnother paragraph' }),
    expect.objectContaining({ type: 'text', text: '\n\nFile: "budget.xlsx"\n--- Sheet: Summary ---\n"Planning, workbook",,"Quoted ""cell"""\n\n--- Sheet: Details ---\n,TRUE,5' }),
    expect.objectContaining({ type: 'text', text: '\n\nFile: "deck.pptx"\n--- Slide 1 ---\nPlanning & slides\n\n--- Slide 2 ---\nSecond slide' }),
    expect.objectContaining({ type: 'text', text: expect.stringContaining('Subject: Planning Outlook\n\nPlease read this message.') }),
    expect.objectContaining({ type: 'text', text: '\n\nFile: "archive.zip"\nFile: "notes/seed.txt"\nPlanning archive content' }),
  ]);
});

test('model picker can select the OpenAI chat-latest alias', async ({ page }) => {
  const alias = 'openai/chat-latest';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id: alias, type: 'language' }] } }));
  await page.route('**/gateway/api/chat', route => {
    expect(route.request().postDataJSON().model).toBe(alias);
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Alias reply', 1, alias) });
  });
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseModel(page, 'chat-latest');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Use the OpenAI alias'); await composer.press('Enter');
  await expect(page.getByText('Alias reply', { exact: true })).toBeVisible();
});

test('model picker sorts dated models newest first within each provider group', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: 'anthropic/claude-old', name: 'Claude A older', created: 1700000000 },
    { id: 'anthropic/claude-new-b', name: 'Claude Z newest', created_at: '2025-01-01T00:00:00Z' },
    { id: 'anthropic/claude-new-a', name: 'Claude Y newest', created: 1735689600 },
    { id: 'anthropic/claude-undated', name: 'Claude B undated' },
    { id: 'anthropic/claude-invalid', name: 'Claude C undated', created_at: 'invalid' },
    { id: model, name: 'GPT Mini', created: 1800000000 },
  ] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await modelPicker(page).click();
  const popup = page.getByRole('dialog', { name: 'Model', exact: true });
  const list = popup.getByRole('listbox');
  const claude = list.getByRole('group', { name: 'Anthropic', exact: true });
  await expect(list.getByRole('group').first()).toHaveAttribute('aria-label', 'Anthropic');
  await expect(claude.getByRole('option')).toHaveText([
    'Claude Y newest', 'Claude Z newest', 'Claude A older', 'Claude B undated', 'Claude C undated',
  ]);
  await expect(list.getByRole('group', { name: 'OpenAI', exact: true }).getByRole('option')).toHaveText('GPT Mini');
  const search = popup.getByRole('searchbox', { name: 'Search models', exact: true });
  await search.fill('Claude newest');
  await expect(claude.getByRole('option')).toHaveText(['Claude Y newest', 'Claude Z newest']);
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(modelPicker(page)).toHaveText('Claude Z newest');
});

test.describe('mobile model favorites', () => {
  test.use({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true });

  test('card and chat stars share state without changing the selected models', async ({ page }) => {
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
      { id: model, name: 'Luna' },
      { id: 'openai/gpt-5-nano-with-a-long-model-id-for-the-narrow-toolbar', type: 'language', name: 'Model with a long name for the narrow toolbar' },
    ] } }));
    await page.goto('/');
    await connectLaunchFixture(page);
    await openCatalog(page, 'Models');
    const cardStar = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Luna', exact: true }) })
      .locator('footer').getByRole('button', { name: 'Favorite Luna', exact: true });
    await cardStar.tap();
    await expect(cardStar).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('link', { name: 'Use Luna', exact: true }).tap();
    const header = page.locator('.chat-picker-bar');
    const picker = modelPicker(page);
    const single = header.getByRole('button', { name: 'Favorite Luna', exact: true });
    await expect(single).toHaveAttribute('aria-pressed', 'true');
    await single.tap();
    await expect(single).toHaveAttribute('aria-pressed', 'false');
    await single.tap();
    await picker.tap();
    const list = page.getByRole('listbox', { name: 'Model', exact: true });
    await expect(list.getByRole('group', { name: 'Favorites', exact: true }).getByRole('option', { selected: true })).toHaveText('Luna');
    await list.getByRole('option', { name: 'Model with a long name for the narrow toolbar', exact: true }).tap();
    await page.keyboard.press('Escape');

    const star = header.getByRole('button', { name: 'Manage model favorites', exact: true });
    await expect(star).toHaveAccessibleDescription('Some selected items are favorites');
    await expect(star.locator('svg')).toHaveAttribute('data-fill', 'some');
    const barBounds = (await header.boundingBox())!;
    const starBounds = (await star.boundingBox())!;
    expect(starBounds.x + starBounds.width).toBeLessThanOrEqual(360);
    expect(starBounds.y + starBounds.height).toBeLessThanOrEqual(barBounds.y + barBounds.height);
    await star.tap();
    const menu = page.getByRole('menu', { name: 'Manage model favorites', exact: true });
    const menuBounds = (await menu.boundingBox())!;
    expect(menuBounds.x).toBeGreaterThanOrEqual(0);
    expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(360);
    await menu.getByRole('menuitemcheckbox', { checked: false }).tap();
    await expect(star.locator('svg')).toHaveAttribute('data-fill', 'all');
    await expect(menu.getByRole('menuitemcheckbox', { checked: true })).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(star).toBeFocused();
    await picker.tap();
    await expect(list.getByRole('group', { name: 'Favorites', exact: true }).getByRole('option', { selected: true })).toHaveCount(2);

    await page.reload();
    await connectLaunchFixture(page); // The test provider key is session-only; favorites are not.
    await openCatalog(page, 'Models');
    await expect(cardStar).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Favorite Model with a long name for the narrow toolbar', exact: true }))
      .toHaveAttribute('aria-pressed', 'true');
  });
});

test('model picker groups and searches compatible models on a narrow screen, with keyboard selection', async ({ page }) => {
  const secondModel = 'openai/gpt-5-nano';
  const longName = `Test Claude ${'with a longer model name '.repeat(8).trim()}`;
  await page.setViewportSize({ width: 360, height: 640 });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: 'anthropic/claude-example', name: 'Claude Example' },
    { id: model, name: 'GPT Mini' }, { id: secondModel, name: 'GPT Nano' },
    { id: 'openai/gpt-image-1', type: 'image' },
    ...Array.from({ length: 16 }, (_, i) => ({ id: `anthropic/claude-test-${i}`, name: `Test Claude ${i}` })),
    { id: 'anthropic/claude-long', name: longName },
  ] } }));
  await page.route('**/gateway/api/chat', async route => {
    expect(route.request().postDataJSON().model).toBe(secondModel);
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Selected model reply', 1, secondModel) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  const picker = modelPicker(page);
  const popup = page.getByRole('dialog', { name: 'Model', exact: true });
  const search = popup.getByRole('searchbox', { name: 'Search models', exact: true });
  const list = popup.getByRole('listbox');
  const openAI = list.getByRole('group', { name: 'OpenAI', exact: true });
  const claude = list.getByRole('option', { name: 'Claude Example', exact: true });
  const clear = page.getByRole('button', { name: 'Clear model selection', exact: true });
  await expect(clear).toHaveCount(0);
  await expect(picker).toHaveText('Select models');
  await picker.press('ArrowDown');
  await expect(search).toBeFocused();
  await expect(list).toHaveAttribute('aria-multiselectable', 'true');
  await expect(list.getByRole('option', { selected: true })).toHaveCount(0);
  await claude.click();
  await expect(list.getByRole('group', { name: 'Anthropic', exact: true }).getByRole('option', { selected: true })).toHaveText('Claude Example');
  await expect(openAI.getByRole('option')).toHaveText(['GPT Mini', 'GPT Nano']);
  await expect(list.getByRole('option')).toHaveCount(20);
  const bounds = await popup.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(360);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(640);
  // With a long list, the popup should fill the space below the trigger, less the viewport gutter.
  expect(bounds!.height).toBeGreaterThanOrEqual(640 - bounds!.y - 12);
  const scrolls = await list.evaluate(element => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop > 0;
  });
  expect(scrolls).toBe(true);
  await expect(search).toBeInViewport();

  await search.fill('  OPENAI  gpt ');
  await expect(list.getByRole('group')).toHaveCount(1);
  await expect(openAI.getByRole('option')).toHaveText(['GPT Mini', 'GPT Nano']);
  await search.fill('OPENAI/GPT-4.1-MINI');
  await expect(list.getByRole('option')).toHaveText('GPT Mini');
  await expect.poll(async () => (await popup.boundingBox())!.height).toBeLessThan(160);
  await search.fill('gpt-image');
  await expect(popup.getByRole('status')).toHaveText('No matching models.');
  await search.press('Enter');
  await expect(picker).toHaveText('Claude Example');
  await search.fill('openai');
  await search.press('ArrowDown');
  const nano = list.getByRole('option', { name: 'GPT Nano', exact: true });
  await expect(search).toHaveAttribute('aria-activedescendant', (await nano.getAttribute('id'))!);
  await search.press('Enter');
  const summary = 'claude-example, gpt-5-nano';
  await expect(picker).toHaveText(summary);
  await expect(picker).toHaveAccessibleDescription(summary);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('openai');
  await expect(nano).toHaveAttribute('aria-selected', 'true');
  await expect(clear).toBeInViewport();
  await clear.click();
  await expect(popup).toBeHidden();
  await expect(picker).toBeFocused();
  await expect(picker).toHaveText('Select models');
  await expect(clear).toHaveCount(0);
  await picker.click();
  await expect(search).toHaveValue('');
  await expect(list.getByRole('option', { selected: true })).toHaveCount(0);
  await claude.click();
  await nano.click();
  await search.fill('claude example');
  await expect(claude).toHaveAttribute('aria-selected', 'true');
  await claude.click();
  await expect(claude).toHaveAttribute('aria-selected', 'false');
  await expect(search).toBeFocused();
  await expect(picker).toHaveText('GPT Nano');
  await search.press('Escape');
  await expect(picker).toBeFocused();
  await expect(popup).toBeHidden();

  await picker.click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(nano).toHaveAttribute('aria-selected', 'true');
  await expect(nano.locator('svg')).toHaveCount(1);
  await search.press('Escape');
  await expect(picker).toBeFocused();
  await expect(popup).toBeHidden();
  await picker.click();
  await expect(search).toBeFocused();
  await search.press('Tab');
  await expect(popup).toBeHidden();
  const favorite = page.getByRole('button', { name: 'Favorite GPT Nano', exact: true });
  await expect(favorite).toBeFocused();
  await favorite.press('Tab');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(composer).toBeFocused();
  await picker.click();
  await nano.click();
  await expect(list.getByRole('option', { selected: true })).toHaveCount(0);
  await expect(picker).toHaveText('Select models');
  await search.press('Escape');
  await composer.fill('Use the selected model');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeDisabled();
  await composer.press('Enter');
  await expect(composer).toHaveValue('Use the selected model');
  await picker.click();
  await nano.click();
  await search.press('Escape');
  await expect(send).toBeEnabled();
  await composer.press('Enter');
  await expect(page.getByText('Selected model reply', { exact: true })).toBeVisible();
  await picker.click();
  await expect(search).toBeFocused();
  await railMore(page).press('Enter');
  await expect(popup).toBeHidden();
  await pagesMenu(page).getByRole('menuitem', { name: 'Providers', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(composer).toHaveValue('');
});

test('search and provider groups remain available when switching to HTML and Fluent', async ({ page }) => {
  await mockModels(page);
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  const picker = modelPicker(page);
  const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  for (const theme of ['html', 'fluent']) {
    const dialog = await showSettings(page, 'Theme');
    const panel = dialog.getByRole('tabpanel', { name: 'Theme' });
    await selectTheme(page, panel.getByRole('combobox', { name: 'Theme', exact: true }), theme);
    await expect(panel.getByRole('group', { name: `${theme === 'html' ? 'HTML' : 'Fluent'} settings` })).toBeVisible();
    await closeSettings(page);
    await chooseChatModel(page);
    await picker.click();
    await expect(search).toBeFocused();
    await search.fill('openai');
    await expect(page.getByRole('group', { name: 'OpenAI', exact: true }).getByRole('option', { selected: true })).toHaveText('gpt-4.1-mini');
    await search.press('Escape');
    await expect(picker).toBeFocused();
  }
});

function sse(text: string, turn: number, answerModel = model, cost?: number) {
  return [
    { type: 'start', messageId: `answer-${turn}` }, { type: 'text-start', id: 'p1' },
    { type: 'text-delta', id: 'p1', delta: text }, { type: 'text-end', id: 'p1' },
    { type: 'finish', finishReason: 'stop', messageMetadata: { model: answerModel,
      ...(cost !== undefined && { providerMetadata: { gateway: { cost } } }) } },
  ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
}

const attachmentPixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
const imageFile = { type: 'file', mediaType: 'image/png', url: `data:image/png;base64,${attachmentPixel}` };

function attachmentStream(events: object[]) {
  return { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }, body: [
    { type: 'start' }, { type: 'start-step' }, ...events, { type: 'finish-step' }, { type: 'finish', finishReason: 'stop' },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' };
}

test('Nano Banana saves its generated image and native replay metadata across reload', async ({ page }) => {
  const model = 'google/gemini-nano-banana-3';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, type: 'language' }] } }));
  let requests = 0;
  const call = { toolCallId: 'chatcmpl-banana/0/image', dynamic: true, providerExecuted: true };
  const output = { content: [{ type: 'image', mimeType: 'image/png', data: attachmentPixel }] };
  const providerMetadata = { google: { googleInteractionsReplay: { model: 'gemini-nano-banana-3', media: true, steps: [
    { type: 'thought', signature: 'image-turn-signature' }, { type: 'model_output', content: [
      { type: 'image', mime_type: 'image/png', streaik_replay_media: { mime_type: 'image/png', digest: 'fixture-digest' } },
    ] },
  ] } } };
  await page.route('**/gateway/api/chat', route => {
    ++requests;
    const body = route.request().postDataJSON();
    expect(body.model).toBe(model);
    if (requests > 1) {
      const history = body.messages.find((message: { role: string }) => message.role === 'assistant').parts;
      expect(history).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'dynamic-tool', toolCallId: call.toolCallId, providerExecuted: true, state: 'output-available',
          toolMetadata: { streaikHosted: true }, output }),
        expect.objectContaining({ type: 'reasoning', text: '', providerMetadata }),
      ]));
      expect(history.some((part: { type: string }) => part.type === 'file')).toBe(false);
      return route.fulfill({ ...attachmentStream([]), body: sse('Follow-up received.', 2, model) });
    }
    return route.fulfill(attachmentStream([
      { type: 'tool-input-available', toolName: 'image_generation', title: 'Generate image', input: {}, ...call,
        toolMetadata: { streaikHosted: true } },
      { type: 'tool-output-available', ...call, output },
      { type: 'reasoning-start', id: 'banana-replay' },
      { type: 'reasoning-end', id: 'banana-replay', providerMetadata },
    ]));
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'Google', 'google-fixture-key'); await closeSettings(page);
  await chooseModel(page, 'gemini-nano-banana-3');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Draw a house and a tree'); await composer.press('Enter');
  const reply = page.getByRole('article', { name: 'Assistant', exact: true });
  const image = reply.locator('.chat-output-images img');
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute('src', imageFile.url);
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
  expect(requests).toBe(1);
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
  await page.reload();
  await expect(image).toHaveAttribute('src', imageFile.url);
  await showSettings(page); await addKey(page, 'Google', 'google-fixture-key'); await closeSettings(page);
  await composer.fill('Thanks!'); await composer.press('Enter');
  await expect(page.getByText('Follow-up received.', { exact: true })).toBeVisible();
  expect(requests).toBe(2);
});

test('chat output attachments show an image-only reply and download the image with the keyboard', async ({ page }) => {
  await mockModels(page);
  await page.route('**/gateway/api/chat', route => route.fulfill(attachmentStream([
    imageFile, { type: 'text-start', id: 'empty' }, { type: 'text-end', id: 'empty' },
  ])));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Make one image'); await composer.press('Enter');
  const reply = page.getByRole('article', { name: 'Assistant', exact: true });
  await expect(reply).toHaveCount(1);
  const image = reply.getByRole('img', { name: 'image-1.png' });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
  const trigger = reply.getByRole('button', { name: 'Attachments', exact: true });
  await trigger.press('Enter');
  const item = page.getByRole('menuitem', { name: 'Download image-1.png', exact: true });
  await expect(item).toBeFocused();
  const download = page.waitForEvent('download');
  await item.press('Enter');
  const downloaded = await download;
  expect(downloaded.suggestedFilename()).toBe('image-1.png');
  expect(readFileSync(await downloaded.path())).toEqual(Buffer.from(attachmentPixel, 'base64'));
  await expect(trigger).toBeFocused();
});

test('chat output attachments share one menu across MCP and API files, preserve playable video cards, and survive reload', async ({ page }) => {
  await mockModels(page);
  const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
  const presentation = { type: 'file', mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    url: 'data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,c2xpZGVz' };
  let turn = 0;
  let clip: string;
  const link = { type: 'resource_link', mimeType: 'image/png', name: 'Cloud image.png', uri: 'https://files.example.test/share/image' };
  await page.route('**/gateway/api/chat', route => {
    if (++turn === 2) return route.fulfill(attachmentStream([presentation]));
    const call = { toolCallId: 'fixture-tool', dynamic: true, providerExecuted: true };
    return route.fulfill(attachmentStream([
      { type: 'tool-input-available', toolName: 'fixture_media', input: {}, ...call },
      { type: 'tool-output-available', ...call, output: { content: [
        { type: 'image', mimeType: 'image/png', data: attachmentPixel, name: 'Tool image.png' },
        { type: 'resource', resource: { uri: 'video://generated/tool.webm', mimeType: 'video/webm', blob: clip } },
        { type: 'resource', resource: { uri: 'artifact://generated/Report.pdf', mimeType: 'application/pdf', blob: pdf.toString('base64') } },
        link,
      ] } },
      { type: 'finish-step' }, { type: 'start-step' }, imageFile,
      { type: 'file', mediaType: 'video/webm', url: `data:video/webm;base64,${clip}` },
      { type: 'text-start', id: 'caption' }, { type: 'text-delta', id: 'caption', delta: 'Here are your files.' }, { type: 'text-end', id: 'caption' },
    ]));
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  clip = await recordVideoFixture(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Generate a gallery, videos, and a report'); await composer.press('Enter');
  const reply = page.getByRole('article', { name: 'Assistant', exact: true }).filter({ hasText: 'Here are your files.' });
  const assertMixedReply = async () => {
    await expect(reply.locator('.chat-output-images')).toHaveCount(1);
    await expect(reply.locator('.chat-output-images img')).toHaveCount(2);
    await expect(reply.getByRole('region', { name: 'Assistant activity' })).toBeVisible();
    const videoCards = page.getByRole('article', { name: 'Generated video', exact: true });
    await expect(videoCards).toHaveCount(2);
    await expect(videoCards.getByRole('button', { name: 'Attachments', exact: true })).toHaveCount(0);
    for (const index of [0, 1]) {
      await expect(videoCards.nth(index).locator('video[controls][playsinline]')).toHaveCount(1);
      await expect.poll(() => videoCards.nth(index).locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(32);
    }
  };
  await assertMixedReply();
  const trigger = reply.getByRole('button', { name: 'Attachments', exact: true });
  await trigger.click();
  const menu = page.getByRole('menu', { name: 'Attachments', exact: true });
  await expect(menu.getByRole('menuitem')).toHaveCount(6);
  await expect(menu.getByRole('menuitem', { name: 'Download tool.webm' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Download video-6.webm' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Open file: Cloud image.png' })).toHaveAttribute('href', link.uri);
  const download = page.waitForEvent('download');
  await menu.getByRole('menuitem', { name: 'Download Report.pdf' }).click();
  const downloaded = await download;
  expect(downloaded.suggestedFilename()).toBe('Report.pdf');
  expect(readFileSync(await downloaded.path())).toEqual(pdf);

  await composer.fill('Just a presentation'); await composer.press('Enter');
  const documentReply = page.getByRole('article', { name: 'Assistant', exact: true }).filter({ hasNotText: 'Here are your files.' });
  await documentReply.getByRole('button', { name: 'Attachments', exact: true }).click();
  await expect(menu.getByRole('menuitem', { name: 'Download attachment-1.pptx' })).toBeVisible();
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
  await page.reload();
  await assertMixedReply();
  await documentReply.getByRole('button', { name: 'Attachments', exact: true }).click();
  await expect(menu.getByRole('menuitem', { name: 'Download attachment-1.pptx' })).toBeVisible();
});

for (const theme of ['shadcn', 'fluent', 'html', 'bootstrap', 'material']) {
  test(`the ${theme} CSV tab supports sorting, search, pagination and byte-exact downloads`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('streaik.theme', value), theme);
    await mockModels(page);
    const body = 'ID,City\r\n' + Array.from({ length: 30 }, (_, index) =>
      `${String(index + 1).padStart(3, '0')},${index === 29 ? 'Zürich' : 'Utrecht'}\r\n`).join('');
    const bytes = Buffer.from(`\uFEFF${body}`);
    const blob = bytes.toString('base64');
    const uri = 'urn:openai:container-file:cntr_demo:cfile_demo';
    const meta = { uri, mimeType: 'text/csv' };
    const call = { toolCallId: 'mcp_download', dynamic: true, providerExecuted: true };
    let requestCount = 0;
    await page.route('**/gateway/api/chat', route => {
      if (++requestCount > 1) {
        expect(route.request().postData()).not.toContain(blob);
        return route.fulfill(attachmentStream([{ type: 'text-start', id: 'next' },
          { type: 'text-delta', id: 'next', delta: 'Follow-up received' }, { type: 'text-end', id: 'next' }]));
      }
      return route.fulfill(attachmentStream([
        { type: 'tool-input-available', toolName: 'download_file', input: {}, ...call },
        { type: 'tool-output-available', ...call, output: {
          _meta: { 'streaik/gateway': { provider: 'openai' } },
          structuredContent: { uri, filename: 'report.csv' },
          content: [
            ...(theme === 'fluent' ? [] : [{ type: 'resource', resource: { ...meta, text: body } }]),
            ...(theme === 'html' ? [] : [{ type: 'resource', resource: { ...meta, blob } }]),
          ],
        } },
      ]));
    });
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    await chooseChatModel(page);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Generate a CSV report'); await composer.press('Enter');
    const activity = page.getByRole('region', { name: 'Assistant activity' });
    await expect(activity.getByRole('tab', { name: 'CSV', selected: true })).toBeVisible();
    await expect(activity.getByRole('tab', { name: 'Text', exact: true })).toHaveCount(0);
    const table = activity.getByRole('table', { name: 'report.csv' });
    await expect(table).toHaveClass(new RegExp(`ui-csv-${theme}`));
    if (theme === 'bootstrap') await expect(table).toHaveClass(/\btable-striped\b/);
    await expect(table.getByRole('cell', { name: '001', exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: '030', exact: true })).toHaveCount(0);
    await activity.getByRole('button', { name: 'Next CSV page' }).click();
    await expect(table.getByRole('cell', { name: '030', exact: true })).toBeVisible();
    await table.getByRole('button', { name: 'ID' }).click();
    await expect(table.getByRole('columnheader', { name: 'ID' })).toHaveAttribute('aria-sort', 'ascending');
    await expect(table.getByRole('cell', { name: '001', exact: true })).toBeVisible();
    await activity.getByRole('searchbox', { name: 'Search CSV' }).fill('zürich');
    await expect(table.getByRole('row')).toHaveCount(2);
    await expect(table.getByRole('cell', { name: 'Zürich', exact: true })).toBeVisible();
    await expect(activity.getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Attachments', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'Attachments', exact: true });
    await expect(menu.getByRole('menuitem')).toHaveCount(1);
    const download = page.waitForEvent('download');
    await menu.getByRole('menuitem', { name: 'Download report.csv', exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('report.csv');
    expect(readFileSync(await file.path())).toEqual(theme === 'html' ? Buffer.from(body) : bytes);
    await composer.fill('Continue'); await composer.press('Enter');
    await expect(page.getByText('Follow-up received', { exact: true })).toBeVisible();
  });
}

test('a tool CSV keeps its inline download when the reply attaches different bytes for the same resource', async ({ page }) => {
  await mockModels(page);
  const preview = 'City,Count\r\nUtrecht,1\r\n';
  const final = 'City,Count\r\nLeiden,2\r\n';
  const resource = { uri: 'urn:fixture:report', name: 'report.csv', mimeType: 'text/csv' };
  await page.route('**/gateway/api/chat', route => route.fulfill(attachmentStream(
    [{ text: preview }, { blob: Buffer.from(final).toString('base64') }].flatMap((data, index) => {
      const call = { toolCallId: `csv-${index}`, dynamic: true, providerExecuted: true };
      return [
        { type: 'tool-input-available', toolName: 'download_file', input: {}, ...call },
        { type: 'tool-output-available', ...call, output: { content: [{ type: 'resource', resource: { ...resource, ...data } }] } },
      ];
    }),
  )));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Generate a CSV report'); await composer.press('Enter');

  const activity = page.getByRole('region', { name: 'Assistant activity' });
  await expect(activity.getByRole('cell', { name: 'Leiden' })).toBeVisible();
  await expect(activity.getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
  await activity.getByRole('button', { name: 'Previous activity' }).click();
  await expect(activity.getByRole('cell', { name: 'Utrecht' })).toBeVisible();
  const download = page.waitForEvent('download');
  await activity.getByRole('button', { name: 'Download CSV' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('report.csv');
  expect(readFileSync(await file.path())).toEqual(Buffer.from(preview));
});

test('native OpenAI Shell Word attachment downloads with its filename and exact bytes', async ({ page }) => {
  const endpoint = '/v1/responses';
  const model = 'openai/gpt-4.1-mini';
  const filename = 'Bouwplan (Concept).docx';
  const bytes = Buffer.from([0x50, 0x4b, 3, 4, 0xff]);
  const mediaType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const input = { container_id: 'cntr_demo', file_id: 'cfile_word', filename };
  const uri = `urn:openai:container-file:${input.container_id}:${input.file_id}`;
  const artifact = {
    type: 'mcp_call', id: 'mcp_word', name: 'download_file', server_label: 'streaik', status: 'completed',
    arguments: JSON.stringify(input), output: JSON.stringify({
      _meta: { 'streaik/gateway': { provider: 'openai' } }, structuredContent: { ...input, uri, media_type: mediaType },
      content: [{ type: 'resource', resource: { uri, mimeType: mediaType, blob: bytes.toString('base64') } }],
    }),
  };
  const shell = { type: 'shell_call', id: 'sh_word', call_id: 'call_word', status: 'completed',
    action: { commands: ['generate Word document'], timeout_ms: null, max_output_length: null },
    environment: { type: 'container_reference', container_id: input.container_id } };
  const shellResult = { type: 'shell_call_output', id: 'sho_word', call_id: shell.call_id, status: 'completed', max_output_length: null,
    output: [{ stdout: `/mnt/data/${filename}`, stderr: '', outcome: { type: 'exit', exit_code: 0 } }] };
  const text = 'Het Word-document is klaar. [Download Word](sandbox:/mnt/data/Bouwplan%20(Concept).docx)';
  const answer = { type: 'message', id: 'msg_word', role: 'assistant', status: 'completed', phase: 'final_answer',
    content: [{ type: 'output_text', text, annotations: [] }] };
  const response = { id: 'resp_word', object: 'response', model, created_at: 1,
    usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } };
  const frames = [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item: shell },
    { type: 'response.output_item.done', output_index: 1, item: shellResult },
    { type: 'response.output_item.added', output_index: 2, item: { ...answer, status: 'in_progress', content: [] } },
    { type: 'response.output_text.delta', output_index: 2, item_id: answer.id, content_index: 0, delta: text, logprobs: [] },
    { type: 'response.output_item.done', output_index: 2, item: answer },
    { type: 'response.output_item.added', output_index: 3, item: { ...artifact, status: 'in_progress', output: undefined } },
    { type: 'response.mcp_call_arguments.done', output_index: 3, item_id: artifact.id, arguments: artifact.arguments },
    { type: 'response.output_item.done', output_index: 3, item: artifact },
    { type: 'response.completed', response: { ...response, status: 'completed', output: [shell, shellResult, answer, artifact] } },
  ];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }] } }));
  await page.route(`**/gateway${endpoint}`, route => route.fulfill({ contentType: 'text/event-stream',
    body: frames.map((frame, sequence_number) => `event: ${frame.type}\ndata: ${JSON.stringify({ ...frame, sequence_number })}\n\n`).join('') }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
  await chooseModel(page, 'gpt-4.1-mini');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Generate a Word document'); await composer.press('Enter');
  const reply = page.getByRole('article', { name: 'Assistant', exact: true }).filter({ hasText: 'Het Word-document is klaar.' });
  await reply.getByRole('button', { name: 'Attachments', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Attachments', exact: true });
  await expect(menu.getByRole('menuitem')).toHaveCount(1);
  const [download] = await Promise.all([page.waitForEvent('download'), menu.getByRole('menuitem', { name: `Download ${filename}`, exact: true }).click()]);
  expect(download.suggestedFilename()).toBe(filename);
  expect(readFileSync(await download.path())).toEqual(bytes);
});

for (const endpoint of ['/api/chat', '/v1/messages'] as const) {
  test(`Anthropic workbook downloads survive reload on ${endpoint} without replaying the artifact`, async ({ page }) => {
    const model = 'anthropic/claude-sonnet-4-6';
    const native = endpoint === '/v1/messages';
    const name = 'Quarterly report.xlsx';
    const mediaType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const workbook = new ZipWriter(new BlobWriter(mediaType));
    const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const document = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    await workbook.add('[Content_Types].xml', new TextReader(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`));
    await workbook.add('_rels/.rels', new TextReader(`<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${document}/officeDocument" Target="xl/workbook.xml"/></Relationships>`));
    await workbook.add('xl/workbook.xml', new TextReader(`<workbook xmlns="${sheet}" xmlns:r="${document}"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>`));
    await workbook.add('xl/_rels/workbook.xml.rels', new TextReader(`<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${document}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`));
    await workbook.add('xl/worksheets/sheet1.xml', new TextReader(`<worksheet xmlns="${sheet}"><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>`));
    const bytes = Buffer.from(await (await workbook.close()).arrayBuffer());
    const blob = bytes.toString('base64');
    const toolCallId = 'streaik_download_excel';
    const input = { file_id: 'file_workbook', filename: name };
    const uri = 'urn:anthropic:container-file:file_workbook';
    const output = { _meta: { 'streaik/gateway': { provider: 'anthropic' } }, structuredContent: { uri, filename: name, media_type: mediaType },
      content: [{ type: 'resource', resource: { uri, mimeType: mediaType, blob } }] };
    const textFrames = (text: string) => [{ type: 'text-start', id: 'text' }, { type: 'text-delta', id: 'text', delta: text }, { type: 'text-end', id: 'text' }];
    const posts: string[] = [];
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }] } }));
    await page.route(`**/gateway${endpoint}`, route => {
      posts.push(route.request().postData() ?? '');
      const first = posts.length === 1;
      const text = first ? 'The workbook is attached.' : 'Follow-up received';
      if (native) {
        const blocks = first ? [
          { type: 'mcp_tool_use', id: toolCallId, name: 'download_file', server_name: 'streaik-artifacts', input },
          { type: 'mcp_tool_result', tool_use_id: toolCallId, is_error: false, content: JSON.stringify(output) },
        ] : [];
        const frames = blocks.flatMap((content_block, i) => [
          { type: 'content_block_start', index: i + 1, content_block }, { type: 'content_block_stop', index: i + 1 },
        ]);
        const artifactSse = frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join('');
        return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse(endpoint, model, [], text)
          .replace('event: message_delta', `${artifactSse}event: message_delta`) });
      }
      const activity = { toolCallId, dynamic: true, providerExecuted: true };
      return route.fulfill(attachmentStream([...textFrames(text), ...(!first ? [] : [
        { type: 'tool-input-available', toolName: 'download_file', input, ...activity },
        { type: 'tool-output-available', output, ...activity },
      ])]));
    });
    const connect = async () => { await showSettings(page); await addKey(page, 'Anthropic', 'test-anthropic-key'); await closeSettings(page); };
    const selectRoute = async () => {
      if (native) { await openRoute(page, 'Gateway'); await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click(); }
      await chooseModel(page, 'claude-sonnet-4-6');
    };
    const download = async () => {
      await page.getByRole('button', { name: 'Attachments', exact: true }).click();
      const item = page.getByRole('menuitem', { name: `Download ${name}`, exact: true });
      await expect(item).toBeVisible();
      const [file] = await Promise.all([page.waitForEvent('download'), item.press('Enter')]);
      expect(file.suggestedFilename()).toBe(name);
      expect(readFileSync(await file.path())).toEqual(bytes);
    };
    await page.goto('/');
    await connect(); await selectRoute();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Generate an Excel workbook'); await composer.press('Enter');
    await expect(page.getByText('The workbook is attached.', { exact: true })).toBeVisible();
    await download();
    await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
    await page.reload();
    await expect(page.getByText('The workbook is attached.', { exact: true })).toBeVisible();
    await download();
    await connect(); await selectRoute();
    await composer.fill('Continue'); await composer.press('Enter');
    await expect(page.getByText('Follow-up received', { exact: true })).toBeVisible();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toContain('The workbook is attached.');
    expect(posts[1]).not.toContain('download_file');
    expect(posts[1]).not.toContain(blob);
  });
}

test('Provider Model Context sends authenticated MCP upstream without browser discovery', async ({ page }) => {
  await withoutDefaultClock(page);
  await mockModels(page);
  let browserCalls = 0;
  await page.route('**/mcp-provider-only-fixture', route => {
    browserCalls++;
    return route.abort();
  });
  const requests: { tools: unknown[]; messages: unknown[] }[] = [];
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    const events = [
      { type: 'start', messageId: 'provider-mcp-reply' }, { type: 'start-step' },
      { type: 'text-start', id: 'intro' }, { type: 'text-delta', id: 'intro', delta: 'I will look that up.' }, { type: 'text-end', id: 'intro' },
      { type: 'tool-input-available', toolCallId: 'native-approval', toolName: 'streaik_mcp_execution_approval', title: 'Run MCP tool: lookup', input: { item: 'abc' },
        toolMetadata: { streaikMcpArguments: '{"item":"abc"}' }, providerExecuted: true, dynamic: true },
      { type: 'tool-approval-request', toolCallId: 'native-approval', approvalId: 'protected-approval', approvalDescriptor: { input: { item: 'abc' } } },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ];
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: requests.length === 1 ? events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' : sse('Provider MCP reply', 2) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  await enableVault(page);
  const endpoint = new URL('/mcp-provider-only-fixture', page.url()).href;
  const openMcp = async () => {
    const dialog = await openComposerContext(page, 'Model Context');
    await dialog.getByRole('tab', { name: 'Installed', exact: true }).click();
    return dialog;
  };
  const context = await openMcp();
  await context.getByRole('button', { name: 'Add by URL', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill('Provider fixture');
  await editor.getByLabel('URL', { exact: true }).fill(endpoint);
  await editor.getByRole('button', { name: 'Add header' }).click();
  await editor.getByLabel('Header name').fill('Authorization');
  await editor.getByLabel('Header value').fill('Bearer provider-mcp-fixture-token');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Model Context(?: \(\d+\))?$/ }).click();
  await selectOptionByName(page, settings.getByRole('combobox', { name: 'Execution', exact: true }), 'Provider');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await openMcp();
  await context.getByRole('switch', { name: 'Provider fixture', exact: true }).check();
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await settings.getByRole('tab', { name: /^Model Context(?: \(\d+\))?$/ }).click();
  const readOnly = settings.getByRole('switch', { name: 'Read-only', exact: true });
  await expect(readOnly).not.toBeChecked();
  await readOnly.check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Call provider MCP'); await composer.press('Enter');
  const approval = page.getByRole('dialog', { name: 'Tool', exact: true });
  await expect(approval).toBeVisible();
  const replies = page.getByRole('article', { name: 'Assistant', exact: true });
  const firstBody = replies.first().locator('.chat-message-body > *');
  await expect(firstBody).toHaveText(['I will look that up.', /Run MCP tool: lookup/]);
  await approval.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(replies).toHaveCount(2);
  await expect(replies.last().getByText('Provider MCP reply', { exact: true })).toBeVisible();
  await expect(firstBody).toHaveText(['I will look that up.', /Run MCP tool: lookup/]);
  const descriptor = { server_label: expect.stringMatching(/^[A-Za-z][A-Za-z0-9_-]*$/), server_url: endpoint, execution: 'server', allowed_tools: { read_only: true },
    headers: { authorization: 'Bearer provider-mcp-fixture-token' } };
  expect(requests).toHaveLength(2);
  expect(requests[1].tools).toEqual(requests[0].tools);
  for (const request of requests) {
    expect(request.tools).toEqual([{ name: 'mcp', inputSchema: { type: 'object', mcp: descriptor } }]);
    expect(JSON.stringify(request.messages)).not.toContain('provider-mcp-fixture-token');
  }
  expect(JSON.stringify(requests[1].messages)).toContain('protected-approval');
  expect(browserCalls).toBe(0);
});

async function enableVault(page: Page, password = 'mcp-vault-fixture-password') {
  const settings = await showSettings(page, 'API keys');
  const vault = settings.getByRole('region', { name: 'Vault', exact: true });
  await vault.getByRole('button', { name: 'Enable', exact: true }).click();
  await vault.getByLabel('Password', { exact: true }).fill(password);
  await vault.getByLabel('Confirm password', { exact: true }).fill(password);
  await vault.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(vault.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
  await closeSettings(page);
}

test('Hosted Model Context forwards manual API headers without browser discovery', async ({ page }) => {
  await withoutDefaultClock(page);
  await mockModels(page);
  let browserCalls = 0;
  await page.route('**/mcp-gateway-only-fixture', route => {
    browserCalls++;
    return route.abort('blockedbyclient');
  });
  const requests: { tools: unknown[]; messages: unknown[] }[] = [];
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Hosted without browser ${requests.length}`, requests.length) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  await enableVault(page);
  const endpoint = new URL('/mcp-gateway-only-fixture', page.url()).href;
  const title = 'Gateway-only MCP fixture';
  const openMcp = async () => {
    const dialog = await openComposerContext(page, 'Model Context');
    await dialog.getByRole('tab', { name: 'Installed', exact: true }).click();
    return dialog;
  };
  const context = await openMcp();
  const closeContext = () => context.getByRole('button', { name: 'Close', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill(title);
  await editor.getByLabel('URL', { exact: true }).fill(endpoint);
  await editor.getByRole('button', { name: 'Add header' }).click();
  await editor.getByLabel('Header name').fill('X-API-Key');
  await editor.getByLabel('Header value').fill('gateway-mcp-fixture-key');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await closeContext();

  const setExecution = async (execution: 'Hosted' | 'Client') => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('tab', { name: /^Model Context(?: \(\d+\))?$/ }).click();
    await selectOptionByName(page, settings.getByRole('combobox', { name: 'Execution', exact: true }), execution);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
  };
  await setExecution('Hosted');
  await openMcp();
  const toggle = context.getByRole('switch', { name: title, exact: true });
  await toggle.check();
  await expect(context.getByText('Selected for Hosted.', { exact: false })).toBeVisible();
  await closeContext();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (turn: number) => {
    await composer.fill(`Call Hosted MCP ${turn}`); await composer.press('Enter');
    await expect(page.getByText(`Hosted without browser ${turn}`, { exact: true })).toBeVisible();
    expect(requests[turn - 1].tools).toEqual([{ name: 'mcp', inputSchema: { type: 'object', mcp: {
      server_label: title, server_url: endpoint, headers: { 'x-api-key': 'gateway-mcp-fixture-key' }, capabilities: { elicitation: { form: {} } },
    } } }]);
    expect(JSON.stringify(requests[turn - 1].messages)).not.toContain('gateway-mcp-fixture-key');
  };
  await send(1);
  expect(browserCalls).toBe(0);

  await setExecution('Client');
  await openMcp();
  await expect(context.getByText('Could not connect. Turn the server off and back on to retry.')).toBeVisible();
  await closeContext();
  expect(browserCalls).toBeGreaterThan(0);
  const clientCalls = browserCalls;
  await setExecution('Hosted');
  await send(2);
  expect(browserCalls).toBe(clientCalls);
});

test('BYOK dedicated vault credentials and public MCP reach both Gateway transports', async ({ page }) => {
  const site = 'http://localhost:15175';
  const appEndpoint = `${site}/byok-mcp-fixture/openai-images`;
  const publicEndpoint = `${site}/byok-mcp-fixture/countries`;
  const mcpKey = 'dedicated-mcp-fixture-key';
  await mockModels(page);
  await page.route('**/test-mcp-registry*', route => route.fulfill({ json: { servers: [
    { server: { name: 'test.example.mcp/byok-images', title: 'BYOK Images', remotes: [{ type: 'streamable-http', url: appEndpoint,
      headers: [{ name: 'Authorization', value: 'Bearer {openai_api_key}', isRequired: true, variables: { openai_api_key: { isSecret: true } } }] }] } },
    { server: { name: 'test.example.mcp/countries', title: 'Public Countries', remotes: [{ type: 'streamable-http', url: publicEndpoint }] } },
  ] } }));
  const discoveries: string[] = [];
  for (const endpoint of [appEndpoint, publicEndpoint]) {
    await page.route(endpoint, async route => {
      const { method, id } = route.request().postDataJSON();
      expect(await route.request().headerValue('authorization')).toBe(endpoint === appEndpoint ? `Bearer ${mcpKey}` : null);
      if (method === 'server/discover') discoveries.push(endpoint);
      return route.fulfill({ json: { jsonrpc: '2.0', id, result: method === 'server/discover'
        ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
        : { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [{ name: endpoint === appEndpoint ? 'image' : 'lookup', inputSchema: { type: 'object' } }] } } });
    });
  }
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    const descriptors = body.tools.filter((tool: { name: string }) => tool.name === 'mcp').map((tool: { inputSchema: { mcp: unknown } }) => tool.inputSchema.mcp);
    expect(descriptors).toEqual(expect.arrayContaining([
      { server_label: 'BYOK Images', server_url: appEndpoint, headers: { authorization: `Bearer ${mcpKey}` } },
      { server_label: 'Public Countries', server_url: publicEndpoint },
    ]));
    expect(descriptors).toHaveLength(2);
    expect(JSON.stringify(body.messages)).not.toContain(mcpKey);
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('BYOK Hosted reply', 1) });
  });
  await page.route('**/gateway/v1/responses', route => {
    const body = route.request().postDataJSON();
    expect(body.tools).toEqual(expect.arrayContaining([
      { type: 'mcp', name: 'mcp', server_label: 'test_example_mcp_byok-images', server_url: appEndpoint, execution: 'server',
        headers: { authorization: `Bearer ${mcpKey}` } },
      { type: 'mcp', name: 'mcp', server_label: 'test_example_mcp_countries', server_url: publicEndpoint, execution: 'server' },
    ]));
    expect(JSON.stringify(body.input)).not.toContain(mcpKey);
    return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse('/v1/responses', model, [], 'BYOK Provider reply') });
  });
  await page.goto(site);
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const mcp = page.getByRole('dialog', { name: 'Model Context', exact: true });
  const openMcp = async () => {
    await openComposerContext(page, 'Model Context');
  };
  const setExecution = async (execution: string) => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('tab', { name: /^Model Context(?: \(\d+\))?$/ }).click();
    await selectOptionByName(page, settings.getByRole('combobox', { name: 'Execution', exact: true }), execution);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
  };
  await openMcp();
  await mcp.getByRole('tab', { name: 'Registry', exact: true }).click();
  await expect(mcp.getByRole('button', { name: 'Install BYOK Images', exact: true })).toBeDisabled();
  await expect(mcp.getByRole('img', { name: 'Requires MCP credentials' })).toHaveCount(1);
  await mcp.getByRole('button', { name: 'Install Public Countries', exact: true }).click();
  await mcp.getByRole('button', { name: 'Close', exact: true }).click();
  await enableVault(page);
  await openMcp();
  await mcp.getByRole('tab', { name: 'Registry', exact: true }).click();
  await mcp.getByRole('button', { name: 'Install BYOK Images', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Install MCP server' });
  await editor.getByLabel('openai_api_key').fill(mcpKey);
  await editor.getByRole('button', { name: 'Install server', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await mcp.getByRole('button', { name: 'Close', exact: true }).click();
  await setExecution('Provider');
  await openMcp();
  await mcp.getByRole('tab', { name: 'Installed', exact: true }).click();
  await mcp.getByRole('switch', { name: 'BYOK Images', exact: true }).check();
  await mcp.getByRole('switch', { name: 'Public Countries', exact: true }).check();
  await expect(mcp.getByRole('status').filter({ hasText: 'A remote provider cannot reach localhost' })).toHaveCount(2);
  expect(discoveries).toEqual([]);
  await mcp.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/responses', exact: true }).click();
  await composer.fill('Use provider tools'); await composer.press('Enter');
  await expect(page.getByText('BYOK Provider reply', { exact: true })).toBeVisible();
  expect(discoveries).toEqual([]);
  await setExecution('Client');
  await openMcp();
  await mcp.getByRole('tab', { name: 'Installed', exact: true }).click();
  await expectMcpConnected(mcp, 'BYOK Images', 'Public Countries');
  expect(discoveries).toEqual(expect.arrayContaining([appEndpoint, publicEndpoint]));
  await mcp.getByRole('button', { name: 'Close', exact: true }).click();
  await setExecution('Hosted');
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await composer.fill('Use hosted tools'); await composer.press('Enter');
  await expect(page.getByText('BYOK Hosted reply', { exact: true })).toBeVisible();
});

test('Entra users can rotate and clear grouped MCP credentials after reload, without sharing them across accounts', async ({ page }) => {
  const site = 'http://localhost:15174';
  const title = 'Simplicate fixture';
  const endpoint = `${site}/manual-mcp`;
  const password = 'mcp-entra-fixture-password';
  await page.route(url => url.origin === site && url.pathname === '/src/auth.ts', route => route.fulfill({
    contentType: 'application/javascript', body: `export const readMcpScopes = () => undefined;
    export async function createEntraAuth() {
      const homeAccountId = sessionStorage.getItem('test-account') || 'first-account';
      return { getAccount: () => ({ homeAccountId, environment: 'test', tenantId: 'test', name: 'Test User' }),
        headers: () => ({ Authorization: 'Bearer gateway-fixture-token' }), hasMcpScope: false, sessionVersion: () => 1 };
    }`,
  }));
  await page.route(`${site}/gateway/v0.1/servers**`, route => route.fulfill({ json: { servers: [] } }));
  await page.route(`${site}/entra-mcp-registry-fixture**`, route => route.fulfill({ json: { servers: [{ server: {
    name: 'example.test/simplicate', title, remotes: [{ type: 'streamable-http', url: endpoint, headers: [
      { name: 'Authentication-Key', value: '{api_key}', variables: { api_key: { isSecret: true, isRequired: true } } },
      { name: 'Authentication-Secret', value: '{api_secret}', isSecret: true, isRequired: true },
    ] }],
  } }] } }));
  await page.goto(`${site}/model-context`);
  await page.getByRole('tab', { name: 'Registry', exact: true }).click();
  const install = page.getByRole('button', { name: `Install ${title}`, exact: true });
  await expect(install).toBeDisabled();
  await enableVault(page, password);
  await install.click();
  let editor = page.getByRole('dialog', { name: 'Install MCP server' });
  await editor.getByLabel('api_key', { exact: true }).fill('server-fixture-key-original');
  await editor.getByLabel('api_secret', { exact: true }).fill('server-fixture-secret-original');
  await editor.getByRole('button', { name: 'Install server', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('server-fixture-');

  await page.reload();
  await expect(page.getByText('Credentials needed', { exact: true })).toBeVisible();
  await page.locator('.chat-toolbar').getByRole('button', { name: 'Unlock vault', exact: true }).click();
  const unlock = page.getByRole('dialog', { name: 'Unlock', exact: true });
  await unlock.getByLabel('Password', { exact: true }).fill(password);
  await unlock.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(unlock).toHaveCount(0);
  await expect(page.getByText('Credentials needed', { exact: true })).toHaveCount(0);

  let settings = await showSettings(page, 'API keys');
  let groups = settings.getByRole('region', { name: 'MCP credentials', exact: true });
  await expect(groups.getByRole('listitem')).toHaveCount(1);
  await groups.getByRole('button', { name: `Configure ${title}`, exact: true }).click();
  editor = page.getByRole('dialog', { name: 'Model Context Server', exact: true });
  await expect(editor.getByLabel('api_key', { exact: true })).toHaveValue('server-fixture-key-original');
  await expect(editor.getByLabel('api_secret', { exact: true })).toHaveValue('server-fixture-secret-original');
  await editor.getByLabel('api_key', { exact: true }).fill('server-fixture-key-rotated');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await groups.getByRole('button', { name: `Configure ${title}`, exact: true }).click();
  await expect(editor.getByLabel('api_key', { exact: true })).toHaveValue('server-fixture-key-rotated');
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.evaluate(() => sessionStorage.setItem('test-account', 'second-account'));
  await page.reload();
  await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
  settings = await showSettings(page, 'API keys');
  await expect(settings.getByRole('button', { name: 'Enable', exact: true })).toBeEnabled();
  await expect(settings.getByRole('region', { name: 'MCP credentials', exact: true })).toHaveCount(0);

  await page.evaluate(() => sessionStorage.removeItem('test-account'));
  await page.reload();
  settings = await showSettings(page, 'API keys');
  await settings.getByLabel('Password', { exact: true }).fill(password);
  await settings.getByRole('button', { name: 'Unlock vault', exact: true }).click();
  groups = settings.getByRole('region', { name: 'MCP credentials', exact: true });
  await groups.getByRole('button', { name: `Remove credentials for ${title}`, exact: true }).click();
  await expect(groups.getByText('Credentials needed', { exact: true })).toBeVisible();
  await closeSettings(page);
  await expect(page.getByRole('region', { name: 'Installed', exact: true }).getByText('Credentials needed', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('button', { name: 'Add to message', exact: true }).click();
  const directContext = page.getByRole('menuitem', { name: 'Model Context', exact: true });
  await expect(page.getByRole('menuitem', { name: title, exact: true })).toHaveCount(0);
  await expect(directContext).toHaveAttribute('aria-haspopup', 'menu');
  await directContext.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'More…', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Model Context', exact: true })).toBeVisible();
});

test('Entra app-managed MCP keeps RESTCountries anonymous in Hosted chat and sends an endpoint-bound token only to protected MCP', async ({ page }) => {
  const site = 'http://localhost:15174';
  const base = `${site}/entra-mcp-fixture/`;
  const endpoint = `${base}openai-images`;
  const publicEndpoint = `${base}github-rest-countries`;
  const issuer = `${base}oauth/default`;
  const scope = 'api://fixture-mcp/access_as_user';
  await page.route(url => url.origin === site && url.pathname === '/src/auth.ts', route => route.fulfill({
    contentType: 'application/javascript', body: `export const readMcpScopes = () => undefined;
    export async function createEntraAuth() {
      return {
        getAccount: () => ({ homeAccountId: 'mcp-test-account', environment: 'test', tenantId: 'test', name: 'Test User' }),
        headers: () => ({ Authorization: 'Bearer gateway-fixture-token' }),
        clientId: 'fixture-spa', hasMcpScope: true, sessionVersion: () => 1,
        mcpScopeFor: profile => profile === 'default' ? ${JSON.stringify(scope)} : undefined,
        mcpHeaders: async () => ({ Authorization: 'Bearer entra-fixture-assertion' }),
      };
    }`,
  }));
  await page.route(`${site}/entra-mcp-registry-fixture**`, route => route.fulfill({ json: { servers: [{ server: {
    name: 'test.example.mcp/entra-images', title: 'Entra images', remotes: [{ type: 'streamable-http', url: endpoint }],
    _meta: { 'net.streaik/entra-protected-remotes': [endpoint] },
  } }, { server: { name: 'test.example.mcp/github-rest-countries', title: 'RESTCountries',
    remotes: [{ type: 'streamable-http', url: publicEndpoint }] } }] } }));
  let publicOauthRequests = 0;
  await page.route(`${site}/.well-known/oauth-protected-resource/entra-mcp-fixture/github-rest-countries`, route => {
    publicOauthRequests++;
    return route.abort('failed'); // The browser cannot read missing OAuth metadata (for example, due to CORS).
  });
  await page.route(publicEndpoint, async route => {
    const { method, id } = route.request().postDataJSON();
    expect(await route.request().headerValue('authorization')).toBeNull();
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: method === 'server/discover'
      ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
      : { resultType: 'complete', ttlMs: 0, cacheScope: 'public', tools: [{ name: 'lookup', inputSchema: { type: 'object' } }] } } });
  });
  await page.route(`${site}/.well-known/oauth-protected-resource/entra-mcp-fixture/openai-images`, route => route.fulfill({ json: {
    resource: endpoint, authorization_servers: [issuer], scopes_supported: [scope],
  } }));
  await page.route(`${site}/.well-known/oauth-authorization-server/entra-mcp-fixture/oauth/default`, route => route.fulfill({ json: {
    issuer, token_endpoint: `${issuer}/token`, grant_types_supported: ['urn:ietf:params:oauth:grant-type:token-exchange'],
  } }));
  let exchanges = 0;
  await page.route(`${issuer}/token`, route => {
    exchanges++;
    const fields = new URLSearchParams(route.request().postData() ?? '');
    expect(fields.get('subject_token')).toBe('entra-fixture-assertion');
    expect(fields.get('resource')).toBe(endpoint);
    return route.fulfill({ json: { token_type: 'Bearer', access_token: 'mcp1.hosted_fixture', expires_in: 900,
      issued_token_type: 'urn:ietf:params:oauth:token-type:access_token' } });
  });
  let mcpCalls = 0;
  await page.route(endpoint, async route => {
    mcpCalls++;
    const { method, id } = route.request().postDataJSON();
    if (!await route.request().headerValue('authorization')) return route.fulfill({ status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
    expect(await route.request().headerValue('authorization')).toBe('Bearer mcp1.hosted_fixture');
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: method === 'server/discover'
      ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
      : { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [{ name: 'create', inputSchema: { type: 'object' } }] } } });
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, type: 'language' }] } }));
  let hostedRequests = 0;
  for (const routePath of ['/api/chat', '/v1/responses'] as const) {
    await page.route(`**/gateway${routePath}`, async route => {
      expect(await route.request().headerValue('authorization')).toBe('Bearer gateway-fixture-token');
      const body = route.request().postDataJSON();
      if (routePath === '/api/chat') {
        hostedRequests++;
        const descriptors = body.tools.filter((tool: { name: string }) => tool.name === 'mcp')
          .map((tool: { inputSchema: { mcp: { server_url: string } } }) => tool.inputSchema.mcp);
        expect(descriptors).toHaveLength(hostedRequests);
        const countries = descriptors.find((tool: { server_url: string }) => tool.server_url === publicEndpoint);
        expect(countries).toBeDefined();
        expect(countries).not.toHaveProperty('headers');
        if (hostedRequests === 2) expect(descriptors).toEqual(expect.arrayContaining([
          expect.objectContaining({ server_url: endpoint, headers: { authorization: 'Bearer mcp1.hosted_fixture' } }),
        ]));
      } else {
        const descriptor = body.tools.find((tool: { type: string }) => tool.type === 'mcp');
        expect(descriptor).toMatchObject({ server_url: endpoint, execution: 'server', headers: { authorization: 'Bearer mcp1.hosted_fixture' } });
      }
      expect(JSON.stringify(body.messages ?? body.input)).not.toMatch(/hosted_fixture|entra-fixture-assertion|gateway-fixture-token/);
      return routePath === '/api/chat'
        ? route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse(`Entra hosted reply ${hostedRequests}`, hostedRequests) })
        : route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse(routePath, model, [], 'Entra provider reply') });
    });
  }
  await page.goto(site);
  await chooseChatModel(page);
  const mcp = await openComposerContext(page, 'Model Context');
  await mcp.getByRole('tab', { name: 'Registry', exact: true }).click();
  await mcp.getByRole('button', { name: 'Install Entra images', exact: true }).click();
  await mcp.getByRole('button', { name: 'Install RESTCountries', exact: true }).click();
  await mcp.getByRole('tab', { name: 'Installed', exact: true }).click();
  await mcp.getByRole('switch', { name: 'RESTCountries', exact: true }).check();
  await expectMcpConnected(mcp, 'RESTCountries');
  await mcp.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Add to message', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Model Context', exact: true }).press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'Entra images', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'RESTCountries', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const setExecution = async (mode: string) => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('tab', { name: /^Model Context(?: \(\d+\))?$/ }).click();
    await selectOptionByName(page, settings.getByRole('combobox', { name: 'Execution', exact: true }), mode);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
  };
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await setExecution('Hosted');
  await composer.fill('Find a country'); await composer.press('Enter');
  await expect(page.getByText('Entra hosted reply 1', { exact: true })).toBeVisible();
  expect(exchanges).toBe(0);
  const openMcp = async () => {
    await openComposerContext(page, 'Model Context');
    await mcp.getByRole('tab', { name: 'Installed', exact: true }).click();
  };
  await openMcp();
  await mcp.getByRole('switch', { name: 'Entra images', exact: true }).check();
  await expectMcpConnected(mcp, 'RESTCountries', 'Entra images');
  const browserCalls = mcpCalls;
  await mcp.getByRole('button', { name: 'Close', exact: true }).click();
  await composer.fill('Call hosted image tool'); await composer.press('Enter');
  await expect(page.getByText('Entra hosted reply 2', { exact: true })).toBeVisible();
  await openMcp();
  await mcp.getByRole('switch', { name: 'RESTCountries', exact: true }).uncheck();
  await mcp.getByRole('button', { name: 'Close', exact: true }).click();
  await setExecution('Provider');
  await openRoute(page);
  await page.getByRole('menuitemradio', { name: '/v1/responses', exact: true }).click();
  await composer.fill('Call provider image tool'); await composer.press('Enter');
  await expect(page.getByText('Entra provider reply', { exact: true })).toBeVisible();
  expect(exchanges).toBe(1);
  expect(publicOauthRequests).toBe(0);
  expect(mcpCalls).toBe(browserCalls);
});

for (const path of ['/v1/messages', '/v1/chat/completions'] as const) test(`Chat settings can send Hosted MCP through Gateway ${path}`, async ({ page }) => {
  await mockModels(page);
  await mockMcpCatalog(page, '/native-hosted-mcp-fixture', {
    tools: [{ name: 'lookup', inputSchema: { type: 'object' } }],
    resources: [{ name: 'Manual', uri: 'fixture://native/manual' }],
  });
  let url: string;
  await page.route(`**/gateway${path}`, route => {
    const body = route.request().postDataJSON();
    const wrap = (name: string, value: object) => path === '/v1/messages' ? { name, input_schema: { type: 'object', [name]: value } }
      : { type: 'function', function: { name, parameters: { type: 'object', [name]: value } } };
    expect(body.tools.filter((tool: { name?: string; function?: { name?: string } }) =>
      (tool.name ?? tool.function?.name) !== 'get_current_date_time')).toEqual([
      wrap('mcp', { server_label: 'Native fixture', server_url: url, require_approval: 'never', capabilities: { elicitation: { form: {} } } }),
      wrap('resource_search', {}),
      wrap('resource_read', {}),
    ]);
    return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse(path, model, [], 'Native Hosted MCP reply') });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  url = new URL('/native-hosted-mcp-fixture', page.url()).href;
  const context = await openComposerContext(page, 'Model Context');
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill('Native fixture');
  await editor.getByLabel('URL', { exact: true }).fill(url);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await context.getByRole('switch', { name: 'Native fixture', exact: true }).check();
  await expectMcpConnected(context, 'Native fixture');
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openModelContext = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: /^Model Context(?: \(\d+\))?$/ }).click();
  };
  const execution = settings.getByRole('combobox', { name: 'Execution', exact: true });
  const approval = settings.getByRole('combobox', { name: 'Approval', exact: true });
  await openModelContext();
  await selectOptionByName(page, execution, 'Hosted');
  await expect(approval).toBeEnabled();
  await selectOptionByName(page, approval, 'Never');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: path, exact: true }).click();
  await openModelContext();
  await expect(execution).toHaveText('Hosted');
  await expect(approval).toBeDisabled();
  await expect(approval).toHaveText('Never');
  await expect(settings.getByText('This route cannot resume hosted MCP approvals.', { exact: false })).toHaveCount(0);
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  const readResources = settings.getByRole('region', { name: 'Read resources', exact: true });
  await readResources.getByRole('switch').check();
  await selectOptionByName(page, readResources.getByRole('combobox', { name: 'Execution' }), 'Hosted');
  const resourceSearch = settings.getByRole('region', { name: 'Resource search', exact: true });
  await resourceSearch.getByRole('switch').check();
  await selectOptionByName(page, resourceSearch.getByRole('combobox', { name: 'Execution' }), 'Hosted');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Use hosted resources'); await composer.press('Enter');
  await expect(page.getByText('Native Hosted MCP reply', { exact: true })).toBeVisible();
});

test('chat Model Context opts into Gateway-hosted MCP and preserves per-route approvals', async ({ page }) => {
  await withoutDefaultClock(page);
  const selector = 'openai/search-override';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model, type: 'language' }, { id: selector, name: 'Decision override', type: 'decision' },
  ] } }));
  const methods: string[] = [];
  await page.route('**/mcp-chat-context-fixture', route => {
    const { id, method } = route.request().postDataJSON();
    const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    methods.push(method);
    if (method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { tools: {}, resources: {} } });
    const complete = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
    if (method === 'resources/list') return reply({ ...complete, resources: [{ name: 'Manual', uri: 'fixture://inventory/manual' }] });
    if (method === 'resources/templates/list') return reply({ ...complete, resourceTemplates: [] });
    expect(method).toBe('tools/list');
    return reply({ ...complete, tools: [
      { name: 'lookup', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } },
      { name: 'update', inputSchema: { type: 'object' } },
    ] });
  });
  const requests: { tools?: { name: string; defer_loading?: boolean }[]; id?: string; messages: unknown }[] = [];
  const responsesRequests: { tools: { type: string; name: string }[]; input: { type?: string; id?: string }[]; streaik_mcp_approvals?: unknown; streaik_mcp_history?: unknown }[] = [];
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    const turn = requests.length;
    const events = [
      { type: 'start', messageId: 'hosted-inventory-reply' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId: 'hosted-approval', toolName: 'streaik_hosted_mcp_approval', input: { item: 'abc' },
        providerExecuted: true, dynamic: true },
      { type: 'tool-approval-request', toolCallId: 'hosted-approval', approvalId: 'hosted-approval', approvalDescriptor: { server: 'Inventory fixture', name: 'lookup' } },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ];
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: turn === 3 ? events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' : sse(`MCP reply ${turn}`, turn) });
  });
  const nativeApproval = { type: 'mcp_approval_request', id: 'mcpr_inventory', name: 'lookup', server_label: 'Inventory fixture', arguments: '{"item":"xyz"}' };
  const nativeResult = { type: 'mcp_call', id: 'mcp_streaik_inventory', name: 'lookup', server_label: 'Inventory fixture', arguments: '{"item":"xyz"}',
    approval_request_id: nativeApproval.id, status: 'completed', output: '{"content":[{"type":"text","text":"Found"}]}' };
  const hostedActivity = { name: 'search_resources', callId: 'hosted-resource-fixture', input: { server_label: 'Inventory fixture', query: 'widget' } };
  await page.route('**/gateway/v1/responses', route => {
    expect(route.request().headers()['x-streaik-hosted-tool-activity']).toBe('1');
    responsesRequests.push(route.request().postDataJSON());
    const stage = responsesRequests.length;
    const item = stage === 1 ? nativeApproval : nativeResult;
    let body = nativeToolSse('/v1/responses', model, [], stage === 1 ? '' : stage === 2 ? 'Responses hosted reply' : 'Responses follow-up');
    if (stage <= 2) body = body.split('\n').flatMap(line => {
      if (!line.startsWith('data: {')) return [line];
      const frame = JSON.parse(line.slice(6));
      if (frame.type !== 'response.completed') return [line];
      frame.response.output = [...(frame.response.output ?? []), item];
      if (stage === 1) frame.response.metadata = { streaik_mcp_approvals: { [nativeApproval.id]: 'gateway-proof' } };
      else frame.response.metadata = { streaik_mcp_history: { [nativeResult.id]: 'gateway-history-receipt' } };
      return [`data: ${JSON.stringify({ type: 'response.output_item.added', sequence_number: 97, output_index: 1, item })}`, '',
        `data: ${JSON.stringify({ type: 'response.output_item.done', sequence_number: 98, output_index: 1, item })}`, '', `data: ${JSON.stringify(frame)}`];
    }).join('\n');
    if (stage === 2) {
      const type = 'streaik.hosted_tool_activity';
      body = [hostedActivity, { ...hostedActivity, output: { resources: [] } }]
        .map(activity => `event: ${type}\ndata: ${JSON.stringify({ type, activity })}\n\n`).join('') + body;
    }
    return route.fulfill({ contentType: 'text/event-stream', body });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const endpoint = new URL('/mcp-chat-context-fixture', page.url()).href;
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openSettings = () => page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const closeSettingsDialog = () => settings.getByRole('button', { name: 'Close', exact: true }).click();
  const tab = settings.getByRole('tab', { name: /^Model Context(?: \(\d+\))?$/ });
  const panel = settings.getByRole('tabpanel', { name: /^Model Context(?: \(\d+\))?$/ });
  const execution = panel.getByRole('combobox', { name: 'Execution', exact: true });
  const approval = panel.getByRole('combobox', { name: 'Approval', exact: true });
  const allowed = panel.getByRole('button', { name: 'Allowed', exact: true });
  const contextMethod = panel.getByRole('button', { name: 'Method', exact: true });
  const contextSearch = panel.getByRole('switch', { name: 'Search', exact: true });
  const readOnly = panel.getByRole('switch', { name: 'Read-only', exact: true });
  const toolsTab = settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ });
  const hostedLabel = /^Hosted(?: \(\d+\))?$/;
  const toolsPanel = settings.getByRole('tabpanel', { name: hostedLabel });
  const toolCard = toolsPanel.getByRole('region', { name: 'Tool search', exact: true });
  const readCard = toolsPanel.getByRole('region', { name: 'Read resources', exact: true });
  const resourceCard = toolsPanel.getByRole('region', { name: 'Resource search', exact: true });
  const toolSearch = toolCard.getByRole('switch');
  const searchExecution = (card: Locator) => card.getByRole('combobox', { name: 'Execution', exact: true });
  const searchModel = (card: Locator) => card.getByRole('button', { name: 'Model', exact: true });
  const configTab = settings.getByRole('tab', { name: 'Configuration', exact: true });
  const configuration = settings.getByRole('tabpanel', { name: 'Configuration', exact: true });
  const methodLabel = 'Method for Inventory fixture';
  const callers = configuration.getByRole('button', { name: methodLabel, exact: true });
  const serverSearch = configuration.getByRole('switch', { name: 'Search for Inventory fixture', exact: true });
  const chartSearch = settings.getByRole('switch', { name: 'Search for local_chart_instructions', exact: true });
  const bulkSearch = settings.getByRole('switch', { name: 'Search for All tools', exact: true });
  const openContext = async () => { await openSettings(); await tab.click(); };
  await openSettings();
  await expect(tab).toHaveCount(0);
  await closeSettingsDialog();
  const context = await openComposerContext(page, 'Model Context');
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill('Inventory fixture');
  await editor.getByLabel('URL', { exact: true }).fill(endpoint);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await context.getByRole('switch', { name: 'Inventory fixture', exact: true }).check();
  await expectMcpConnected(context, 'Inventory fixture');
  expect(methods).toEqual(['server/discover', 'tools/list']);
  await context.getByRole('button', { name: 'Close', exact: true }).click();

  await openContext();
  await expect(panel.getByRole('heading')).toHaveText(['Inventory fixture']);
  await expect(allowed).toBeVisible();
  await expect(execution).toHaveText('Default');
  await expect(approval).toBeDisabled();
  await expect(contextMethod).toHaveCount(0);
  await expect(contextSearch).toHaveCount(0);
  await expect(panel.getByRole('switch', { name: /^(Tool|Resource) search$/ })).toHaveCount(0);
  await toolsTab.click();
  await expect(toolsPanel.getByRole('heading', { level: 3 })).toHaveText(['Date time', 'Wait', 'Tool search', 'Read resources', 'Resource search', 'Skill Discovery']);
  await expect(readCard.getByRole('switch')).not.toBeChecked();
  await readCard.getByRole('switch').check();
  await expect(searchExecution(readCard)).toHaveText('Client');
  await expect(searchExecution(resourceCard)).toHaveCount(0);
  await resourceCard.getByRole('switch').check();
  await expect(searchExecution(resourceCard)).toHaveText('Client');
  await expect(searchModel(resourceCard)).toHaveText('Default');
  const [executionBox, modelBox] = await Promise.all([searchExecution(resourceCard).boundingBox(), searchModel(resourceCard).boundingBox()]);
  expect(modelBox!.x).toBeGreaterThan(executionBox!.x + executionBox!.width);
  await selectOptionByName(page, searchExecution(resourceCard), 'Hosted');
  await tab.click();
  await expect(execution).toHaveText('Default');
  await closeSettingsDialog();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const submit = async (text: string, reply: string) => {
    await composer.fill(text); await composer.press('Enter');
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
  };
  await submit('Use default execution', 'MCP reply 1');
  expect(requests[0].tools?.map(({ name }) => name)).toEqual([expect.stringMatching(/_lookup$/), expect.stringMatching(/_update$/), 'read_resource']);
  await openContext();
  await readOnly.check();
  await closeSettingsDialog();
  await submit('Use read-only in the browser', 'MCP reply 2');
  expect(requests[1].tools?.map(({ name }) => name)).toEqual([expect.stringMatching(/_lookup$/), 'read_resource']);

  await openContext();
  await selectOptionByName(page, execution, 'Hosted');
  await expect(panel.getByRole('heading', { name: 'Policy', exact: true })).toHaveCount(0);
  await expect(readOnly).toBeChecked();
  await expect(panel.getByText('Select Always to review hosted tool results before sharing them with the model.')).toHaveCount(0);
  await expect(contextMethod).toHaveCount(0);
  await expect(contextSearch).toHaveCount(0);
  await expect(panel.getByRole('switch', { name: 'Namespace', exact: true })).toHaveCount(0);
  await selectOptionByName(page, approval, 'Always');
  await selectOptionByName(page, allowed, 'lookup');
  await page.keyboard.press('Escape');
  await toolsTab.click();
  await selectOptionByName(page, searchExecution(readCard), 'Hosted');
  await configTab.click();
  await expect(callers).toBeVisible();
  await expect(serverSearch).not.toBeChecked();
  await expect(configuration.getByRole('button', { name: 'Method for Resource search', exact: true })).toBeVisible();
  await callers.click();
  const method = configuration.getByRole('listbox', { name: methodLabel, exact: true });
  await expect(method.getByRole('option')).toHaveText(['Direct', 'Code']);
  await expect(method.getByRole('searchbox')).toHaveCount(0);
  await method.getByRole('option', { name: 'Direct', exact: true }).click();
  await page.keyboard.press('Escape');
  await toolsTab.click();
  await toolSearch.check();
  await expect(searchExecution(toolCard)).toHaveText('Client');
  await expect(searchModel(toolCard)).toHaveText('Default');
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('tabpanel', { name: 'Local', exact: true }).getByRole('switch', { name: 'Charts', exact: true }).check();
  await tab.click();
  await expect(panel.getByRole('switch', { name: /^(Tool|Resource) search$/ })).toHaveCount(0);
  await configTab.click();
  await expect(serverSearch).toBeEnabled();
  await serverSearch.check();
  await chartSearch.check();
  await toolsTab.click();
  await settings.getByRole('tab', { name: hostedLabel }).click();
  await selectOptionByName(page, searchExecution(toolCard), 'Hosted');
  await selectOptionByName(page, searchModel(toolCard), 'Decision override');
  await expect(toolSearch).toBeChecked();
  await configTab.click();
  await expect(serverSearch).toBeChecked();
  await expect(chartSearch).toBeEnabled();
  await expect(chartSearch).toBeChecked();
  await expect(bulkSearch).toBeEnabled();
  await closeSettingsDialog();
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const requestContext = page.getByRole('dialog', { name: 'Context', exact: true });
  await requestContext.getByRole('tab', { name: 'Tools (4)', exact: true }).click();
  const contextTools = requestContext.getByRole('tabpanel', { name: 'Tools (4)', exact: true });
  const mcpCard = contextTools.locator('section').filter({ has: page.getByRole('heading', { name: 'Inventory fixture', exact: true }) });
  await expect(contextTools.getByRole('heading')).toHaveText(['local_chart_instructions', 'Inventory fixture', 'Tool search', 'Resource search']);
  await mcpCard.getByText('Tool contract', { exact: true }).click();
  await mcpCard.getByRole('button', { name: 'Expand all' }).click();
  await expect(mcpCard.getByRole('tree', { name: 'JSON' })).toContainText('allowed_tools');
  await expect(mcpCard.getByRole('tree', { name: 'JSON' })).toContainText(endpoint);
  await expect(mcpCard.getByRole('tree', { name: 'JSON' })).not.toContainText('headers');
  await requestContext.getByRole('button', { name: 'Close', exact: true }).click();
  await composer.fill('Use hosted execution'); await composer.press('Enter');
  const review = page.getByRole('dialog', { name: 'Tool', exact: true });
  await expect(review).toContainText('abc');
  expect(requests).toHaveLength(3);
  const descriptor = { server_label: 'Inventory fixture', server_url: endpoint, allowed_tools: { read_only: true, tool_names: ['lookup'] }, allowed_callers: ['direct'],
    capabilities: { elicitation: { form: {} } } };
  const searches = [{ type: 'tool_search', model: selector }, { type: 'resource_search' }, { type: 'resource_read' }];
  const expectedTools = [expect.objectContaining({ name: 'local_chart_instructions', defer_loading: true }),
    { name: 'mcp', inputSchema: { type: 'object', mcp: { ...descriptor, defer_loading: true, require_approval: 'always' } } },
    ...searches.map(({ type: name, ...options }) => ({ name, inputSchema: { type: 'object', [name]: options } }))];
  expect(requests[2].tools).toEqual(expectedTools);
  expect(requests[2].id).toBeTruthy();
  await review.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('MCP reply 4', { exact: true })).toBeVisible();
  expect(requests[3].tools).toEqual(expectedTools);
  expect(requests[3].id).toBe(requests[2].id);
  expect(JSON.stringify(requests[3].messages)).toContain('"state":"approval-responded"');
  expect(JSON.stringify(requests[3].messages)).toContain('"approved":true');
  expect(JSON.stringify(requests[3].messages)).not.toContain('"output":');

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/responses', exact: true }).click();
  await composer.fill('Use hosted Responses with approval'); await composer.press('Enter');
  const run = page.getByRole('dialog', { name: 'Tool', exact: true });
  await expect(run).toBeVisible();
  await expect(run.getByRole('tab', { name: 'Input' })).toBeVisible();
  await expect(run.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  await expect(run.getByRole('button', { name: 'Decline', exact: true })).toBeVisible();
  expect(responsesRequests).toHaveLength(1);
  await run.getByRole('button', { name: 'Approve', exact: true }).click();
  const hostedReply = page.getByRole('article', { name: 'Assistant' }).filter({ hasText: 'Responses hosted reply' });
  await expect(hostedReply).toBeVisible();
  const hostedActivities = hostedReply.getByRole('region', { name: 'Assistant activity' });
  await hostedActivities.getByRole('button', { name: 'Previous activity' }).click();
  await expect(hostedActivities.getByText(hostedActivity.name, { exact: true })).toBeVisible();
  expect(responsesRequests[1].input).toEqual(expect.arrayContaining([nativeApproval,
    { type: 'mcp_approval_response', approval_request_id: nativeApproval.id, approve: true }]));
  expect(responsesRequests[1].streaik_mcp_approvals).toEqual({ [nativeApproval.id]: 'gateway-proof' });
  await openContext();
  await expect(readOnly).toBeChecked();
  await selectOptionByName(page, approval, 'Never');
  await configTab.click();
  await serverSearch.uncheck();
  await toolsTab.click();
  await expect(toolSearch).toBeChecked();
  await expect(searchModel(toolCard)).toHaveText('Decision override');
  await selectOptionByName(page, searchModel(toolCard), 'Default');
  await expect(searchModel(toolCard)).toHaveText('Default');
  await closeSettingsDialog();
  await submit('Use hosted Responses with no approval', 'Responses follow-up');
  expect(responsesRequests[2].tools).toEqual([expect.objectContaining({ type: 'function', name: 'local_chart_instructions' }),
    { type: 'mcp', name: 'mcp', ...descriptor, defer_loading: false, require_approval: 'never' },
    ...searches.map(({ type }) => ({ type, name: type }))]);
  expect(responsesRequests[2].tools.find(tool => tool.name === 'local_chart_instructions')).toMatchObject({ defer_loading: true });
  expect(responsesRequests[2].input).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'mcp_call', id: nativeResult.id })]));
  expect(responsesRequests[2].streaik_mcp_history).toEqual({ [nativeResult.id]: 'gateway-history-receipt' });
  expect(responsesRequests[2].input.some(item => item.type?.startsWith('mcp_approval_'))).toBe(false);
  expect(JSON.stringify(responsesRequests[2].input)).not.toContain(hostedActivity.callId);
  expect(methods).toEqual(['server/discover', 'tools/list', 'server/discover', 'resources/list', 'resources/templates/list']);

  await openContext();
  await selectOptionByName(page, execution, 'Client');
  await expect(readOnly).toBeEnabled();
  await expect(readOnly).toBeChecked();
  await expect(approval).toBeDisabled();
  await expect(panel.getByRole('switch', { name: /^(Tool|Resource) search$/ })).toHaveCount(0);
  await configTab.click();
  await expect(callers).toHaveCount(0);
  await expect(serverSearch).toHaveCount(0);
  await expect(chartSearch).toBeEnabled();
  await expect(chartSearch).toBeChecked();
  await toolsTab.click();
  await expect(toolSearch).toBeEnabled();
  await expect(searchExecution(toolCard)).toHaveText('Hosted');
  await tab.click();
  await panel.getByRole('combobox', { name: 'Execution', exact: true }).click();
  await page.getByRole('option', { name: 'Default', exact: true }).click();
  const preferences = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage)
    .find(key => key.startsWith('streaik-chat-preferences:'))!)!));
  expect(preferences.modelContext).not.toHaveProperty('execution');
  expect(preferences.modelContext.servers[endpoint]).toMatchObject({ allowedCallers: ['direct'], deferLoading: false });
  expect(preferences.search.toolSearch).toEqual({ enabled: true, execution: 'hosted' });
  await closeSettingsDialog();
  await page.getByRole('button', { name: 'Remove Inventory fixture', exact: true }).click();
  await openSettings();
  await tab.click();
  await expect(execution).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Inventory fixture', exact: true })).toHaveCount(0);
});

test('mixed Model Context keeps both execution paths in one turn and bulk edits only attachments', async ({ page }) => {
  const paths = ['/mixed-mcp-client', '/mixed-mcp-hosted', '/mixed-mcp-later'];
  const names = ['Device fixture', 'Hosted fixture', 'Later fixture'];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }] } }));
  const requests: { tools: { name: string; inputSchema?: { mcp?: object } }[] }[] = [];
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Mixed turn completed', 1) });
  });
  for (const [index, path] of paths.entries()) await mockMcpCatalog(page, path, {
    tools: [{ name: `lookup_${index}`, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  let picker = await openInstalledMcp(page);
  await connectMcpFixture(page, picker, names[0], paths[0]);
  await connectMcpFixture(page, picker, names[1], paths[1]);
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const open = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: /^Model Context \(\d+\)$/ }).click();
  };
  const close = () => settings.getByRole('button', { name: 'Close', exact: true }).click();
  const card = (name: string) => settings.locator('.mcp-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const execution = (within: Locator) => within.getByRole('combobox', { name: 'Execution', exact: true });
  const all = settings.getByRole('region', { name: 'All Model Context' });
  await open();
  const hosted = card(names[1]);
  await expect(hosted.getByRole('switch', { name: 'Elicitation', exact: true })).toBeChecked();
  await selectOptionByName(page, execution(hosted), 'Hosted');
  await hosted.getByRole('switch', { name: 'Elicitation', exact: true }).uncheck();
  await expect(execution(all)).toHaveText('Mixed');
  await expect(all.getByRole('switch')).toHaveCount(0);
  await close();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Use both servers'); await composer.press('Enter');
  await expect(page.getByText('Mixed turn completed', { exact: true })).toBeVisible();
  expect(requests[0].tools.filter(tool => tool.name.endsWith('lookup_0'))).toHaveLength(1);
  expect(requests[0].tools.filter(tool => tool.name.endsWith('lookup_1'))).toHaveLength(0);
  const descriptors = requests[0].tools.filter(tool => tool.name === 'mcp').map(tool => tool.inputSchema?.mcp);
  expect(descriptors).toEqual([expect.objectContaining({ server_url: new URL(paths[1], page.url()).href })]);
  expect(descriptors[0]).not.toHaveProperty('capabilities');

  await open();
  await selectOptionByName(page, execution(all), 'Hosted');
  await expect(execution(card(names[0]))).toHaveText('Hosted');
  await expect(hosted.getByRole('switch', { name: 'Elicitation', exact: true })).not.toBeChecked();
  await close();
  picker = await openInstalledMcp(page);
  await connectMcpFixture(page, picker, names[2], paths[2]);
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await open();
  await expect(execution(card(names[2]))).toHaveText('Default');
  await expect(execution(all)).toHaveText('Mixed');
});

for (const execution of ['Client', 'Hosted'] as const) test(`${execution} Tool search stays explicitly enabled when its MCP catalog is disconnected`, async ({ page }) => {
  await mockModels(page);
  await mockMcpCatalog(page, '/mcp-search-empty');
  await mockMcpCatalog(page, '/mcp-search-tools', { tools: [{ name: 'lookup', inputSchema: { type: 'object' } }] });
  await mockMcpCatalog(page, '/mcp-search-resources', { resourceTemplates: [{ name: 'Manual', uriTemplate: 'fixture://manual/{id}' }] });
  const requests: string[][] = [];
  await page.route('**/gateway/api/chat', route => {
    requests.push((route.request().postDataJSON().tools ?? []).map(({ name }: { name: string }) => name));
    return route.fulfill({ contentType: 'text/event-stream', body: sse(`Search reply ${requests.length}`, requests.length) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const searchCard = (name: string) => settings.getByRole('region', { name, exact: true });
  const readCard = searchCard('Read resources');
  const resourceToggle = searchCard('Resource search').getByRole('switch');
  const toolToggle = searchCard('Tool search').getByRole('switch');
  const remove = (name: string) => page.getByRole('button', { name: `Remove ${name}`, exact: true });
  const close = (dialog: Locator) => dialog.getByRole('button', { name: 'Close', exact: true }).click();
  const openTools = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  };
  let context = await openInstalledMcp(page);
  await connectMcpFixture(page, context, 'Empty catalogs', '/mcp-search-empty');
  await close(context);
  await openTools();
  await expect(toolToggle).toBeEnabled();
  await expect(resourceToggle).toBeDisabled();
  await close(settings);

  context = await openInstalledMcp(page);
  await connectMcpFixture(page, context, 'Tool catalog', '/mcp-search-tools');
  await close(context);
  await openTools();
  await expect(toolToggle).toBeEnabled();
  await expect(resourceToggle).toBeDisabled();
  await close(settings);

  context = await openInstalledMcp(page);
  await connectMcpFixture(page, context, 'Resource catalog', '/mcp-search-resources');
  await close(context);
  await openTools();
  if (execution === 'Hosted') {
    await settings.getByRole('tab', { name: /^Model Context(?: \(\d+\))?$/ }).click();
    await selectOptionByName(page, settings.getByRole('region', { name: 'All Model Context' })
      .getByRole('combobox', { name: 'Execution', exact: true }), 'Hosted');
    await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  }
  await readCard.getByRole('switch').check();
  if (execution === 'Hosted') await selectOptionByName(page, readCard.getByRole('combobox', { name: 'Execution' }), 'Hosted');
  for (const name of ['Tool search', 'Resource search']) {
    await searchCard(name).getByRole('switch').check();
    if (execution === 'Hosted') await selectOptionByName(page, searchCard(name).getByRole('combobox', { name: 'Execution' }), 'Hosted');
  }
  await close(settings);
  await expect(remove('Tool search')).toBeVisible();
  await expect(remove('Resource search')).toBeVisible();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Search with both catalogs'); await composer.press('Enter');
  await expect(page.getByText('Search reply 1', { exact: true })).toBeVisible();
  expect(requests[0]).toEqual(expect.arrayContaining(execution === 'Client'
    ? ['client_tool_search', 'client_resource_search', 'read_resource'] : ['tool_search', 'resource_search', 'resource_read']));

  await remove('Tool search').click();
  await expect(remove('Tool search')).toHaveCount(0);
  await expect(remove('Resource search')).toBeVisible();
  await remove('Resource search').click();
  await expect(remove('Resource search')).toHaveCount(0);
  await openTools();
  for (const name of ['Tool search', 'Resource search']) {
    const toggle = searchCard(name).getByRole('switch');
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(searchCard(name).getByRole('combobox', { name: 'Execution' })).toHaveText(execution);
  }
  await close(settings);

  // Hosted mode only has server descriptors, so any remaining server could provide resources.
  if (execution === 'Hosted') await remove('Empty catalogs').click();
  await remove('Tool catalog').click();
  await remove('Resource catalog').click();
  await expect(remove('Resource search')).toHaveCount(0);
  await expect(remove('Tool search')).toBeVisible();
  await openTools();
  await expect(resourceToggle).toBeDisabled();
  await expect(resourceToggle).not.toBeChecked();
  await expect(toolToggle).toBeEnabled();
  await expect(toolToggle).toBeChecked();
  await close(settings);
  await composer.fill('Send without matching catalogs'); await composer.press('Enter');
  await expect(page.getByText('Search reply 2', { exact: true })).toBeVisible();
  expect(requests[1].filter(name => /(?:_search|read_resource)$/.test(name))).toEqual([execution === 'Client' ? 'client_tool_search' : 'tool_search']);

  context = await openInstalledMcp(page);
  const resourceServer = context.getByRole('switch', { name: 'Resource catalog', exact: true });
  await resourceServer.check();
  if (execution === 'Client') await expectMcpConnected(context, 'Resource catalog');
  else await expect(resourceServer).toBeChecked();
  await close(context);
  await openTools();
  await expect(resourceToggle).toBeEnabled();
  await expect(resourceToggle).not.toBeChecked();
  await expect(toolToggle).toBeChecked();
});

test('chat charts preview with the plugin off and follow the active theme', async ({ page }) => {
  test.setTimeout(60_000); // First use of each theme can trigger Vite dependency optimization.
  await mockModels(page);
  const requests: { tools?: { name: string }[]; messages: { parts: { output?: unknown }[] }[] }[] = [];
  const htmlChartModule = /\/HtmlChart\.tsx(?:\?|$)/;
  let htmlChartRequests = 0;
  let materialChartRequests = 0;
  page.on('request', request => {
    if (htmlChartModule.test(request.url())) htmlChartRequests++;
    if (/\/MaterialChart\.tsx(?:\?|$)/.test(request.url())) materialChartRequests++;
  });
  const toolName = 'local_chart_instructions';
  const charts = ['bar', 'line', 'doughnut'].map(type => ({
    type, title: `Sample ${type}`, labels: ['Jan', 'Feb', 'Mar'], series: [
      { name: 'Requests', values: [14, 20, 9] },
      ...(type === 'doughnut' ? [] : [{ name: 'Retries', values: [2, 1, 3] }]),
    ],
  }));
  const fence = (text: string, language = 'chart') => `\`\`\`${language}\n${text}\n\`\`\``;
  const openFence = '```chart\n' + JSON.stringify({ ...charts[0], title: 'Unclosed chart' });
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    const turn = requests.length;
    const body = turn === 1 ? sse([
      ...charts.map(chart => fence(JSON.stringify(chart))), fence('{"type":"unknown"}'), fence('const value = 1;', 'js'), openFence,
    ].join('\n\n'), turn) : turn === 2 ? [
      { type: 'start', messageId: 'chart-tool-reply' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId: 'chart-tool', toolName, input: {}, dynamic: true },
      { type: 'tool-approval-request', toolCallId: 'chart-tool', approvalId: 'chart-review', signature: 'fixture-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
      : sse('Chart instructions received.', turn).replace(/^data: [^\n]+\n\n/, '');
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openTools = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
    await settings.getByRole('tab', { name: /^Local(?: \(\d+\))?$/ }).click();
  };
  await openTools();
  await expect(settings.getByRole('switch', { name: 'Charts', exact: true })).not.toBeChecked();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (text: string) => { await composer.fill(text); await composer.press('Enter'); };
  await send('Show chart samples');
  const figure = (type: string) => page.getByRole('figure', { name: `Sample ${type}`, exact: true });
  for (const { type } of charts) await expect(figure(type).locator('.recharts-surface').first()).toBeVisible();
  expect(requests[0].tools ?? []).toEqual([]);
  await expect(page.locator('pre .language-chart')).toHaveCount(2);
  await expect(page.locator('pre .language-chart').last()).toContainText('Unclosed chart');
  await expect(page.locator('pre .language-js')).toHaveText('const value = 1;\n');

  const block = page.locator('.chat-chart-block').first();
  await expect(block.getByRole('tab', { name: 'Chart', selected: true })).toBeVisible();
  await block.getByRole('tab', { name: 'Code', exact: true }).click();
  await expect(block.getByRole('tabpanel', { name: 'Code', exact: true }).locator('pre')).toContainText(JSON.stringify(charts[0]));
  await block.getByRole('tab', { name: 'Chart', exact: true }).click();
  await block.getByText('Chart data', { exact: true }).click();
  await expect(block.getByRole('row', { name: 'Jan 14 2', exact: true })).toBeVisible();

  for (const [theme, plot] of [['fluent', '.streaik-fluent-chart svg'], ['bootstrap', 'canvas'],
    ['material', '.streaik-material-chart .MuiChartsSvgLayer-root'], ['html', 'canvas']]) {
    const dialog = await showSettings(page, 'Theme');
    await selectTheme(page, dialog.getByRole('combobox', { name: 'Theme', exact: true }), theme);
    await closeSettings(page);
    for (const { type } of charts) {
      await expect(figure(type).locator(plot).first(), `${theme} ${type} plot`).toBeVisible({ timeout: 15_000 });
    }
    if (theme !== 'html') expect(htmlChartRequests).toBe(0);
    if (theme === 'material') {
      expect(materialChartRequests).toBeGreaterThan(0);
      await block.getByText('Chart data', { exact: true }).click();
      await expect(block.getByRole('row', { name: 'Jan 14 2', exact: true })).toBeVisible();
      await page.setViewportSize({ width: 375, height: 720 });
      await expect.poll(async () => {
        const bounds = await figure('bar').locator(plot).first().boundingBox();
        return bounds && bounds.width > 0 && bounds.x + bounds.width <= 376;
      }).toBe(true);
      await page.setViewportSize({ width: 1280, height: 720 });
    } else if (theme !== 'html') expect(materialChartRequests).toBe(0);
  }

  const htmlPlugin = settings.getByRole('checkbox', { name: 'Charts', exact: true });
  await openTools(); await htmlPlugin.check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await send('Get the chart format');
  const review = page.getByRole('dialog', { name: 'Tool', exact: true });
  await review.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Chart instructions received.', { exact: true })).toBeVisible();
  expect(requests[1].tools?.map(tool => tool.name)).toEqual([toolName]);
  expect(requests[2].messages.flatMap(message => message.parts).find(part => part.output)).toMatchObject({
    output: { structuredContent: { example: expect.stringContaining('```chart') } },
  });

  await openTools(); await htmlPlugin.uncheck();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  for (const { type } of charts) await expect(figure(type).locator('canvas')).toBeVisible();

  // A failed lazy renderer must not hide the underlying data or the source.
  await page.route(htmlChartModule, route => route.abort());
  await page.reload();
  await expect(figure('bar').getByRole('row', { name: 'Jan 14 2', exact: true })).toBeVisible();
  await block.getByRole('tab', { name: 'Code', exact: true }).click();
  await expect(block.locator('pre')).toContainText(JSON.stringify(charts[0]));
});

test('chat previews CSV independently of the local instructions tool switch', async ({ page }) => {
  await mockModels(page);
  const requests: { tools?: { name: string }[]; messages: { parts: { output?: unknown }[] }[] }[] = [];
  const toolName = 'local_csv_instructions';
  const csv = 'Name,ID,Note\nMila,001,"Tea, not coffee"\nYusuf,002,"Said ""hello"""';
  const otherCsv = 'City,Note\nZürich,"Line 1\nLine 2"';
  const quoted = ['~~~csv', ...otherCsv.split('\n'), '~~~'].map(line => `> ${line}`).join('\n');
  const response = ['```csv\n' + csv + '\n```', quoted, '```js\nconst value = 1;\n```', '```csv\nName,ID\nUnfinished,003'].join('\n\n');
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    const turn = requests.length;
    const body = turn === 1 ? sse(response, turn) : turn === 2 ? [
      { type: 'start', messageId: 'csv-tool-reply' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId: 'csv-tool', toolName, input: {}, dynamic: true },
      { type: 'tool-approval-request', toolCallId: 'csv-tool', approvalId: 'csv-review', signature: 'fixture-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
      : sse('CSV instructions received.', turn).replace(/^data: [^\n]+\n\n/, '');
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openTools = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
    await settings.getByRole('tab', { name: /^Local(?: \(\d+\))?$/ }).click();
  };
  const plugin = settings.getByRole('switch', { name: 'CSV', exact: true });
  const closeTools = () => settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (text: string) => { await composer.fill(text); await composer.press('Enter'); };

  await openTools(); await expect(plugin).not.toBeChecked(); await closeTools();
  await send('Show sample CSV');
  const blocks = page.locator('.chat-csv-block');
  await expect(blocks).toHaveCount(2);
  const block = blocks.first();
  const table = block.getByRole('table', { name: 'data.csv', exact: true });
  await expect(block.getByRole('tab', { name: 'CSV', selected: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: '001', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Tea, not coffee', exact: true })).toBeVisible();
  await expect(blocks.last().getByRole('table', { name: 'data-2.csv', exact: true }).getByRole('cell', { name: 'Zürich' })).toBeVisible();
  expect(requests[0].tools ?? []).toEqual([]);
  await expect(page.locator('pre .language-csv')).toHaveText('Name,ID\nUnfinished,003\n');
  await expect(page.locator('pre .language-js')).toHaveText('const value = 1;\n');
  await block.getByRole('searchbox', { name: 'Search CSV' }).fill('Yusuf');
  await expect(table.getByRole('cell', { name: 'Mila', exact: true })).toHaveCount(0);
  await expect(table.getByRole('cell', { name: 'Said "hello"', exact: true })).toBeVisible();
  await block.getByRole('tab', { name: 'CSV', selected: true }).press('ArrowRight');
  await expect(block.getByRole('tab', { name: 'Code', selected: true })).toBeFocused();
  await expect(block.getByRole('tabpanel', { name: 'Code', exact: true }).locator('pre')).toHaveText(csv + '\n');
  await block.getByRole('tab', { name: 'CSV', exact: true }).click();
  await expect(table).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
  const reply = page.getByRole('article', { name: 'Assistant', exact: true });
  const attachments = reply.getByRole('button', { name: 'Attachments', exact: true });
  const menu = page.getByRole('menu', { name: 'Attachments', exact: true });
  for (const [name, source] of [['data.csv', csv], ['data-2.csv', otherCsv]]) {
    await attachments.click();
    await expect(menu.getByRole('menuitem')).toHaveText(['data.csv', 'data-2.csv']);
    const download = page.waitForEvent('download');
    await menu.getByRole('menuitem', { name: `Download ${name}`, exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(name);
    expect(readFileSync(await file.path(), 'utf8')).toBe(`${source}\n`);
  }

  await openTools(); await plugin.check(); await closeTools();
  await send('Get the CSV format');
  await page.getByRole('dialog', { name: 'Tool', exact: true })
    .getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('CSV instructions received.', { exact: true })).toBeVisible();
  expect(requests[1].tools?.map(tool => tool.name)).toEqual([toolName]);
  expect(requests[2].messages.flatMap(message => message.parts).find(part => part.output)).toMatchObject({
    output: { structuredContent: { example: expect.stringContaining('```csv') } },
  });

  await openTools(); await plugin.uncheck(); await closeTools();
  const theme = await showSettings(page, 'Theme');
  await selectTheme(page, theme.getByRole('combobox', { name: 'Theme', exact: true }), 'html');
  await closeSettings(page);
  await page.reload();
  await expect(block.locator('table.ui-csv-html')).toBeVisible();
});

test('global Chat preferences persist and control badges and context independently from conversation cost', async ({ page }) => {
  let count = 0;
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, context_window: 2000, max_tokens: 256 }] } }));
  await page.route('**/gateway/api/chat', route => {
    count++;
    const usage = { promptTokens: 2000, completionTokens: 34, totalTokens: 2034 };
    const messageMetadata = { model, usage, providerMetadata: { gateway: { cost: count === 1 ? 0 : 0.125, ttft: 1.25, tps: 25 } } };
    const body = sse(`Usage reply ${count}`, count).replace(JSON.stringify({ model }), JSON.stringify(messageMetadata));
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }, body });
  });
  await page.goto('/');
  const settings = await showSettings(page);
  await addKey(page);
  await settings.getByRole('tab', { name: 'Chat', exact: true }).click();
  const panel = settings.getByRole('tabpanel', { name: 'Chat', exact: true });
  const toggle = (name: string) => panel.getByRole('switch', { name, exact: true });
  await expect(panel.getByRole('heading')).toHaveText(['Input', 'Output', 'Tool output']);
  await expect(panel.getByRole('switch')).toHaveCount(12);
  for (const name of ['Dictate', 'Show context size', 'Show tokens per message', 'Show provider logo', 'Text', 'Links']) await expect(toggle(name)).toBeChecked();
  for (const name of ['Show metrics', 'Show decisions', 'Images', 'Audio', 'Video', 'Documents']) await expect(toggle(name)).not.toBeChecked();
  await toggle('Dictate').uncheck();
  await closeSettings(page);
  await chooseChatModel(page);

  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const chatSettings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await chatSettings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await chatSettings.getByRole('tab', { name: 'Local', exact: true }).click();
  await chatSettings.getByRole('switch', { name: 'Artificial Intelligence', exact: true }).check();
  await chatSettings.getByRole('button', { name: 'Close', exact: true }).click();
  const meta = page.locator('.chat-composer-meta');
  const badges = meta.getByRole('list', { name: 'Active chat context', exact: true });
  const chip = badges.getByText('Artificial Intelligence', { exact: true });
  await expect(chip).toBeVisible();
  expect((await badges.boundingBox())!.width).toBeCloseTo((await meta.boundingBox())!.width, 0);

  const bar = page.getByRole('progressbar', { name: 'Context window', exact: true });
  const cost = page.getByRole('img', { name: /^Conversation cost:/ });
  const send = async (text: string) => {
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(text);
    await composer.press('Enter');
  };
  await expect(bar).toHaveCount(0);
  await send('First usage question');
  const lastReply = page.getByRole('article', { name: 'Assistant', exact: true }).last();
  await expect(lastReply.locator('.chat-provider-logo')).toHaveAttribute('src', openAiFavicon);
  await expect(lastReply.locator('.chat-speaker')).toHaveText('gpt-4.1-mini');
  await expect(lastReply.getByRole('img', { name: /^Total tokens:/ })).toHaveText('2,034');
  await expect(lastReply.getByRole('img', { name: /^Time to first token:/ })).toHaveCount(0);
  await expect(cost).toHaveCount(0);
  await expect(bar).toHaveAttribute('aria-valuetext', /^Tokens used: 2,034 of 2,000/);
  await expect(bar).toHaveAttribute('value', '2000');

  await send('Second usage question');
  await expect(cost).toHaveText('0.125');
  await expect(meta.getByRole('progressbar', { name: 'Context window', exact: true })).toBeVisible();
  const chipBox = (await chip.boundingBox())!;
  const costBox = (await cost.boundingBox())!;
  expect(costBox.x).toBeGreaterThan(chipBox.x + chipBox.width);
  expect(costBox.y).toBeLessThan(chipBox.y + chipBox.height);
  expect(chipBox.y).toBeLessThan(costBox.y + costBox.height);
  expect((await badges.boundingBox())!.width / (await meta.boundingBox())!.width).toBeCloseTo(.6, 1);
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 800 });
  const mobileChip = (await chip.boundingBox())!;
  const mobileCost = (await cost.boundingBox())!;
  const mobileMeta = (await meta.boundingBox())!;
  expect(mobileCost.y).toBeGreaterThan(mobileChip.y + mobileChip.height);
  expect(mobileCost.x + mobileCost.width).toBeCloseTo(mobileMeta.x + mobileMeta.width, 0);
  await page.setViewportSize(desktop);

  await badges.getByRole('button', { name: 'Remove Artificial Intelligence', exact: true }).click();
  await expect(badges).toHaveCount(0);
  const costOnly = (await cost.boundingBox())!;
  const usageRow = (await meta.boundingBox())!;
  expect(costOnly.x + costOnly.width).toBeCloseTo(usageRow.x + usageRow.width, 0);

  await showSettings(page, 'Chat');
  for (const name of ['Show context size', 'Show tokens per message', 'Show provider logo', 'Links']) await toggle(name).uncheck();
  await toggle('Show metrics').check();
  await closeSettings(page);
  await expect(bar).toHaveCount(0);
  await expect(cost).toHaveText('0.125');
  await expect(lastReply.locator('.chat-provider-logo')).toHaveCount(0);
  await expect(lastReply.locator('.chat-speaker')).toHaveText(model);
  await expect(lastReply.getByRole('img', { name: /^Total tokens:/ })).toHaveCount(0);
  await expect(lastReply.getByRole('img', { name: /^Time to first token:/ })).toHaveText('1.25 s');
  await expect(lastReply.getByRole('img', { name: /^Tokens per second:/ })).toHaveText('25 tok/s');
  const estimate = lastReply.getByRole('img', { name: 'Estimated cost: 0.125', exact: true });
  const estimateTooltip = 'Estimated cost. Actual costs may vary.';
  await expect(estimate).toHaveText('0.125');
  await expect(estimate).toHaveAccessibleDescription(estimateTooltip);
  await estimate.hover();
  await expect(page.getByRole('tooltip', { name: estimateTooltip, exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Settings', exact: true }).getByRole('button', { name: 'Defaults', exact: true }).click();
  await closeSettings(page);
  await page.reload();
  await expect(page.getByText('Usage reply 2', { exact: true })).toBeVisible();
  await expect(cost).toHaveText('0.125');
  await showSettings(page, 'Chat');
  for (const name of ['Dictate', 'Show context size', 'Show tokens per message', 'Show provider logo', 'Links']) await expect(toggle(name)).not.toBeChecked();
  await expect(toggle('Show metrics')).toBeChecked();

  await settings.getByRole('tab', { name: 'General', exact: true }).click();
  await selectOptionByName(page, settings.getByRole('combobox', { name: 'Language', exact: true }), 'Nederlands');
  const localized = page.getByRole('dialog', { name: 'Instellingen', exact: true });
  await localized.getByRole('tab', { name: 'Chat', exact: true }).click();
  const localizedPanel = localized.getByRole('tabpanel', { name: 'Chat', exact: true });
  await expect(localizedPanel.getByRole('heading')).toHaveText(['Invoer', 'Uitvoer', 'Tooluitvoer']);
  for (const name of ['Dicteren', 'Toon contextgrootte', 'Toon tokens per bericht', 'Toon providerlogo', 'Toon metingen',
    'Tekst', 'Links', 'Afbeeldingen', 'Audio', 'Video', 'Documenten']) await expect(localizedPanel.getByRole('switch', { name, exact: true })).toBeVisible();
  await localized.getByRole('button', { name: 'Sluiten', exact: true }).click();
  const dutchEstimate = page.getByRole('img', { name: 'Geschatte kosten: 0.125', exact: true });
  const dutchTooltip = 'Indicatief. Werkelijke kosten kunnen afwijken.';
  await expect(dutchEstimate).toHaveText('0.125');
  await expect(dutchEstimate).toHaveAccessibleDescription(dutchTooltip);
  await dutchEstimate.hover();
  await expect(page.getByRole('tooltip', { name: dutchTooltip, exact: true })).toBeVisible();
});

test('MCP Tool output preferences filter approved requests and replay without changing the reviewed result', async ({ page }) => {
  await withoutDefaultClock(page);
  await mockModels(page);
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
  const result = {
    content: [{ type: 'text', text: 'Fixture text' }, { type: 'image', mimeType: 'image/png', data: pixel }],
    structuredContent: { code: 'fixture-structured' },
  };
  let toolCalls = 0;
  await page.route('**/mcp-output-fixture', route => {
    const { id, method, params } = route.request().postDataJSON();
    const reply = (value: unknown) => route.fulfill({ json: { jsonrpc: '2.0', id, result: value } });
    if (method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
    if (method === 'tools/list') return reply({ resultType: 'complete', ttlMs: 0, cacheScope: 'private',
      tools: [{ name: 'lookup', title: 'Fixture tool', inputSchema: { type: 'object' } }] });
    expect(method).toBe('tools/call');
    expect(params.name).toBe('lookup');
    toolCalls++;
    return reply({ resultType: 'complete', ...result, _meta: { gateway: { cost: '0.0625' }, 'fixture/private': 'client only' } });
  });
  const signature = 'fixture-signature';
  const requests: { messages: { parts: { toolCallId?: string; approval?: unknown; output?: unknown }[] }[] }[] = [];
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const headers = { 'x-vercel-ai-ui-message-stream': 'v1', 'content-type': 'text/event-stream' };
    if (requests.length === 1) {
      expect(body.tools).toHaveLength(1);
      const frames = [
        { type: 'start', messageId: 'mcp-fixture-answer' }, { type: 'start-step' },
        { type: 'tool-input-available', toolName: body.tools[0].name, toolCallId: 'lookup-fixture', input: { query: 'fixture-query' }, dynamic: true, providerExecuted: false },
        { type: 'tool-approval-request', toolCallId: 'lookup-fixture', approvalId: 'review-fixture', signature },
        { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
      ];
      return route.fulfill({ headers, body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
    }
    const response = sse(`MCP fixture reply ${requests.length}`, requests.length, model, requests.length === 2 ? 0.125 : undefined);
    return route.fulfill({ headers, body: requests.length === 2 ? response.replace(/^data: [^\n]+\n\n/, '') : response });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const context = await openComposerContext(page, 'Model Context');
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL' }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill('Output fixture');
  await editor.getByLabel('URL', { exact: true }).fill(new URL('/mcp-output-fixture', page.url()).href);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await context.getByRole('switch', { name: 'Output fixture' }).check();
  await expectMcpConnected(context, 'Output fixture');
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Run the MCP fixture'); await composer.press('Enter');
  const review = page.getByRole('dialog', { name: 'Tool', exact: true });
  const activity = page.getByRole('region', { name: 'Assistant activity' });
  const price = activity.getByRole('img', { name: /^Gateway cost:/ });
  const shield = activity.getByRole('img', { name: 'Approval signature' });
  const total = page.getByRole('img', { name: /^Conversation cost:/ });
  await expect(review).toContainText('fixture-query');
  await expect(review).not.toContainText('Fixture text');
  await expect(shield).toHaveCount(0);
  await expect(price).toHaveCount(0);
  expect(requests).toHaveLength(1);
  await review.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('MCP fixture reply 2', { exact: true })).toBeVisible();
  const toolResult = (index: number) => requests[index].messages.flatMap(message => message.parts).find(part => part.toolCallId === 'lookup-fixture');
  const approval = { id: 'review-fixture', approved: true, signature };
  expect(toolResult(1)).toMatchObject({ approval, output: { ...result, content: [result.content[0], { type: 'text', text: 'Image content omitted by user settings.' }] } });
  expect(toolResult(1)?.output).not.toHaveProperty('_meta');
  expect(JSON.stringify(requests[1])).not.toContain(pixel);
  await expect(price).toHaveText('0.0625');
  await expect(shield).toHaveAccessibleDescription(signature);
  await shield.hover();
  await expect(page.getByText(signature, { exact: true })).toBeVisible();
  await expect(total).toHaveText('0.1875');
  await expect(activity.getByRole('tab', { name: 'Input' })).toHaveAttribute('aria-selected', 'true');
  await expect(activity.getByRole('tabpanel', { name: 'Input' })).toContainText('fixture-query');
  await expect(activity.getByRole('tab', { name: 'Output' })).toBeVisible();
  await activity.getByRole('tab', { name: 'Images' }).click();
  await expect(activity.getByRole('img', { name: 'MCP image 1' })).toHaveAttribute('src', `data:image/png;base64,${pixel}`);
  await activity.getByRole('tab', { name: 'Structured' }).click();
  await expect(activity.getByRole('tree', { name: 'JSON' })).toContainText('fixture-structured');

  const appearance = await showSettings(page, 'General');
  await selectOptionByName(page, appearance.getByRole('combobox', { name: 'Color mode', exact: true }), 'Dark');
  await appearance.getByRole('tab', { name: 'Theme', exact: true }).click();
  await selectTheme(page, appearance.getByRole('combobox', { name: 'Theme', exact: true }), 'html');
  await closeSettings(page);
  const fallbackViewer = activity.getByRole('group', { name: 'JSON', exact: true });
  await expect(fallbackViewer).toContainText('fixture-structured');
  await expect(fallbackViewer).toHaveCSS('--w-rjv-color', '#79c0ff');

  const settings = await showSettings(page, 'Chat');
  await settings.getByRole('checkbox', { name: 'Images', exact: true }).check();
  await settings.getByRole('checkbox', { name: 'Text', exact: true }).uncheck();
  await closeSettings(page);
  await composer.fill('Replay after changing preferences'); await composer.press('Enter');
  await expect(page.getByText('MCP fixture reply 3', { exact: true })).toBeVisible();
  expect(toolResult(2)).toMatchObject({ approval, output: { ...result, content: [{ type: 'text', text: 'Text content omitted by user settings.' }, result.content[1]] } });
  expect(toolResult(2)?.output).not.toHaveProperty('_meta');
  expect(toolCalls).toBe(1);

  await page.reload();
  await expect(price).toHaveText('0.0625');
  await expect(shield).toHaveAccessibleDescription(signature);
  await expect(total).toHaveText('0.1875');
  await expect(activity.getByRole('tab', { name: 'Input' })).toHaveAttribute('aria-selected', 'true');
  await activity.getByRole('tab', { name: 'Images' }).click();
  await expect(activity.getByRole('img', { name: 'MCP image 1' })).toBeVisible();
});

test('Model Context settings localize, persist and leave URL and extensions off', async ({ page }) => {
  await withoutDefaultClock(page);
  await page.goto('/');
  const settings = await showSettings(page, 'Model Context');
  const area = settings.getByRole('tabpanel', { name: /^Model Context(?: \(\d+\))?$/ });
  const client = area.getByRole('tabpanel', { name: 'Client', exact: true });
  const form = client.getByRole('switch', { name: 'Form', exact: true });
  const reset = client.getByRole('switch', { name: 'Reset timeout on progress' });
  const slider = client.getByRole('slider');
  await expect(form).toBeChecked();
  await expect(reset).toBeChecked();
  await expect(slider).toHaveAccessibleName('Tool timeout (5 minutes)');
  const url = client.getByRole('switch', { name: 'URL', exact: true });
  await expect(url).toBeDisabled();
  await expect(url).not.toBeChecked();
  await form.uncheck();
  await reset.uncheck();
  await slider.press('End');
  await expect(slider).toHaveValue('60');
  await area.getByRole('tab', { name: 'Client' }).press('ArrowRight');
  const extensions = area.getByRole('tabpanel', { name: 'Extensions' });
  await expect(extensions.getByRole('switch')).toHaveCount(2);
  for (const name of ['Apps', 'Skills']) {
    const extension = extensions.getByRole('switch', { name, exact: true });
    await expect(extension).toBeDisabled();
    await expect(extension).not.toBeChecked();
  }
  await expect(area.getByRole('tab', { name: 'Catalog' })).toHaveCount(0);

  await closeSettings(page);
  await page.reload();
  await showSettings(page, 'Model Context');
  await expect(form).not.toBeChecked();
  await expect(reset).not.toBeChecked();
  await expect(slider).toHaveValue('60');
  await settings.getByRole('tab', { name: 'General', exact: true }).click();
  await selectOptionByName(page, settings.getByRole('combobox', { name: 'Language', exact: true }), 'Nederlands');
  const dutch = page.getByRole('dialog', { name: 'Instellingen', exact: true });
  await dutch.getByRole('tab', { name: 'Model Context', exact: true }).click();
  await expect(dutch.getByRole('heading', { name: 'Uitvragen' })).toBeVisible();
  await expect(dutch.getByRole('switch', { name: 'Formulier' })).not.toBeChecked();
  await expect(dutch.getByRole('slider')).toHaveAccessibleName('Tool timeout (60 minuten)');
  await expect(dutch.getByRole('tab', { name: 'Extensies' })).toBeVisible();
  await dutch.getByRole('tab', { name: 'Algemeen', exact: true }).click();
  await selectOptionByName(page, dutch.getByRole('combobox', { name: 'Taal', exact: true }), 'Español');
  const spanish = page.getByRole('dialog', { name: 'Configuración', exact: true });
  await spanish.getByRole('tab', { name: 'Contexto del modelo', exact: true }).click();
  await expect(spanish.getByRole('tabpanel', { name: 'Cliente', exact: true })).toBeVisible();
  await expect(spanish.getByRole('switch', { name: 'Formulario' })).not.toBeChecked();
  await expect(spanish.getByRole('slider')).toHaveAccessibleName('Tiempo de espera de herramienta (60 minutos)');
});

for (const theme of ['html', 'fluent', 'bootstrap', 'shadcn']) test(`MCP execution approval comes before themed elicitation and the tool continuation (${theme})`, async ({ page }) => {
  await page.addInitScript(value => localStorage.setItem('streaik.theme', value), theme);
  await withoutDefaultClock(page);
  await mockModels(page);
  let toolCalls = 0;
  let chatCalls = 0;
  const body = 'Editorial note\nSecond line';
  const details = 'Detail\n'.repeat(12);
  const input = (message: string, properties = {}, required = Object.keys(properties)) => ({ method: 'elicitation/create', params: { mode: 'form', message,
    requestedSchema: { type: 'object', properties, required } } });
  await page.route('**/mcp-elicitation-fixture', route => {
    const { id, method, params } = route.request().postDataJSON();
    const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    if (method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
    if (method === 'tools/list') return reply({ resultType: 'complete', ttlMs: 0, cacheScope: 'private',
      tools: [{ name: 'elicit', inputSchema: { type: 'object' } }] });
    expect(method).toBe('tools/call');
    expect(params._meta['io.modelcontextprotocol/clientCapabilities'].elicitation).toEqual({ form: {} });
    expect(params._meta.progressToken).toBeDefined();
    expect(route.request().headers()['mcp-session-id']).toBeUndefined();
    if (++toolCalls === 1) return reply({ resultType: 'input_required', requestState: 'opaque', inputRequests: {
      address: input('First request', { email: { type: 'string', title: 'Email address', format: 'email', maxLength: 300, description: 'Your contact address' },
        number: { type: 'integer', title: 'Quantity', default: 0 }, colors: { type: 'array', title: 'Colors', default: ['b'],
          items: { anyOf: [{ const: 'b', title: 'Blue' }, { const: 'r', title: 'Red' }] } },
        short: { type: 'string', title: 'Short text', maxLength: 255, minLength: 80 },
        body: { type: 'string', title: 'Body', maxLength: 256, default: 'Draft\nBody', description: 'Message content' },
        details: { type: 'string', title: 'Details', minLength: 81, default: details },
        flag: { type: 'boolean', title: 'Flag', default: true },
        optional: { type: 'boolean', title: 'Optional flag', default: true },
        choice: { type: 'string', title: 'Choice', default: '', oneOf: [{ const: '', title: 'Blank value' }, { const: 'a', title: 'Value A' }] },
        empty: { type: 'array', title: 'Empty list', items: { anyOf: [{ const: 'a', title: 'A' }] } },
      }, ['email', 'number', 'colors', 'body', 'details', 'flag', 'choice', 'empty']),
      second: input('Second request'), third: input('Third request'),
    } });
    expect(params.requestState).toBe('opaque');
    expect(params.inputResponses).toEqual({ address: { action: 'accept', content: {
      email: 'a@example.test', number: 0, colors: ['b', 'r'], body, details, flag: false, choice: '', empty: [],
    } },
      second: { action: 'decline' }, third: { action: 'cancel' } });
    return reply({ resultType: 'complete', content: [{ type: 'text', text: 'Elicited tool result' }] });
  });
  await page.route('**/gateway/api/chat', route => {
    const headers = { 'x-vercel-ai-ui-message-stream': 'v1', 'content-type': 'text/event-stream' };
    const body = route.request().postDataJSON();
    expect(JSON.stringify(body)).not.toContain('a@example.test');
    if (++chatCalls > 1) return route.fulfill({ headers, body: sse('Elicitation flow complete', 2).replace(/^data: [^\n]+\n\n/, '') });
    expect(body.tools).toHaveLength(1);
    const frames = [
      { type: 'start', messageId: 'elicit-fixture-answer' }, { type: 'start-step' },
      { type: 'tool-input-available', toolName: body.tools[0].name, toolCallId: 'elicit-fixture', input: {}, dynamic: true, providerExecuted: false },
      { type: 'tool-approval-request', toolCallId: 'elicit-fixture', approvalId: 'elicit-review', signature: 'fixture-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ];
    return route.fulfill({ headers, body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const context = await openComposerContext(page, 'Model Context');
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL' }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill('Elicitation fixture');
  await editor.getByLabel('URL', { exact: true }).fill(new URL('/mcp-elicitation-fixture', page.url()).href);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  const toggle = context.getByRole(theme === 'html' ? 'checkbox' : 'switch', { name: 'Elicitation fixture', exact: true });
  await toggle.check();
  await expect(toggle).not.toHaveAttribute('aria-describedby');
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Run the elicitation fixture'); await composer.press('Enter');
  const review = page.getByRole('dialog', { name: 'Tool', exact: true });
  await expect(review).toBeVisible();
  await expect(review.locator('footer').getByRole('button')).toHaveText(['Stop', 'Decline', 'Approve']);
  expect(toolCalls).toBe(0);
  await review.getByRole('button', { name: 'Approve', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Elicitation', exact: true });
  await expect(dialog.getByText('First request', { exact: true })).toBeVisible();
  await expect(dialog.locator('footer').getByRole('button')).toHaveText(['Cancel', 'Decline', 'Accept']);
  await expect(dialog.getByText(/Requested by Elicitation fixture/)).toHaveCount(0);
  await expect(dialog.getByText('Only share information you want to send to this server.', { exact: true })).toHaveCount(0);
  await expect(dialog.getByText('Second request', { exact: true })).toHaveCount(0);
  const accept = dialog.getByRole('button', { name: 'Accept' });
  await dialog.getByRole('button', { name: 'Use empty selection' }).click();
  await accept.click();
  await expect(dialog.getByRole('alert')).toHaveText('This field is required.');
  const email = dialog.getByRole('textbox', { name: /Email address/ });
  await expect(email).toHaveAccessibleDescription('Your contact address This field is required.');
  await email.fill('not-an-email');
  await expect(dialog.getByRole('alert')).toHaveText('Enter a valid value.');
  await email.fill('a@example.test');
  await expect(email).toHaveAttribute('type', 'email');
  await expect(dialog.locator('input.ui-input').and(dialog.getByRole('textbox', { name: 'Short text', exact: true }))).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: /Quantity/ })).toHaveValue('0');
  const bodyField = dialog.locator('textarea.ui-textarea').and(dialog.getByRole('textbox', { name: 'Body *', exact: true }));
  await expect(bodyField).toHaveValue('Draft\nBody');
  await expect(bodyField).toHaveAccessibleDescription('Message content');
  await bodyField.fill('x'.repeat(257));
  await expect(bodyField).toHaveAccessibleDescription('Message content Enter a valid value.');
  await bodyField.fill(body);
  const detailsField = dialog.locator('textarea.ui-textarea').and(dialog.getByRole('textbox', { name: 'Details *', exact: true }));
  await expect(detailsField).toHaveValue(details);
  await detailsField.fill('x'.repeat(80));
  await expect(detailsField).toHaveAttribute('aria-invalid', 'true');
  await detailsField.fill(details);
  const colors = dialog.getByRole('button', { name: 'Colors *', exact: true });
  await colors.press('ArrowDown');
  await expect(dialog.getByRole('option', { name: 'Blue' })).toHaveAttribute('aria-selected', 'true');
  const list = dialog.getByRole('listbox', { name: 'Colors *', exact: true });
  await expect(list).toBeFocused();
  await list.press('ArrowDown');
  await list.press('Space');
  await expect(dialog.getByRole('option', { name: 'Red' })).toHaveAttribute('aria-selected', 'true');
  await list.press('Escape');
  await expect(colors).toBeFocused();
  for (const [name, option] of [['Flag *', 'No'], ['Optional flag', 'Select an option']]) {
    const dropdown = dialog.getByRole('combobox', { name, exact: true });
    if (theme === 'shadcn') {
      await dropdown.click();
      await dialog.getByRole('option', { name: option, exact: true }).click();
    } else await dropdown.selectOption({ label: option });
  }
  await accept.click();
  await expect(dialog.getByText('Second request', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Decline' }).click();
  await expect(dialog.getByText('Third request', { exact: true })).toBeVisible();
  expect(toolCalls).toBe(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Elicitation flow complete', { exact: true })).toBeVisible();
  expect(toolCalls).toBe(2);
  expect(chatCalls).toBe(2);
});

for (const approved of [true, false]) test(`MCP composer discovers resources and prompts and ${approved ? 'shares' : 'withholds'} read_resource results`, async ({ page }) => {
  await mockModels(page);
  const serverName = 'Composer fixture';
  const reads: string[] = [];
  const listings: string[] = [];
  const assistantUri = 'fixture://pages/assistant.md';
  const userUri = 'fixture://pages/user';
  const privateText = 'Content from the model-requested resource';
  const promptText = 'Prompt about waterfalls';
  const templateText = 'Attached template contents';
  const complete = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
  await page.route('**/mcp-context-fixture', async route => {
    const request = route.request();
    expect(await request.headerValue('Authorization')).toBe('Bearer test-mcp-composer');
    const { id, method, params } = request.postDataJSON();
    const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    if (method === 'resources/list' || method === 'resources/templates/list') listings.push(method);
    if (method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { resources: {}, prompts: {} },
      instructions: 'Use the shared guide first.', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'guides', version: '1' } } });
    if (method === 'resources/list') return reply(params.cursor === 'page-two' ? { ...complete, resources: [
      { name: 'User guide', uri: userUri, annotations: { audience: ['user'] } },
    ] } : { ...complete, nextCursor: 'page-two', resources: [
      { name: 'Shared guide', uri: 'fixture://pages/shared' }, { name: 'Assistant guide', uri: assistantUri, annotations: { audience: ['assistant'] } },
    ] });
    if (method === 'resources/templates/list') return reply({ ...complete, resourceTemplates: [
      { name: 'Project template', uriTemplate: 'fixture://project/{slug}', annotations: { audience: ['user'] } },
      { name: 'Guide template', uriTemplate: 'fixture://guides/{slug}', annotations: { audience: ['assistant'] } },
    ] });
    if (method === 'prompts/list') return reply({ ...complete, prompts: [{ name: 'make-prompt', title: 'Topic prompt', arguments: [{ name: 'topic', required: true }] }] });
    if (method === 'prompts/get') {
      expect(params).toMatchObject({ name: 'make-prompt', arguments: { topic: 'waterfalls' } });
      return reply({ ...complete, messages: [{ role: 'user', content: { type: 'text', text: promptText } }] });
    }
    if (method === 'resources/read') {
      reads.push(params.uri);
      return reply({ ...complete, contents: params.uri === assistantUri ? [
        { uri: assistantUri, mimeType: 'text/markdown; charset=utf-8', text: `# ${privateText}` },
        { uri: 'fixture://pages/extra.md', mimeType: 'text/markdown', blob: Buffer.from('## Extra notes').toString('base64') },
      ] : [{ uri: params.uri, text: templateText }] });
    }
    throw new Error(`Unexpected MCP method: ${method}`);
  });
  let requests = 0;
  await page.route('**/gateway/api/chat', async route => {
    requests++;
    const body = route.request().postDataJSON();
    const wire = JSON.stringify(body);
    const headers = { 'x-vercel-ai-ui-message-stream': 'v1', 'content-type': 'text/event-stream' };
    if (requests === 1) {
      expect(body.tools.map((tool: { name: string }) => tool.name)).toContain('read_resource');
      expect(body).not.toHaveProperty('clientToolResultApproval');
      expect(wire).toContain(promptText);
      expect(wire).toContain(templateText);
      expect(wire).not.toContain(privateText);
      expect(wire).not.toContain(userUri);
      expect(wire).not.toContain('test-mcp-composer');
      const systemText = body.messages[0].parts.map((part: { text: string }) => part.text);
      expect(systemText.at(-1)).toBe('Chat');
      const server = JSON.parse(systemText.find((text: string) => text.startsWith('{"modelContextProtocolServer":')));
      expect(server.instructions).toBe('Use the shared guide first.');
      expect(server.modelContextProtocolServer.name).toBe('guides');
      expect(server.resources.map((item: { uri: string }) => item.uri)).toEqual(['fixture://pages/shared', assistantUri]);
      expect(server.resourceTemplates.map((item: { uriTemplate: string }) => item.uriTemplate)).toEqual(['fixture://guides/{slug}']);
      const chunks = [
        { type: 'start', messageId: 'read-resource-answer' }, { type: 'start-step' },
        { type: 'tool-input-available', toolCallId: 'read-fixture', toolName: 'read_resource', dynamic: true,
          input: { serverId: server.modelContextProtocolServer.serverId, uri: assistantUri } },
        { type: 'tool-approval-request', toolCallId: 'read-fixture', approvalId: 'review-resource', signature: 'fixture-signature' },
        { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
      ];
      await route.fulfill({ headers, body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' });
    } else if (requests === 2) {
      expect(wire.includes(privateText)).toBe(approved);
      expect(wire).toContain('fixture-signature');
      expect(wire).not.toContain('test-mcp-composer');
      await route.fulfill({ headers, body: sse('Resource turn complete.', 2).replace(/^data: [^\n]+\n\n/, '') });
    } else {
      expect(requests).toBe(3);
      expect((body.tools ?? []).map((tool: { name: string }) => tool.name)).not.toContain('read_resource');
      expect(wire).toContain('Use the shared guide first.');
      expect(wire).not.toContain('"resourceTemplates"');
      expect(wire.includes(privateText)).toBe(approved);
      expect(wire).toContain('fixture-signature');
      await route.fulfill({ headers, body: sse('Completed without new resource access.', 3) });
    }
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const setReadResources = async (enabled: boolean) => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
    await settings.getByRole('switch', { name: 'Read resources', exact: true }).setChecked(enabled);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
  };
  await setReadResources(false);
  const openMenu = () => page.getByRole('button', { name: 'Add to message', exact: true }).click();
  const openMcpMenu = async () => {
    await openMenu();
    await page.getByRole('menuitem', { name: 'Model Context', exact: true }).press('ArrowRight');
  };
  const openContext = async () => {
    return openComposerContext(page, 'Model Context');
  };
  await openMenu();
  await expect(page.getByRole('menuitem', { name: 'Prompts', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Resources', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Model Context', exact: true }).press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'Prompts', exact: true })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: 'Resources', exact: true })).toBeDisabled();
  await expect(page.getByRole('separator')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await enableVault(page);
  const context = await openContext();
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL' }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill(serverName);
  await editor.getByLabel('URL', { exact: true }).fill(new URL('/mcp-context-fixture', page.url()).href);
  await editor.getByRole('button', { name: 'Add header' }).click();
  await editor.getByLabel('Header name').fill('Authorization');
  await editor.getByLabel('Header value').fill('Bearer test-mcp-composer');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await context.getByRole('switch', { name: serverName }).check();
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  const badges = page.getByRole('list', { name: 'Active chat context' });
  await expect(badges.getByText(serverName)).toBeVisible();
  expect(reads).toEqual([]);
  expect(listings).toEqual([]);

  const openInspector = () => page.getByRole('button', { name: 'View context', exact: true }).click();
  await openInspector();
  const inspector = page.getByRole('dialog', { name: 'Context', exact: true });
  await expect(inspector.getByRole('tab', { name: 'System', exact: true })).toBeVisible();
  const modelContextTab = inspector.getByRole('tab', { name: 'Model Context', exact: true });
  await modelContextTab.click();
  const mcpPane = inspector.getByRole('tabpanel', { name: 'Model Context', exact: true });
  const card = mcpPane.locator('.chat-tool-card');
  await expect(card).toHaveCount(1);
  await expect(card.getByRole('heading', { name: serverName, exact: true })).toBeVisible();
  await expect(card.locator('summary')).toHaveCount(0);
  await expect(card.locator('h3 + pre')).toHaveText('Use the shared guide first.');
  const serverJson = card.getByRole('tree', { name: 'JSON', exact: true });
  await expect(serverJson).toBeVisible();
  await expect(mcpPane.getByText('Project template', { exact: true })).toHaveCount(0);
  await inspector.getByRole('button', { name: 'Close', exact: true }).click();

  await openMcpMenu();
  await page.getByRole('menuitem', { name: 'Resources', exact: true }).click();
  const resources = page.getByRole('dialog', { name: 'Resources', exact: true });
  await expect(resources.getByRole('button', { name: /Shared guide/ })).toBeVisible();
  await expect(resources.getByRole('button', { name: /User guide/ })).toBeVisible();
  await expect(resources.getByRole('button', { name: /Assistant guide/ })).toHaveCount(0);
  await resources.getByRole('button', { name: /Project template/ }).click();
  await resources.getByRole('textbox', { name: 'slug', exact: true }).fill('road map');
  await resources.getByRole('button', { name: 'Add resource', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Attachments' }).getByText('Project template')).toBeVisible();
  expect(requests).toBe(0);
  expect(listings).toHaveLength(3);
  await setReadResources(true);
  await expect.poll(() => listings.length).toBe(6);
  await openInspector();
  await modelContextTab.click();
  await expect(serverJson.getByRole('treeitem', { name: /^resources\b/ })).toBeVisible();
  await expect(serverJson.getByRole('treeitem', { name: /^resourceTemplates\b/ })).toBeVisible();
  await inspector.getByRole('button', { name: 'Close', exact: true }).click();

  await openMcpMenu();
  await page.getByRole('menuitem', { name: 'Prompts', exact: true }).click();
  const prompts = page.getByRole('dialog', { name: 'Prompts', exact: true });
  await prompts.getByRole('button', { name: /Topic prompt/ }).click();
  await prompts.getByRole('textbox', { name: 'topic', exact: true }).fill('waterfalls');
  await prompts.getByRole('button', { name: 'Run prompt', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Tool', exact: true });
  await expect(review).toContainText(assistantUri);
  await expect(review).not.toContainText(privateText);
  expect(requests).toBe(1);
  expect(reads).toEqual(['fixture://project/road%20map']);
  await review.getByRole('button', { name: approved ? 'Approve' : 'Decline', exact: true }).click();
  await expect(page.getByText('Resource turn complete.', { exact: true })).toBeVisible();
  expect(reads).toEqual(approved ? ['fixture://project/road%20map', assistantUri] : ['fixture://project/road%20map']);
  const markdownTab = page.getByRole('tab', { name: 'assistant.md', exact: true });
  if (approved) {
    await expect(markdownTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel').getByRole('heading', { name: privateText })).toBeVisible();
    const extraTab = page.getByRole('tab', { name: 'extra.md', exact: true });
    await extraTab.click();
    await expect(extraTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Extra notes' })).toBeVisible();
  } else await expect(markdownTab).toHaveCount(0);
  await setReadResources(false);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Continue without fetching anything new.');
  await composer.press('Enter');
  await expect(page.getByText('Completed without new resource access.', { exact: true })).toBeVisible();
  expect(reads).toEqual(approved ? ['fixture://project/road%20map', assistantUri] : ['fixture://project/road%20map']);
  await openMcpMenu();
  await page.getByRole('menuitem', { name: 'Resources', exact: true }).click();
  await expect(resources.getByRole('button', { name: /User guide/ })).toBeVisible();
  await resources.getByRole('button', { name: 'Close', exact: true }).click();
  await badges.getByRole('button', { name: `Remove ${serverName}` }).click();
  await expect(badges).toHaveCount(0);
  await openMcpMenu();
  await expect(page.getByRole('menuitem', { name: 'Prompts', exact: true })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: 'Resources', exact: true })).toBeDisabled();
});

test('MCP argument completions are optional, contextual, and debounced for prompts and templates', async ({ page }) => {
  await mockModels(page);
  const serverName = 'Suggestions fixture';
  const template = 'fixture://projects/{slug}';
  const complete = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
  const calls: { ref: unknown; argument: { name: string; value: string }; context?: { arguments: Record<string, string> } }[] = [];
  const releaseOld = Promise.withResolvers<void>();
  const finishedOld = Promise.withResolvers<void>();
  await page.route('**/mcp-suggestions-fixture', async route => {
    const { id, method, params } = route.request().postDataJSON();
    const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    if (method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { resources: {}, prompts: {}, completions: {} } });
    if (method === 'resources/list') return reply({ ...complete, resources: [] });
    if (method === 'resources/templates/list') return reply({ ...complete, resourceTemplates: [{ name: 'Project', uriTemplate: template }] });
    if (method === 'prompts/list') return reply({ ...complete, prompts: [{ name: 'make-prompt', title: 'Topic prompt',
      arguments: [{ name: 'topic', required: true }, { name: 'style' }] }] });
    if (method === 'completion/complete') {
      const { ref, argument, context } = params;
      calls.push({ ref, argument, context });
      const { name, value } = argument;
      if (name === 'slug') return reply({ ...complete, completion: { values: ['road map'] } });
      if (name === 'style' && value) return route.fulfill({ json: { jsonrpc: '2.0', id, error: { code: -32603, message: 'Fixture unavailable' } } });
      if (name === 'style') return reply({ ...complete, completion: { values: context?.arguments.topic === 'Spring trail' ? ['Scenic'] : [] } });
      if (value === 'old') {
        await releaseOld.promise;
        try { await reply({ ...complete, completion: { values: ['Outdated'] } }); }
        finally { finishedOld.resolve(); }
        return;
      }
      return reply({ ...complete, completion: { values: value === 'spring' ? ['Spring trail'] : ['Alpine'] } });
    }
    if (method === 'resources/read') {
      expect(params.uri).toBe('fixture://projects/road%20map');
      return reply({ ...complete, contents: [{ uri: params.uri, text: 'Attached project' }] });
    }
    if (method === 'prompts/get') {
      expect(params.arguments).toEqual({ topic: 'Spring trail', style: 'my own style' });
      return reply({ ...complete, messages: [{ role: 'user', content: { type: 'text', text: 'Prompt with a custom style' } }] });
    }
    throw new Error(`Unexpected MCP method: ${method}`);
  });
  await page.route('**/gateway/api/chat', route => route.fulfill({ contentType: 'text/event-stream',
    headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Prompt complete', 1) }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const openMenuItem = async (name: string) => {
    await page.getByRole('button', { name: 'Add to message', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Model Context', exact: true }).press('ArrowRight');
    await page.getByRole('menuitem', { name: name === 'Model Context' ? 'More…' : name, exact: true }).click();
    return page.getByRole('dialog', { name, exact: true });
  };
  const context = await openMenuItem('Model Context');
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  await context.getByRole('button', { name: 'Add by URL' }).click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server' });
  await editor.getByLabel('Name', { exact: true }).fill(serverName);
  await editor.getByLabel('URL', { exact: true }).fill(new URL('/mcp-suggestions-fixture', page.url()).href);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await context.getByRole('switch', { name: serverName }).check();
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Active chat context' }).getByText(serverName, { exact: true })).toBeVisible();
  expect(calls).toEqual([]);

  const resources = await openMenuItem('Resources');
  await resources.getByRole('button', { name: /Project/ }).click();
  const slug = resources.getByRole('combobox', { name: 'slug' });
  await expect(slug).toHaveValue('');
  await resources.getByRole('option', { name: 'road map' }).click();
  await expect(slug).toHaveValue('road map');
  expect(calls[0]).toMatchObject({ ref: { type: 'ref/resource', uri: template }, argument: { name: 'slug', value: '' } });
  await resources.getByRole('button', { name: 'Add resource' }).click();
  await expect(page.getByRole('list', { name: 'Attachments' }).getByText('Project')).toBeVisible();

  const prompts = await openMenuItem('Prompts');
  await prompts.getByRole('button', { name: /Topic prompt/ }).click();
  const topic = prompts.getByRole('combobox', { name: 'topic' });
  const style = prompts.getByRole('combobox', { name: 'style' });
  await expect(prompts.getByRole('option', { name: 'Alpine' })).toBeVisible();
  await expect(topic).toHaveValue('');
  await expect.poll(() => calls.filter(call => call.argument.value === '').map(call => call.argument.name).sort()).toEqual(['slug', 'style', 'topic']);
  try {
    await topic.fill('old');
    await expect.poll(() => calls.some(call => call.argument.value === 'old')).toBe(true);
    const aborted = page.waitForEvent('requestfailed', request => request.url().endsWith('/mcp-suggestions-fixture') &&
      request.postDataJSON()?.params?.argument?.value === 'old');
    await topic.fill('spr');
    await topic.fill('spring');
    await aborted;
    await expect(prompts.getByRole('option', { name: 'Spring trail' })).toBeVisible();
    expect(calls.filter(call => call.argument.name === 'topic').map(call => call.argument.value)).toEqual(['', 'old', 'spring']);
  } finally { releaseOld.resolve(); }
  await finishedOld.promise;
  await expect(prompts.getByRole('option', { name: 'Outdated' })).toHaveCount(0);
  await topic.press('ArrowDown');
  await topic.press('Enter');
  await expect(topic).toHaveValue('Spring trail');
  await style.focus();
  await expect(prompts.getByRole('option', { name: 'Scenic' })).toBeVisible();
  expect(calls.at(-1)).toMatchObject({ ref: { type: 'ref/prompt', name: 'make-prompt' }, argument: { name: 'style', value: '' },
    context: { arguments: { topic: 'Spring trail' } } });
  const failed = page.waitForResponse(response => response.url().endsWith('/mcp-suggestions-fixture') &&
    response.request().postDataJSON()?.params?.argument?.value === 'my own style');
  await style.fill('my own style');
  await failed;
  await expect(style).toHaveValue('my own style');
  await expect(prompts.getByRole('listbox')).toHaveCount(0);
  await prompts.getByRole('button', { name: 'Run prompt' }).click();
  await expect(page.getByText('Prompt complete', { exact: true })).toBeVisible();
});

test('OpenAI chat settings pair fields when wide and persist native include toggles', { tag: '@provider-forms' }, async ({ page }) => {
  await mockModels(page);
  const requests: { providerMetadata?: { openai?: unknown } }[] = [];
  await page.route('**/gateway/api/chat', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Opt-out reply', 1) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);

  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openAI = settings.getByRole('tabpanel', { name: 'OpenAI', exact: true });
  const encrypted = openAI.getByRole('switch', { name: 'Include encrypted content', exact: true });
  const video = openAI.locator('section').filter({ has: page.getByRole('heading', { name: 'Video read', exact: true }) });
  const videoToggle = video.getByRole('switch', { name: 'Video read', exact: true });
  const videoExecution = video.getByLabel('Execution', { exact: true });
  const formContext = { provider: 'openai', type: 'language', model, route: '/api/chat' };
  async function showOpenAI() {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  }

  await showOpenAI();
  await expect(encrypted).toBeChecked();
  await expect(encrypted).toBeEnabled();
  await expect(openAI.getByRole('heading')).toHaveText([
    'Reasoning', 'Web search', 'Image generation', 'Tool search', 'Video read', 'Tools by code', 'Code interpreter',
    'Shell', 'Text editor', 'Multi-agent', 'File search', 'Prompt caching', 'Context management', 'Moderation',
    'Agent', 'Environment', 'Clock', 'Other',
  ]);
  await expect(videoToggle).not.toBeChecked();
  const videoTitle = video.getByRole('heading', { name: 'Video read', exact: true });
  await expect(video.getByText('Video read', { exact: true })).toHaveCount(1);
  const [titleBox, switchBox] = await Promise.all([videoTitle.boundingBox(), videoToggle.boundingBox()]);
  expect(switchBox!.x).toBeGreaterThan(titleBox!.x + titleBox!.width);
  expect(switchBox!.y + switchBox!.height / 2).toBeCloseTo(titleBox!.y + titleBox!.height / 2, 0);
  await expect(videoExecution).toHaveCount(0);
  for (const title of ['Reasoning', 'Text editor', 'Agent', 'Environment']) {
    const card = openAI.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    await expect(card.locator('p')).toHaveCount(0);
  }

  await openAI.getByRole('switch', { name: 'Reasoning', exact: true }).check();
  await openAI.getByRole('switch', { name: 'Image generation', exact: true }).check();
  const pairs = [['Effort', 'Summary'], ['Context', 'Mode'], ['Model', 'Action'], ['Service tier', 'Text verbosity']];
  for (const [first, second] of pairs) {
    const left = (await openAI.getByLabel(first, { exact: true }).boundingBox())!;
    const right = (await openAI.getByLabel(second, { exact: true }).boundingBox())!;
    expect(right.x).toBeGreaterThan(left.x + left.width);
    expect(right.y).toBeCloseTo(left.y, 0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [first, second] of pairs) {
    const top = (await openAI.getByLabel(first, { exact: true }).boundingBox())!;
    const bottom = (await openAI.getByLabel(second, { exact: true }).boundingBox())!;
    expect(bottom.x).toBeCloseTo(top.x, 0);
    expect(bottom.y).toBeGreaterThan(top.y + top.height);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await openAI.getByRole('switch', { name: 'Reasoning', exact: true }).uncheck();
  await openAI.getByRole('switch', { name: 'Image generation', exact: true }).uncheck();
  await encrypted.uncheck();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await page.reload();
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  await showOpenAI();
  await expect(encrypted).not.toBeChecked();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Send without encrypted reasoning.');
  await composer.press('Enter');
  await expect(page.getByText('Opt-out reply', { exact: true })).toBeVisible();
  expect(requests[0].providerMetadata).toEqual({ openai: { include: [] } });
  assertFormOutput(formContext, requests[0].providerMetadata?.openai);

  await showOpenAI();
  await encrypted.check();
  const logprobs = openAI.getByRole('switch', { name: 'Include output text logprobs', exact: true });
  await logprobs.check();
  await logprobs.uncheck();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  const next = page.waitForRequest(request => request.url().endsWith('/gateway/api/chat'));
  await composer.fill('Send with encrypted reasoning and no provider reasoning override.');
  await composer.press('Enter');
  expect((await next).postDataJSON().providerMetadata).toEqual({ openai: { include: ['reasoning.encrypted_content'] } });
  await expect(page.getByText('Opt-out reply', { exact: true })).toHaveCount(2);

  for (const [index, execution] of ['server', 'client'].entries()) {
    await showOpenAI();
    if (execution === 'server') await videoToggle.check();
    else await videoExecution.selectOption('client');
    await expect(videoExecution).toHaveValue(execution);
    await settings.getByRole('button', { name: 'Save', exact: true }).click();

    await composer.fill(`Use video read in ${execution} mode.`);
    await composer.press('Enter');
    await expect(page.getByText('Opt-out reply', { exact: true })).toHaveCount(index + 3);
    expect(requests[index + 2].providerMetadata).toEqual({ openai: {
      include: ['reasoning.encrypted_content'], tools: [{ type: 'video_read', execution }],
    } });
    assertFormOutput(formContext, requests[index + 2].providerMetadata?.openai);
  }

  await showOpenAI();
  await videoToggle.uncheck();
  const agent = openAI.locator('section').filter({ has: page.getByRole('heading', { name: 'Agent', exact: true }) });
  await agent.getByRole('switch', { name: 'Agent', exact: true }).check();
  await expect(agent.getByRole('textbox', { name: 'Model', exact: true })).toHaveCount(0);
  await agent.getByLabel('Instructions', { exact: true }).fill('Keep replies short.');
  const environment = openAI.locator('section').filter({ has: page.getByRole('heading', { name: 'Environment', exact: true }) });
  await environment.getByRole('switch', { name: 'Environment', exact: true }).check();
  await environment.getByLabel('Type', { exact: true }).selectOption('none');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  const inline = page.waitForRequest(request => request.url().endsWith('/gateway/api/chat'));
  await composer.fill('Start an inline session.');
  await composer.press('Enter');
  expect((await inline).postDataJSON().providerMetadata).toEqual({ openai: {
    agent: { instructions: 'Keep replies short.' }, environment: { type: 'none' },
  } });
});

async function mockActivityStream(page: Page, initialEvents: object[]) {
  const encode = (events: object[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
  await page.addInitScript(firstChunk => {
    let requests = 0;
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (path !== '/gateway/api/chat') return nativeFetch(input, init);
      const request = ++requests;
      document.documentElement.dataset.fixtureRequests = String(requests);
      const body = new ReadableStream<Uint8Array>({ start(controller) {
        const encoder = new TextEncoder();
        const append = (event: Event) => {
          if (!(event instanceof CustomEvent) || event.detail.request !== request) return;
          const { chunk, done } = event.detail;
          controller.enqueue(encoder.encode(chunk));
          if (done) {
            window.removeEventListener('fixture-activity-chunk', append);
            controller.close();
          }
        };
        window.addEventListener('fixture-activity-chunk', append);
        init?.signal?.addEventListener('abort', () => {
          window.removeEventListener('fixture-activity-chunk', append);
          controller.error(new DOMException('Stopped', 'AbortError'));
        }, { once: true });
        controller.enqueue(encoder.encode(firstChunk));
      } });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } });
    };
  }, encode([{ type: 'start', messageId: 'activity-reply' }, { type: 'start-step' }, ...initialEvents]));
  return (events: object[], done = false, request = 1) => page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent('fixture-activity-chunk', { detail }));
  }, { chunk: encode(events) + (done ? 'data: [DONE]\n\n' : ''), done, request });
}

test('scheduled conversations catch up once, preserve the draft and wait for an idle turn', async ({ page }) => {
  await page.clock.install();
  await mockModels(page);
  const append = await mockActivityStream(page, [{ type: 'text-start', id: 't' }]);
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const requests = page.locator('html');
  await composer.fill('Scheduled check');
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const heading = page.locator('.chat-tool-card-heading').filter({ hasText: 'Schedule' });
  const toggle = heading.getByRole('switch', { name: 'Schedule' });
  await toggle.click();
  expect((await toggle.boundingBox())!.x).toBeGreaterThan((await heading.getByRole('heading').boundingBox())!.x);
  await page.getByRole('combobox', { name: 'Repeat', exact: true }).selectOption('Hourly');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Schedule', exact: true })).toBeVisible();
  const cancel = page.locator('.chat-composer-usage').getByRole('button', { name: 'Cancel schedule' });
  await expect(cancel).toBeVisible();
  await expect(cancel).toHaveText('');
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Cancel schedule' })).toHaveCount(0);
  await expect(requests).not.toHaveAttribute('data-fixture-requests');
  const row = page.locator('.chat-history-row').filter({ hasText: 'Scheduled check' });
  if (!await row.isVisible()) await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await expect(row.locator('[data-phase=scheduled]')).toBeVisible();
  await composer.fill('Unrelated draft');
  await page.clock.fastForward('03:06:00');
  await expect(requests).toHaveAttribute('data-fixture-requests', '1');
  await expect(composer).toHaveValue('Unrelated draft');
  await expect(row.locator('.chat-spinner')).toBeVisible();
  await page.clock.fastForward('02:00:00');
  await expect(requests).toHaveAttribute('data-fixture-requests', '1');
  const finish = (request: number) => append([{ type: 'text-delta', id: 't', delta: `Reply ${request}` },
    { type: 'text-end', id: 't' }, { type: 'finish-step' }, { type: 'finish' }], true, request);
  await finish(1);
  await expect(requests).toHaveAttribute('data-fixture-requests', '2');
  await finish(2);
  await expect(row.locator('[data-phase=scheduled]')).toBeVisible();
  await row.click();
  await expect(page.getByText('Reply 2', { exact: true })).toBeVisible();
  await expect(page.locator('main').getByText('Scheduled check', { exact: true })).toHaveCount(2);
  await composer.fill('Manual follow-up');
  await composer.press('Enter');
  await expect(requests).toHaveAttribute('data-fixture-requests', '3');
  await finish(3);
  await page.getByRole('button', { name: 'Cancel schedule' }).click();
  await expect(row.locator('.chat-history-run')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel schedule' })).toHaveCount(0);
  await page.clock.fastForward('02:00:00');
  await expect(requests).toHaveAttribute('data-fixture-requests', '3');
});

test('one-time scheduling preserves the prompt on storage failure and catches up only once on reopen', async ({ page }) => {
  test.setTimeout(60000);
  await page.clock.install();
  await mockModels(page);
  const append = await mockActivityStream(page, [{ type: 'text-start', id: 't' }]);
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Once after reopening');
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await page.getByRole('switch', { name: 'Schedule' }).click();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'conversations' && value.metadata?.schedule) {
        IDBObjectStore.prototype.add = add;
        throw new DOMException('Full', 'QuotaExceededError');
      }
      return add.call(this, value, key);
    };
  });
  const schedule = page.getByRole('button', { name: 'Schedule', exact: true });
  await schedule.click();
  await expect(page.getByText('Could not save schedule.').first()).toBeVisible();
  await expect(composer).toHaveValue('Once after reopening');
  await schedule.click();
  await expect(composer).toHaveValue('');
  await page.goto('about:blank');
  await page.clock.fastForward('02:00:00');
  await page.goto('/');
  // This sample's BYOK credentials are session-only. The schedule must wait for them.
  await connectLaunchFixture(page);
  await expect(page.locator('html')).toHaveAttribute('data-fixture-requests', '1');
  await append([{ type: 'text-delta', id: 't', delta: 'One reply' }, { type: 'text-end', id: 't' },
    { type: 'finish-step' }, { type: 'finish' }], true);
  await expect(page.getByText('One reply', { exact: true })).toBeVisible();
  await expect(page.locator('main').getByText('Once after reopening', { exact: true })).toHaveCount(1);
  await expect(page.locator('.chat-history-run')).toHaveCount(0);
  await page.reload();
  await connectLaunchFixture(page);
  await expect(page.getByText('One reply', { exact: true })).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-fixture-requests');
});

test('background conversations reattach without replay and stop independently', async ({ page }) => {
  await mockModels(page);
  const append = await mockActivityStream(page, [{ type: 'text-start', id: 't' }]);
  await page.goto('/');
  await connectLaunchFixture(page);
  const send = async (prompt: string) => {
    await chooseChatModel(page);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(prompt);
    await composer.press('Enter');
  };
  const row = (title: string) => page.locator('.chat-history-row').filter({ hasText: title });
  const delta = (delta: string) => ({ type: 'text-delta', id: 't', delta });
  await send('First question');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await expect(row('First question').locator('.chat-spinner')).toBeVisible();
  await send('Second question');
  await expect(page.locator('.chat-history-run .chat-spinner')).toHaveCount(2);
  await append([delta('First partial')]);
  await append([delta('Second partial')], false, 2);
  await expect(page.locator('.chat-main')).toContainText('Second partial');
  await expect(page.locator('.chat-main')).not.toContainText('First partial');
  await row('First question').locator('.chat-history-link').click();
  await expect(page.locator('.chat-main')).toContainText('First partial');
  await append([delta(' continued')]);
  await expect(page.locator('.chat-main')).toContainText('First partial continued');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(row('First question').locator('.chat-history-run')).toHaveCount(0);
  await expect(row('Second question').locator('.chat-spinner')).toBeVisible();
  await append([delta(' complete'), { type: 'text-end', id: 't' }, { type: 'finish-step' }, { type: 'finish', finishReason: 'stop' }], true, 2);
  await expect(page.locator('.chat-history-run')).toHaveCount(0);
  await row('Second question').locator('.chat-history-link').click();
  await expect(page.locator('.chat-main')).toContainText('Second partial complete');
  await expect(page.locator('html')).toHaveAttribute('data-fixture-requests', '2');
  await page.reload();
  await expect(page.locator('.chat-main')).toContainText('Second partial complete');
});

test('background approval replaces the spinner and waits for its own conversation', async ({ page }) => {
  await mockModels(page);
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route('**/gateway/api/chat', async route => {
    calls++;
    await ready;
    await route.fulfill(calls === 1 ? pluginResponse(1, {
      name: 'local_conversations_delete_conversation', input: { conversationId: 'missing' },
    }) : pluginResponse(2, undefined, 'Review handled.'));
  });
  await page.goto('/');
  await connectLaunchFixture(page);
  await chooseChatModel(page);
  await enableLocalPlugins(page, 'Chat History');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Review later');
  await composer.press('Enter');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await expect(page.locator('.chat-history-run .chat-spinner')).toBeVisible();
  release();
  await expect(page.locator('.chat-history-run[data-phase=input] .chat-icon')).toBeVisible();
  await expect(page.locator('.chat-history-run .chat-spinner')).toHaveCount(0);
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toHaveCount(0);
  await page.locator('.chat-history-link').filter({ hasText: 'Review later' }).click();
  await expect(approve).toBeVisible();
  expect(calls).toBe(1);
  await approve.click();
  await expect(page.locator('.chat-main')).toContainText('Review handled.');
  await expect(page.locator('.chat-history-run')).toHaveCount(0);
  expect(calls).toBe(2);
});

const activityFrames = (type: 'text' | 'reasoning', id: string, delta: string) => [
  { type: `${type}-start`, id }, { type: `${type}-delta`, id, delta }, { type: `${type}-end`, id },
];
const lookupActivity = [
  { type: 'tool-input-available', toolCallId: 'lookup', toolName: 'fixture_lookup', input: {}, dynamic: true, providerExecuted: true },
  { type: 'tool-output-available', toolCallId: 'lookup', output: 'Found', dynamic: true, providerExecuted: true },
];

test('OpenAI compaction is visible and replayable when switching Gateway chat routes', async ({ page }) => {
  await mockModels(page);
  const first = { type: 'compaction', id: 'cmp_api', encrypted_content: 'encrypted-api-checkpoint' };
  const native = { type: 'compaction', id: 'cmp_native', encrypted_content: 'encrypted-native-checkpoint' };
  const update = { type: 'configuration_update', reasoning: { effort: 'high' } };
  const answer = { type: 'message', id: 'msg_before', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'The saved answer stays visible.', annotations: [] }] };
  const flags = { toolCallId: 'openai-compaction:cmp_api', dynamic: true, providerExecuted: true };
  const frames = (events: object[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
  let apiCalls = 0;
  await page.route('**/gateway/api/chat', route => {
    apiCalls++;
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }, body: frames([
      { type: 'start', messageId: 'cmp-api-reply' }, { type: 'start-step' },
      ...activityFrames('text', 'answer-before', answer.content[0].text),
      { type: 'tool-input-available', ...flags, toolName: 'openai_compaction', input: {},
        providerMetadata: { openai: { responsesHosted: true, itemId: first.id, model } } },
      { type: 'tool-output-available', ...flags, output: { status: 'completed' },
        providerMetadata: { openai: { responsesReplay: { model, items: [answer, first, update], automaticCompaction: true } } } },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'stop' },
    ]) + 'data: [DONE]\n\n' });
  });
  let nativeCalls = 0;
  await page.route('**/gateway/v1/responses', route => {
    nativeCalls++;
    const body = route.request().postDataJSON();
    expect(body.input.slice(-3, -1)).toEqual([first, update]);
    expect(JSON.stringify(body.input)).not.toMatch(/Before checkpoint|saved answer|openai_compaction|function_call/);
    const response = { id: 'resp_native_compaction', created_at: 1, model, usage: { input_tokens: 8, output_tokens: 2 } };
    return route.fulfill({ contentType: 'text/event-stream', body: frames([
      { type: 'response.created', response: { ...response, output: [] } },
      { type: 'response.output_item.done', output_index: 0, item: native },
      { type: 'response.completed', response: { ...response, output: [native] } },
    ]) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Before checkpoint'); await composer.press('Enter');
  await expect(page.getByText('Context compacted', { exact: true })).toHaveCount(1);
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/responses', exact: true }).click();
  await composer.fill('After checkpoint'); await composer.press('Enter');
  await expect(page.getByText('Context compacted', { exact: true })).toHaveCount(2);
  await expect(page.getByText('The saved answer stays visible.', { exact: true })).toBeVisible();
  await expect(page.getByText(/encrypted-(api|native)-checkpoint|openai_compaction/)).toHaveCount(0);
  expect([apiCalls, nativeCalls]).toEqual([1, 1]);
});

test('Activity pager follows streamed items until the user navigates', async ({ page }) => {
  await mockModels(page);
  const append = await mockActivityStream(page, activityFrames('reasoning', 'first', 'First reasoning item.'));

  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Show progress.'); await composer.press('Enter');
  const activity = page.getByRole('region', { name: 'Assistant activity' });
  await expect(activity).toContainText('First reasoning item.');

  await append(lookupActivity);
  await expect(activity).toHaveCount(1);
  await expect(activity).toContainText('2 of 2');
  await expect(activity).toContainText('fixture_lookup');
  const next = activity.getByRole('button', { name: 'Next activity' });
  await expect(next).toBeDisabled();
  await activity.getByRole('button', { name: 'Previous activity' }).click();

  await append([...activityFrames('reasoning', 'last', 'Last reasoning item.'), { type: 'finish-step' }, { type: 'finish', finishReason: 'stop' }], true);
  await expect(activity).toContainText('1 of 3');
  await expect(activity).toContainText('First reasoning item.');
  await next.click();
  await next.click();
  await expect(activity).toContainText('Last reasoning item.');
});

for (const precedingGroup of [false, true]) test(`Trailing activity moves above the final text only after streaming (${precedingGroup ? 'merge' : 'no prior group'})`, async ({ page }) => {
  await mockModels(page);
  const append = await mockActivityStream(page, [
    ...(precedingGroup ? [...activityFrames('text', 'intro', 'Working on it.'), ...activityFrames('reasoning', 'early', 'Earlier reasoning.')] : []),
    ...activityFrames('text', 'final', 'Final answer.'),
  ]);
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Show progress.'); await composer.press('Enter');
  const reply = page.getByRole('article', { name: 'Assistant', exact: true });
  const body = reply.locator('.chat-message-body > *');
  const activity = reply.getByRole('region', { name: 'Assistant activity' });
  const stop = page.getByRole('button', { name: 'Stop', exact: true });
  await expect(reply.getByText('Final answer.', { exact: true })).toBeVisible();

  await append([...lookupActivity, ...activityFrames('reasoning', 'late', 'Late reasoning.')]);
  await expect(body).toHaveText(precedingGroup
    ? ['Working on it.', /Earlier reasoning/, 'Final answer.', /Late reasoning/]
    : ['Final answer.', /Late reasoning/]);
  await expect(stop).toBeVisible();

  await append([{ type: 'finish-step' }, { type: 'finish', finishReason: 'stop' }], true);
  await expect(body).toHaveText(precedingGroup ? ['Working on it.', /Late reasoning/, 'Final answer.'] : [/Late reasoning/, 'Final answer.']);
  await expect(activity).toHaveCount(1);
  const previous = activity.getByRole('button', { name: 'Previous activity' });
  await previous.click();
  await expect(activity).toContainText('fixture_lookup');
  if (precedingGroup) {
    await previous.click();
    await expect(activity).toContainText('Earlier reasoning.');
  }
  await expect(previous).toBeDisabled();
});

test('Gateway chat shares context, keeps composer reasoning through approval, and replays approved results once', async ({ page }) => {
  await withoutDefaultClock(page);
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00.000Z'));
  await mockModels(page);
  const referenceId = 'openai/skill_reference_fixture';
  const inlineId = 'other/skill_inline_fixture';
  const skillCatalogItem = (id: string, name: string) => ({ id, name, description: 'Summarize meeting notes.', object: 'skill' });
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json:
    new URL(route.request().url()).searchParams.get('after') ? { data: [skillCatalogItem(inlineId, 'meeting-notes')], has_more: false }
      : { data: [skillCatalogItem(referenceId, 'Reference skill')], has_more: true, last_id: referenceId } }));
  const writer = new ZipWriter(new BlobWriter('application/zip'));
  await writer.add('meeting-notes/SKILL.md', new TextReader('---\nname: meeting-notes\ndescription: Summarize meeting notes.\n---\n\n# Notes\n'));
  const zipBytes = Buffer.from(await (await writer.close()).arrayBuffer());
  const archiveRequests: string[] = [];
  await page.route('**/gateway/v1/skills/*/*/content', route => {
    const path = new URL(route.request().url()).pathname;
    archiveRequests.push(path);
    return route.fulfill({ contentType: 'application/zip', body: zipBytes });
  });
  const requests: { messages: { role: string; parts: { text?: string; toolCallId?: string; output?: unknown }[] }[];
    tools?: { name: string }[]; reasoning?: string; providerMetadata?: unknown }[] = [];
  const privateText = 'An archived juniper garden';
  const catalogTool = 'local_ai_models_search';
  const historyTool = 'local_conversations_search_text';
  const betaHeaders: (string | null)[] = [];
  await page.route('**/gateway/api/chat', async route => {
    requests.push(route.request().postDataJSON());
    betaHeaders.push(await route.request().headerValue('openai-beta'));
    const stream = requests.length === 2 ? [
      { type: 'start', messageId: 'tool-batch' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId: 'catalog-call', toolName: catalogTool, input: { query: 'imager, image', limit: 5 }, dynamic: true },
      { type: 'tool-approval-request', toolCallId: 'catalog-call', approvalId: 'catalog-review', signature: 'fixture-catalog-signature' },
      { type: 'reasoning-start', id: 'thought' }, { type: 'reasoning-delta', id: 'thought', delta: 'Check past conversations next.' },
      { type: 'reasoning-end', id: 'thought' },
      { type: 'tool-input-available', toolCallId: 'history-call', toolName: historyTool, input: { query: 'archiv, gard' }, dynamic: true },
      { type: 'tool-approval-request', toolCallId: 'history-call', approvalId: 'history-review', signature: 'fixture-history-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
      : requests.length === 3 ? sse('Chat reply 3', 3).replace(/^data: [^\n]+\n\n/, '')
        : sse(`Chat reply ${requests.length}`, requests.length);
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: stream });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  async function send(text: string) { await composer.fill(text); await composer.press('Enter'); }
  await send(privateText);
  await expect(page.getByText('Chat reply 1', { exact: true })).toBeVisible();
  expect(requests[0].tools).toBeUndefined();
  expect(requests[0].providerMetadata).toEqual({ openai: { include: ['reasoning.encrypted_content'] } });
  expect(requests[0]).not.toHaveProperty('reasoning');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(page.getByText('Chat reply 1', { exact: true })).toHaveCount(0);
  await chooseChatModel(page);

  const settingsButton = page.getByRole('button', { name: 'Chat settings', exact: true });
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const contextButton = page.getByRole('button', { name: 'View context', exact: true });
  const reasoning = page.getByRole('combobox', { name: 'Reasoning level', exact: true });
  const chooseReasoning = async (label: string) => {
    if (await reasoning.evaluate(el => el.tagName === 'SELECT')) await reasoning.selectOption({ label });
    else {
      await reasoning.click();
      await page.getByRole('option', { name: label, exact: true }).click();
    }
  };
  await expect(settingsButton).toHaveText('');
  await expect(contextButton).toHaveText('');
  const sendButton = page.getByRole('button', { name: 'Send', exact: true });
  await expect(sendButton).toBeVisible();
  const contextBox = (await contextButton.boundingBox())!;
  const reasoningBox = (await reasoning.boundingBox())!;
  const sendBox = (await sendButton.boundingBox())!;
  const dictateBox = await page.getByRole('button', { name: 'Dictate', exact: true }).boundingBox({ timeout: 100 }).catch(() => null);
  expect(reasoningBox.x + reasoningBox.width).toBeLessThanOrEqual(contextBox.x);
  expect((dictateBox ?? sendBox).x - contextBox.x - contextBox.width).toBeLessThan(12);
  expect(sendBox.x).toBeGreaterThan(contextBox.x);
  await reasoning.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Reasoning level');
  await settingsButton.click();
  const general = settings.getByRole('tabpanel', { name: 'General' });
  await expect(general.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible();
  const delay = general.getByRole('slider');
  await expect(delay).toHaveValue('40');
  await delay.press('End');
  await expect(delay).toHaveValue('1000');
  await settings.getByRole('tab', { name: 'General' }).press('ArrowRight');
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  const ai = settings.getByRole('switch', { name: 'Artificial Intelligence' });
  const history = settings.getByRole('switch', { name: 'Chat History' });
  await expect(settings.getByText('Chat History shares text', { exact: false })).toHaveCount(0);
  await expect(ai).not.toBeChecked();
  await expect(history).not.toBeChecked();
  await ai.check(); await history.check();
  await settings.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  await settings.getByLabel('Service tier', { exact: true }).selectOption('flex');
  await settings.getByRole('switch', { name: 'Reasoning', exact: true }).check();
  await settings.getByLabel('Effort', { exact: true }).selectOption('xhigh');
  await settings.getByLabel('Context', { exact: true }).selectOption('all_turns');
  await settings.getByRole('button', { name: 'Add compaction rule', exact: true }).click();
  await settings.getByRole('spinbutton', { name: 'Compaction threshold', exact: true }).fill('4096');
  await settings.getByRole('switch', { name: 'Multi-agent', exact: true }).check();
  await settings.getByRole('spinbutton', { name: 'Maximum concurrent subagents', exact: true }).fill('4');
  await settings.getByRole('switch', { name: 'Web search', exact: true }).check();
  await settings.getByLabel('Allowed web domains', { exact: true }).fill('example.org\nexample.net');
  await settings.getByRole('switch', { name: 'Include web sources', exact: true }).check();
  await settings.getByRole('switch', { name: 'Shell', exact: true }).check();
  const picker = settings.getByRole('combobox', { name: 'Shell skills', exact: true });
  await expect(picker.locator('option', { hasText: 'Reference skill' })).toHaveCount(1);
  await picker.selectOption(referenceId);
  const removeReference = settings.getByRole('button', { name: 'Remove skill Reference skill', exact: true });
  await expect(removeReference).toBeVisible();
  await expect(picker.locator('option', { hasText: 'Reference skill' })).toHaveCount(0);
  await removeReference.click();
  await picker.selectOption(referenceId);
  await expect(picker.locator('option', { hasText: 'meeting-notes' })).toHaveCount(1);
  await picker.selectOption(inlineId);
  await expect(settings.getByRole('button', { name: 'Remove skill meeting-notes', exact: true })).toBeVisible();
  expect(archiveRequests).toEqual([`/gateway/v1/skills/${inlineId}/content`]);
  await expect(settings.getByLabel('OpenAI skill ID', { exact: true })).toHaveCount(0);
  await expect(settings.getByLabel('Inline Shell skill ZIP', { exact: true })).toHaveCount(0);
  await settings.getByRole('switch', { name: 'Text editor', exact: true }).check();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  const badges = page.getByRole('list', { name: 'Active chat context' });
  await expect(badges.getByText('Artificial Intelligence', { exact: true })).toBeVisible();
  await expect(badges.getByText('Chat History', { exact: true })).toBeVisible();

  await contextButton.click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  const contextParts = requests[0].messages[0].parts.map(part => part.text ?? '');
  const [system, user] = contextParts.filter(text => text.startsWith('{')).map(text => JSON.parse(text));
  const systemPanel = context.getByRole('tabpanel', { name: 'System' });
  await systemPanel.getByRole('button', { name: 'Expand all' }).click();
  await expect(systemPanel.getByRole('tree', { name: 'JSON' })).toContainText(system.systemInformation.timezone);
  await context.getByRole('tab', { name: 'System', exact: true }).press('ArrowRight');
  await context.getByRole('tab', { name: 'Instructions', exact: true }).press('ArrowRight');
  await expect(context.getByRole('tabpanel', { name: 'User' }).getByRole('tree', { name: 'JSON' })).toContainText(user.preferredLanguage);
  await context.getByRole('tab', { name: 'User', exact: true }).press('End');
  const toolPanel = context.getByRole('tabpanel', { name: /^Tools \(\d+\)$/ });
  await expect(toolPanel.getByRole('heading', { name: historyTool, exact: true })).toBeVisible();
  const catalogCard = toolPanel.locator('section').filter({ has: page.getByRole('heading', { name: catalogTool, exact: true }) });
  await expect(catalogCard).toContainText('Search models and capabilities');
  await catalogCard.getByText('Input schema').click();
  await catalogCard.getByRole('button', { name: 'Expand all' }).click();
  await expect(catalogCard.getByRole('tree', { name: 'JSON' })).toContainText('query');
  await context.getByRole('button', { name: 'Close' }).click();
  await chooseReasoning('Medium');
  await send('Find earlier conversations and current models.');
  const review = page.getByRole('dialog', { name: 'Tool', exact: true });
  await expect(review).toBeVisible();
  await expect(review).not.toContainText('imagerouter/a/b');
  expect(requests.length).toBe(2);
  expect(requests[1]).not.toHaveProperty('clientToolResultApproval');
  expect(requests[1].reasoning).toBe('medium');
  expect(JSON.stringify(requests[1])).not.toContain(privateText);
  expect(requests[1].messages.filter(message => message.role === 'system')).toHaveLength(1);
  expect(requests[1].messages[0].parts.map(part => part.text)).toEqual(contextParts);
  await review.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(review).toContainText(historyTool);
  await expect(review).not.toContainText(privateText);
  expect(requests).toHaveLength(2);
  await expect(review).toContainText('archiv, gard');
  await review.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Chat reply 3', { exact: true })).toBeVisible();
  expect(requests).toHaveLength(3);
  expect(requests[2].reasoning).toBe('medium');
  expect(betaHeaders).toEqual([null, 'responses_multi_agent=v1', 'responses_multi_agent=v1']);
  for (const request of requests.slice(1)) expect(request.providerMetadata).toEqual({ openai: {
    service_tier: 'flex', reasoning: { effort: 'xhigh', context: 'all_turns', summary: 'auto', mode: 'standard' },
    context_management: [{ type: 'compaction', compact_threshold: 4096 }], multi_agent: { enabled: true, max_concurrent_subagents: 4 },
    include: ['reasoning.encrypted_content', 'web_search_call.action.sources'], tools: [
      { type: 'web_search', search_context_size: 'medium', filters: { allowed_domains: ['example.org', 'example.net'] } },
      { type: 'shell', environment: { type: 'container_auto', skills: [
        { type: 'skill_reference', skill_id: 'skill_reference_fixture' },
        { type: 'inline', name: 'meeting-notes', description: 'Summarize meeting notes.',
          source: { type: 'base64', media_type: 'application/zip', data: expect.stringMatching(/^UEsDB/) } },
      ] } },
      { type: 'apply_patch' },
    ],
  } });
  expect(requests[2].messages.at(-1)?.parts).toEqual(expect.arrayContaining([
    expect.objectContaining({ toolCallId: 'catalog-call', approval: { id: 'catalog-review', signature: 'fixture-catalog-signature', approved: true },
      output: { content: [], structuredContent: { data: [expect.objectContaining({ id: 'imagerouter/a/b' })] } } }),
    expect.objectContaining({ toolCallId: 'history-call', approval: { id: 'history-review', signature: 'fixture-history-signature', approved: true },
      output: { content: [], structuredContent: expect.objectContaining({
      results: [expect.objectContaining({ snippet: privateText })],
    }) } }),
  ]));
  expect(requests[2].messages.filter(message => message.role === 'system')).toHaveLength(1);
  const activity = page.getByRole('region', { name: 'Assistant activity' });
  await expect(activity).toHaveCount(1);
  await expect(activity).toContainText(historyTool);
  await expect(activity).toContainText('3 of 3');
  await expect(activity.getByRole('tab', { name: 'Input' })).toHaveAttribute('aria-selected', 'true');
  await activity.getByRole('tab', { name: 'Structured' }).click();
  await activity.getByRole('button', { name: 'Previous activity' }).click();
  await expect(activity).toContainText('Check past conversations next.');
  await expect(activity.getByRole('tablist')).toHaveCount(0);
  await activity.getByRole('button', { name: 'Previous activity' }).click();
  await expect(activity).toContainText(catalogTool);
  await expect(activity.getByRole('tab', { name: 'Input' })).toHaveAttribute('aria-selected', 'true');

  await settingsButton.click();
  await settings.getByRole('tab', { name: 'Tools' }).click();
  await settings.getByRole('tab', { name: /^Local(?: \(\d+\))?$/ }).click();
  await history.uncheck();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await chooseReasoning('Default');
  await send('Continue without the history plugin.');
  await expect(page.getByText('Chat reply 4', { exact: true })).toBeVisible();
  expect(requests[3].tools).toHaveLength(5);
  expect(requests[3]).not.toHaveProperty('reasoning');
  expect(JSON.stringify(requests[3])).not.toContain(privateText);
  expect(JSON.stringify(requests[3])).not.toContain('history-call');
  expect(requests[3].messages.filter(message => message.role === 'system')).toHaveLength(1);
  await chooseReasoning('Low');
  await page.reload();
  await expect.poll(() => reasoning.evaluate(el => el instanceof HTMLSelectElement
    ? el.selectedOptions[0]?.textContent : el.textContent?.trim())).toBe('Low');
});

async function openRoute(page: Page, group?: 'Gateway' | 'Direct' | 'Decisions') {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Route', exact: true }).press('ArrowRight');
  if (group) await page.getByRole('menuitem', { name: group, exact: true }).press('ArrowRight');
}

async function openProviderOptions(page: Page, group?: 'Language' | 'Realtime' | 'Skills') {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Providers', exact: true }).press('ArrowRight');
  if (group) await page.getByRole('menuitem', { name: new RegExp(`^${group}( |$)`) }).press('ArrowRight');
}

const providerCheckbox = (page: Page, name: string) => page.getByRole('menuitemcheckbox', { name, exact: true });

test('Realtime provider menu shows Google, OpenAI, and SpaceXSI by their catalog names', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model, type: 'language' },
    ...['google/gemini-2.5-flash-native-audio-preview', 'openai/gpt-realtime-mini', 'spacexsi/grok-voice-latest']
      .map(id => ({ id, type: 'audio', tags: ['realtime'] })),
  ] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await openProviderOptions(page, 'Realtime');
  const realtime = page.getByRole('menu', { name: 'Realtime (3/3)', exact: true });
  await expect(realtime.getByRole('menuitemcheckbox')).toHaveCount(3);
  for (const name of ['Google', 'OpenAI', 'SpaceXSI']) {
    await expect(realtime.getByRole('menuitemcheckbox', { name, exact: true })).toBeVisible();
  }
});

test('active providers filter new chat models by type and default to enabled for a newly added BYOK provider', async ({ page }) => {
  await page.route('**/gateway/v1/models', async route => route.fulfill({ json: { data: [
    { id: model, type: 'language', name: 'Current Input Model' },
    { id: 'openai/gpt-5-nano', type: 'language', name: 'Another Input Model' },
    { id: 'openai/gpt-realtime-mini', type: 'audio', name: 'Voice Input Model', tags: ['realtime'] },
    ...(await route.request().headerValue('x-anthropic-key') ? [{ id: 'anthropic/claude-example', type: 'language', name: 'New Input Model' }] : []),
  ] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await modelPicker(page).click();
  await page.getByRole('option', { name: 'Current Input Model', exact: true }).click();
  await page.keyboard.press('Escape');

  await openProviderOptions(page, 'Language');
  const openai = providerCheckbox(page, 'OpenAI');
  await expect(openai).toHaveAttribute('aria-checked', 'true');
  await openai.press('Space');
  await expect(openai).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('menuitem', { name: 'Language (0/1)', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await openProviderOptions(page, 'Realtime');
  await expect(openai).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(modelPicker(page)).toHaveText('Current Input Model');
  await modelPicker(page).click();
  await expect(page.getByRole('option', { name: 'Current Input Model', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('option', { name: 'Another Input Model', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'Voice Input Model', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await showSettings(page); await addKey(page, 'Anthropic', 'test-anthropic-key'); await closeSettings(page);
  await openProviderOptions(page, 'Language');
  await expect(providerCheckbox(page, 'Anthropic')).toHaveAttribute('aria-checked', 'true');
  await expect(openai).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Clear model selection' }).click();
  await modelPicker(page).click();
  await expect(page.getByRole('option', { name: 'Current Input Model', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'New Input Model', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.reload();
  // Without a vault passphrase, BYOK keys are in-memory; provider preferences are not.
  await showSettings(page); await addKey(page); await closeSettings(page);
  await openProviderOptions(page, 'Language');
  await expect(openai).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await openCatalog(page, 'Models');
  await expect(page.getByRole('heading', { name: 'Another Input Model', exact: true })).toBeVisible();
});

test('multi-model caption follows type-specific provider visibility and retained selections', async ({ page }) => {
  const mirror = 'browseruse/gpt-4.1-mini';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model, type: 'language', name: 'OpenAI Mini' },
    { id: 'openai/gpt-5-nano', type: 'language', name: 'OpenAI Nano' },
    { id: mirror, type: 'language', name: 'BrowserUse Mini' },
    { id: 'openai/gpt-realtime-mini', type: 'audio', tags: ['realtime'] },
  ] } }));
  await page.goto('/');
  await connectLaunchFixture(page);

  const picker = modelPicker(page);
  const browserModel = page.getByRole('option', { name: 'BrowserUse Mini', exact: true });
  const prefixed = `${model}, gpt-5-nano`;
  const short = 'gpt-4.1-mini, gpt-5-nano';
  async function toggle(group: 'Language' | 'Realtime', name: string, enabled: boolean) {
    await openProviderOptions(page, group);
    const provider = providerCheckbox(page, name);
    await expect(provider).toHaveAttribute('aria-checked', String(!enabled));
    await provider.press('Space');
    await expect(provider).toHaveAttribute('aria-checked', String(enabled));
    await page.keyboard.press('Escape');
  }

  await picker.click();
  await page.getByRole('option', { name: 'OpenAI Mini', exact: true }).click();
  await page.getByRole('option', { name: 'OpenAI Nano', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveText(prefixed);

  await toggle('Realtime', 'OpenAI', false);
  await expect(picker).toHaveText(prefixed);
  await toggle('Language', 'BrowserUse', false);
  await expect(picker).toHaveText(short);
  await expect(picker).toHaveAccessibleDescription(short);
  await picker.click();
  await expect(browserModel).toHaveCount(0);
  await page.keyboard.press('Escape');

  await toggle('Language', 'BrowserUse', true);
  await expect(picker).toHaveText(prefixed);
  await picker.click();
  await browserModel.click();
  await page.keyboard.press('Escape');
  await toggle('Language', 'BrowserUse', false);
  await expect(picker).toHaveText(`${prefixed}, ${mirror}`);
  await picker.click();
  await expect(browserModel).toHaveAttribute('aria-selected', 'true');
  await browserModel.click();
  await expect(browserModel).toHaveCount(0);
  await expect(picker).toHaveText(short);
});

test('active providers show a flat type-specific checklist on media pages', async ({ page }) => {
  const media = [
    { heading: 'Images', id: 'openai/gpt-image-1', type: 'image', name: 'Provider Image Fixture' },
    { heading: 'Videos', id: 'openai/sora-2', type: 'video', name: 'Provider Video Fixture' },
    { heading: 'Speech', id: 'openai/gpt-4o-mini-tts', type: 'speech', name: 'Provider Speech Fixture' },
    { heading: 'Transcriptions', id: 'openai/whisper-1', type: 'transcription', name: 'Provider Transcription Fixture' },
  ];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, ...media] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  for (const { heading, name } of media) await test.step(heading, async () => {
    await page.getByRole('button', { name: heading, exact: true }).click();
    await expect(page.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
    await expect(modelPicker(page)).toBeEnabled();
    await openProviderOptions(page);
    await expect(page.getByRole('menuitem', { name: /^Language/ })).toHaveCount(0);
    const openai = providerCheckbox(page, 'OpenAI');
    await expect(openai).toHaveAttribute('aria-checked', 'true');
    await openai.click();
    await expect(openai).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await expect(modelPicker(page)).toHaveText('No model available');
    await openProviderOptions(page);
    await expect(openai).toHaveAttribute('aria-checked', 'false');
    await openai.press('Enter');
    await expect(openai).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await modelPicker(page).click();
    await expect(page.getByRole('option', { name, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
  });
});

test('active providers find skills across pages and hide only unselected remote skills in the chat picker', async ({ page }) => {
  const selected = { id: 'openai/skill_first', name: 'Keep selected skill', description: 'First skill.' };
  const hidden = { id: 'openai/skill_second', name: 'Hide unselected skill', description: 'Second skill.' };
  const unrelated = { id: 'anthropic/skill_third', name: 'Another provider skill', description: 'Later page.' };
  const cursors: (string | null)[] = [];
  await mockModels(page);
  await page.route('**/gateway/v1/skills?*', route => {
    const cursor = new URL(route.request().url()).searchParams.get('after');
    cursors.push(cursor);
    return route.fulfill({ json: cursor ? { data: [unrelated], has_more: false }
      : { data: [selected, hidden], has_more: true, last_id: hidden.id } });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await openProviderOptions(page, 'Skills');
  await expect(providerCheckbox(page, 'Anthropic')).toHaveAttribute('aria-checked', 'true');
  expect(cursors).toEqual([null, hidden.id]);
  await page.keyboard.press('Escape');

  const settings = await showChatSkills(page);
  const selectedSwitch = settings.getByRole('switch', { name: selected.name, exact: true });
  await selectedSwitch.check();
  await closeSettings(page);
  await openProviderOptions(page, 'Skills');
  await providerCheckbox(page, 'OpenAI').press('Space');
  await page.keyboard.press('Escape');
  await showChatSkills(page);
  await expect(selectedSwitch).toBeChecked();
  await expect(settings.getByRole('switch', { name: hidden.name, exact: true })).toHaveCount(0);
  await expect(settings.getByRole('switch', { name: unrelated.name, exact: true })).toBeVisible();
  await selectedSwitch.click();
  await expect(selectedSwitch).toHaveCount(0);
  await closeSettings(page);

  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await page.getByRole('tab', { name: 'Central', exact: true }).click();
  for (const skill of [selected, hidden, unrelated]) {
    await expect(page.getByRole('heading', { name: skill.name, exact: true })).toBeVisible();
  }
});

test('Images uses explicit routes and persists compatible records only for the current profile', async ({ page }) => {
  const modelId = 'openai/gpt-image-1';
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/l8AAAAASUVORK5CYII=';
  const imageResponse = { images: [png], warnings: [{ type: 'other', message: 'The image was resized.' }],
    response: { modelId, timestamp: '2026-01-01T00:00:00.000Z', headers: { 'x-provider-request-id': 'orchard-request' } },
    providerMetadata: { gateway: { cost: 0 } } };
  const paths: string[] = [];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id: modelId, type: 'image' }] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.route(/\/gateway\/(api\/images|v1\/images\/(edits|generations))$/, async route => {
    expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
    const path = new URL(route.request().url()).pathname.replace('/gateway', '');
    paths.push(path);
    if (path === '/api/images') {
      expect(route.request().postDataJSON()).toEqual({ model: modelId, prompt: 'An orchard', n: 1 });
      await route.fulfill({ json: imageResponse });
    } else if (path.endsWith('/generations')) {
      expect(route.request().postDataJSON()).toEqual({ model: modelId, prompt: 'A harbor', n: 1 });
      await route.fulfill({ json: { created: 1767312000, data: [{ b64_json: png }] } });
    } else {
      expect(route.request().postDataJSON()).toEqual({ model: modelId, prompt: 'Make it brighter', n: 1, images: [
        { image_url: `data:image/png;base64,${png}` }, { image_url: 'https://example.org/reference.png' },
      ] });
      await route.fulfill({ json: { created: 1767398400, data: [{ b64_json: png }], usage: { input_tokens: 4, output_tokens: 8, total_tokens: 12 } } });
    }
  });
  await page.goto('/');
  await showSettings(page); await addKey(page);
  const panel = page.getByRole('region', { name: 'Vault', exact: true });
  await panel.getByRole('button', { name: 'Enable', exact: true }).click();
  await panel.getByLabel('Password', { exact: true }).fill(passphrase);
  await panel.getByLabel('Confirm password').fill(passphrase);
  await panel.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
  await closeSettings(page);
  await chooseChatModel(page);
  await openRoute(page);
  await expect(page.getByRole('menuitem', { name: 'Images', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitemradio', { name: '/api/images', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(async () => (await indexedDB.databases()).map(db => db.name))).not.toContain('streaik-images');
  const imagesPage = page.getByRole('button', { name: 'Images', exact: true });
  const top = page.getByRole('form', { name: 'Image composer', exact: true });
  const gallery = page.getByRole('region', { name: 'My images' });
  await expect(page.getByRole('heading', { name: 'My images', exact: true })).toHaveCount(0);
  const generated = gallery.getByRole('img', { name: 'Generated image' });
  const choose = async (endpoint: string) => {
    await openRoute(page);
    await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
  };
  await imagesPage.click();
  await expect(page.getByRole('heading', { name: 'Images', exact: true })).toBeVisible();
  await chooseModel(page, 'gpt-image-1');
  await openRoute(page);
  await expect(page.getByRole('menuitemradio', { name: '/api/images', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('menuitemradio', { name: /\/v1\/images\/(generations|edits)/ })).toHaveCount(2);
  await expect(page.getByRole('menuitemradio', { name: '/api/chat', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: /^(Gateway|Direct|Images)$/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const defaultSettings = await showSettings(page);
  const general = defaultSettings.getByRole('tabpanel', { name: 'General', exact: true });
  await expect(general.getByLabel('Image route', { exact: true })).toHaveCount(0);
  await expect(general.getByLabel('Transcription route', { exact: true })).toHaveCount(0);
  await closeSettings(page);
  await top.getByRole('textbox', { name: 'Image prompt' }).fill('An orchard');
  await expect(page.getByRole('textbox', { name: 'Image prompt' })).toHaveCount(1);
  await top.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(generated).toHaveCount(1);
  await expect(page.getByText('The image was resized.', { exact: true })).toBeVisible();
  const orchard = gallery.getByRole('button', { name: 'Open image preview' }).first();
  await expect(orchard).toContainText(modelId);
  await expect(orchard.getByTitle('Gateway cost', { exact: true })).toHaveText('0.00');
  await orchard.press('Enter');
  const imagePreview = page.getByRole('dialog', { name: 'Image preview' });
  const previewTab = imagePreview.getByRole('tab', { name: 'image/png', exact: true });
  await expect(previewTab).toHaveAttribute('aria-selected', 'true');
  await expect(imagePreview.getByRole('img', { name: 'Generated image' })).toHaveAttribute('src', `data:image/png;base64,${png}`);
  await expect(imagePreview.getByRole('tabpanel', { name: 'image/png' }).getByTitle('Gateway cost', { exact: true })).toBeVisible();
  const [imageDownload] = await Promise.all([page.waitForEvent('download'), imagePreview.getByRole('link', { name: 'Download' }).click()]);
  expect(imageDownload.suggestedFilename()).toBe('streaik-image.png');
  await previewTab.press('ArrowRight');
  const headersTab = imagePreview.getByRole('tab', { name: 'Headers', exact: true });
  await expect(headersTab).toBeFocused();
  await expect(headersTab).toHaveAttribute('aria-selected', 'true');
  await expect(imagePreview.getByTitle('Gateway cost', { exact: true })).toHaveCount(0);
  const headerPanel = imagePreview.getByRole('tabpanel', { name: 'Headers', exact: true });
  await expect(headerPanel).toContainText('orchard-request');
  await headerPanel.getByRole('searchbox').fill('does-not-exist');
  await expect(headerPanel).not.toContainText('orchard-request');
  await headersTab.press('Escape');
  await expect(imagePreview).toBeHidden();
  await expect(orchard).toBeFocused();
  await expect(top.getByRole('textbox', { name: 'Image prompt' })).toHaveValue('');
  await choose('/v1/images/generations');
  await top.getByRole('textbox', { name: 'Image prompt' }).fill('A harbor');
  await top.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(generated).toHaveCount(2);
  const harbor = gallery.getByRole('button', { name: 'Open image preview' }).first();
  await expect(harbor.getByTitle('Gateway cost', { exact: true })).toHaveCount(0);
  await harbor.click();
  await expect(previewTab).toHaveAttribute('aria-selected', 'true');
  await expect(headersTab).toHaveCount(0);
  await imagePreview.getByRole('button', { name: 'Close' }).click();
  await choose('/v1/images/edits');
  await expect(page.getByText('Add a reference image to edit.')).toBeVisible();
  await top.getByRole('textbox', { name: 'Image prompt' }).fill('Make it brighter');
  await expect(top.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await expect(top.getByRole('button', { name: 'Files', exact: true })).toHaveCount(0);
  await top.getByRole('button', { name: 'Add attachments' }).click();
  const attachments = page.getByRole('menu', { name: 'Add attachments', exact: true });
  await attachments.getByRole('menuitem', { name: 'Files', exact: true }).click();
  const picking = page.waitForEvent('filechooser');
  await page.getByRole('menu', { name: 'Files', exact: true }).getByRole('menuitem', { name: 'Select', exact: true }).click();
  await (await picking).setFiles({ name: 'seed.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await top.getByRole('button', { name: 'Add attachments' }).click();
  await attachments.getByRole('menuitem', { name: 'Link', exact: true }).click();
  const addLink = page.getByRole('dialog', { name: 'Link', exact: true });
  await addLink.getByLabel('URL', { exact: true }).fill('https://example.org/reference.png');
  await addLink.getByRole('button', { name: 'Add', exact: true }).click();
  await top.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(generated).toHaveCount(3);
  await expect(top.getByRole('button', { name: 'Add attachments' })).toBeEnabled();
  expect(paths).toEqual(['/api/images', '/v1/images/generations', '/v1/images/edits']);

  const records = await page.evaluate(() => new Promise<any[]>((resolve, reject) => {
    const open = indexedDB.open('streaik-images');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('images');
      const request = tx.objectStore('images').getAll();
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
  expect(records).toHaveLength(3);
  expect(records).toContainEqual({ id: expect.any(String), imageResponse });
  expect(records).toContainEqual({ id: expect.any(String), imageResponse: {
    images: [`data:image/png;base64,${png}`], warnings: [], response: { modelId, timestamp: '2026-01-03T00:00:00.000Z' },
    usage: { inputTokens: 4, outputTokens: 8, totalTokens: 12 },
  } });
  await page.reload();
  await page.getByRole('dialog', { name: 'Unlock', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
  await imagesPage.click();
  await expect(gallery).toBeVisible();
  await expect(generated).toHaveCount(3);
  await top.getByRole('textbox', { name: 'Image prompt' }).fill('Do not generate while locked');
  await expect(top.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await openRoute(page);
  await expect(page.getByRole('menuitemradio', { name: '/v1/images/edits', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  const settings = await showSettings(page, 'API keys');
  await settings.getByLabel('Password', { exact: true }).fill(passphrase);
  await settings.getByRole('button', { name: 'Unlock vault', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
  await closeSettings(page);
  await imagesPage.click();
  await expect(generated).toHaveCount(3);
  await openRoute(page);
  await expect(page.getByRole('menuitemradio', { name: '/v1/images/edits', exact: true })).toHaveAttribute('aria-checked', 'true');
});

test('OpenAI image settings emit native options', { tag: '@provider-forms' }, async ({ page }) => {
  const imageModel = 'openai/gpt-image-1';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id: imageModel, type: 'image' }] } }));
  await page.route('**/gateway/api/images', route => route.fulfill({ json: { images: [], warnings: [] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await chooseModel(page, 'gpt-image-1');

  await page.getByRole('button', { name: 'Image settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Image settings' });
  await settings.getByLabel('Image size').fill('1024x1024');
  await settings.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  await settings.getByLabel('Quality').selectOption('high');
  await settings.getByLabel('Output format').selectOption('webp');
  await settings.getByRole('button', { name: 'Save image settings', exact: true }).click();

  await page.getByRole('textbox', { name: 'Image prompt', exact: true }).fill('A blue bird');
  const request = page.waitForRequest('**/gateway/api/images');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const { n, size, providerOptions } = (await request).postDataJSON();
  const output = { n, size, ...providerOptions.openai };
  expect(output).toEqual({ n: 1, size: '1024x1024', quality: 'high', output_format: 'webp' });
  assertFormOutput({ provider: 'openai', type: 'image', model: imageModel, route: '/api/images' }, output);
});

test('Images settings set the request count and show matching gallery shimmers beneath one composer', async ({ page }) => {
  const values: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const imageModel = 'openai/gpt-image-1';
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/l8AAAAASUVORK5CYII=';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id: imageModel, type: 'image' }] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.route('**/gateway/api/images', async route => {
    const body = route.request().postDataJSON();
    values.push(body);
    if (values.length === 1) await held;
    await route.fulfill({ json: { images: Array(body.n).fill(png), warnings: [], response: { modelId: imageModel, timestamp: new Date().toISOString() } } });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const chatPicker = await modelPicker(page).boundingBox();
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Images', exact: true })).toBeVisible();
  const picker = modelPicker(page);
  await expect(picker).toBeEnabled();
  const imagePicker = await picker.boundingBox();
  expect(imagePicker?.x).toBeCloseTo(chatPicker!.x, 0);
  expect(imagePicker?.y).toBeCloseTo(chatPicker!.y, 0);
  await chooseModel(page, 'gpt-image-1');
  const prompt = page.getByRole('textbox', { name: 'Image prompt', exact: true });
  await expect(prompt).toHaveCount(1);
  const settingsButton = page.getByRole('button', { name: 'Image settings', exact: true });
  await settingsButton.click();
  const settings = page.getByRole('dialog', { name: 'Image settings' });
  await settings.getByLabel('Image size').fill('1024x1024');
  await settings.getByLabel('Number of images').fill('3');
  await settings.getByLabel('Max images per call').fill('2');
  await settings.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  await settings.getByLabel('Quality').selectOption('high');
  await settings.getByLabel('Output format').selectOption('png');
  await settings.getByRole('button', { name: 'Save image settings', exact: true }).click();
  await prompt.fill('A blue bird');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const gallery = page.getByRole('region', { name: 'My images' });
  const shimmers = gallery.locator('.image-shimmer');
  await expect(shimmers).toHaveCount(3);
  const sizes = await shimmers.evaluateAll(tiles => tiles.map(tile => [tile.clientWidth, tile.clientHeight]));
  expect(sizes.every(([width, height]) => width > 0 && width === height && width === sizes[0][0])).toBeTruthy();
  release();
  const images = gallery.getByRole('img', { name: 'Generated image' });
  await expect(images).toHaveCount(3);
  await expect(shimmers).toHaveCount(0);
  const completed = await images.first().boundingBox();
  expect(completed?.width).toBeCloseTo(sizes[0][0], 0);
  expect(completed?.height).toBeCloseTo(sizes[0][1], 0);
  expect(values).toEqual([2, 1].map(n => ({ model: imageModel, prompt: 'A blue bird', n, size: '1024x1024', providerOptions: { openai: { quality: 'high', output_format: 'png' } } })));
  await settingsButton.click();
  await expect(settings.getByLabel('Number of images')).toHaveValue('3');
  await settings.getByRole('button', { name: 'Restore defaults' }).click();
  await expect(settings.getByLabel('Number of images')).toHaveValue('1');
  await expect(settings.getByLabel('Image size')).toHaveValue('');
  await settings.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  await expect(settings.getByLabel('Quality')).toHaveValue('');
  await settings.getByRole('button', { name: 'Save image settings', exact: true }).click();
});

test('Images clears shimmers on stop and on gateway failure while retaining the prompt', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const imageModel = 'openai/gpt-image-1';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id: imageModel, type: 'image' }] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  let fail!: () => void;
  const failure = new Promise<void>(resolve => { fail = resolve; });
  await page.route('**/gateway/api/images', async route => {
    const { prompt } = route.request().postDataJSON();
    if (prompt === 'Stop this one') return;
    await failure;
    await route.fulfill({ status: 502 });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  const prompt = page.getByRole('textbox', { name: 'Image prompt' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const shimmers = page.locator('.image-shimmer');
  await chooseModel(page, 'gpt-image-1');
  await prompt.fill('Stop this one');
  await send.click();
  await expect(shimmers).toHaveCount(1);
  expect(await shimmers.evaluate(tile => getComputedStyle(tile, '::after').animationName)).toBe('none');
  const stop = page.getByRole('button', { name: 'Stop', exact: true });
  await expect(stop).toHaveText('');
  await expect(stop.locator('svg.lucide-square')).toBeVisible();
  await stop.click();
  await expect(shimmers).toHaveCount(0);
  await expect(prompt).toHaveValue('Stop this one');
  await prompt.fill('Fail this one');
  await send.click();
  await expect(shimmers).toHaveCount(1);
  fail();
  await expect(shimmers).toHaveCount(0);
  await expect(prompt).toHaveValue('Fail this one');
  await expect(page.getByRole('alert')).toContainText('HTTP 502');
});

const imagePng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/l8AAAAASUVORK5CYII=';
const imagen = 'google/imagen-4';
const gptImage1 = 'openai/gpt-image-1';
const gptImage2 = 'openai/gpt-image-2';

test('Images gives a Google model OpenAI General settings on v1, without restoring the obsolete Google format', async ({ page }) => {
  const gemini = 'google/gemini-2.5-flash-image';
  const requests: unknown[] = [];
  await page.addInitScript(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik.images.settings.v1:${scope}`, JSON.stringify({
      n: 1, aspectRatio: '16:9', byProvider: { google: { output_format: 'png' } },
    }));
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: gemini, name: 'Gemini Image', type: 'image' },
  ] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.route(/\/gateway\/(api\/images|v1\/images\/generations)$/, route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: route.request().url().endsWith('/api/images')
      ? { images: [imagePng], warnings: [], response: { modelId: gemini, timestamp: new Date().toISOString() } }
      : { data: [{ b64_json: imagePng }] } });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'Google', 'test-google-key'); await closeSettings(page);
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await chooseModel(page, 'Gemini Image');
  const composer = page.getByRole('form', { name: 'Image composer' });
  for (const [index, endpoint] of ['/api/images', '/v1/images/generations'].entries()) {
    await openRoute(page);
    await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
    await composer.getByRole('button', { name: 'Image settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Image settings' });
    await expect(settings.getByRole('tab', { name: 'Google', exact: true })).toHaveCount(0);
    if (index === 0) {
      await expect(settings.getByLabel('Aspect ratio')).toHaveValue('16:9');
      await expect(settings.getByLabel('Output format')).toHaveCount(0);
    } else {
      await expect(settings.getByLabel('Aspect ratio')).toHaveCount(0);
      await expect(settings.getByLabel('Output format')).toHaveValue('');
      await settings.getByLabel('Quality').selectOption('high');
    }
    await settings.getByRole('button', { name: 'Save image settings', exact: true }).click();
    await composer.getByRole('textbox', { name: 'Image prompt' }).fill('Draw a tree');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Generated image' })).toHaveCount(index + 1);
  }
  expect(requests).toEqual([
    { model: gemini, prompt: 'Draw a tree', n: 1, aspectRatio: '16:9' },
    { model: gemini, prompt: 'Draw a tree', n: 1, quality: 'high' },
  ]);
});

test('Images merges the v1 General form and OpenRouter tab as a flat body for generation and edits', async ({ page }) => {
  const routerModel = 'openrouter/vendor/image';
  const requests: unknown[] = [];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: routerModel, name: 'OpenRouter test model', type: 'image' }, { id: gptImage2, name: 'GPT Image 2', type: 'image' },
  ] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.route(/\/gateway\/v1\/images\/(generations|edits)$/, route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({ json: { data: Array(body.n).fill({ b64_json: imagePng }) } });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await addKey(page, 'OpenRouter', 'test-open-router-key'); await closeSettings(page);
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await openRoute(page, 'Decisions');
  await page.getByRole('menuitemradio', { name: 'Off', exact: true }).click();
  await chooseModel(page, 'OpenRouter test model');
  const selectRoute = async (endpoint: string) => {
    await openRoute(page);
    await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
  };
  const composer = page.getByRole('form', { name: 'Image composer' });
  const settingsButton = composer.getByRole('button', { name: 'Image settings' });
  const settings = page.getByRole('dialog', { name: 'Image settings' });
  const general = settings.getByRole('tabpanel', { name: 'General', exact: true });
  const router = settings.getByRole('tabpanel', { name: 'OpenRouter', exact: true });
  const save = settings.getByRole('button', { name: 'Save image settings', exact: true });

  await selectRoute('/v1/images/generations');
  await settingsButton.click();
  await expect(settings.getByRole('tab', { name: 'General', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(general.getByLabel('Max images per call')).toHaveCount(0);
  await expect(general.getByLabel('Seed')).toHaveCount(0);
  await expect(general.getByLabel('Markup image')).toHaveCount(0);
  await expect(general.getByRole('heading', { name: 'Safety', exact: true })).toHaveCount(0);
  await general.getByLabel('Image size').fill('1536x864');
  await general.getByLabel('Number of images').fill('2');
  await general.getByLabel('Quality').selectOption('high');
  await general.getByLabel('Output format').selectOption('webp');
  await general.getByLabel('Output compression').fill('0');
  await settings.getByRole('tab', { name: 'OpenRouter', exact: true }).click();
  await router.getByLabel('Quality').selectOption('low');
  await save.click();

  await chooseModel(page, 'GPT Image 2');
  await settingsButton.click();
  await expect(settings.getByRole('tab')).toHaveCount(1);
  await expect(general.getByLabel('Quality')).toHaveValue('high');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await chooseModel(page, 'OpenRouter test model');

  const send = async (prompt: string, count: number) => {
    await composer.getByRole('textbox', { name: 'Image prompt' }).fill(prompt);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Generated image' })).toHaveCount(count);
  };
  await send('Draw a tree', 2);

  await selectRoute('/v1/images/edits');
  await settingsButton.click();
  await expect(general.getByLabel('Image size')).toHaveValue('1536x864');
  await expect(general.getByLabel('Edit mask')).toBeVisible();
  await expect(general.getByRole('region', { name: 'Markup', exact: true }).getByLabel('Markup image')).toBeVisible();
  await general.getByLabel('Input fidelity').selectOption('high');
  await save.click();
  await composer.getByRole('button', { name: 'Add attachments' }).click();
  await page.getByRole('menu', { name: 'Add attachments', exact: true }).getByRole('menuitem', { name: 'Link', exact: true }).click();
  const link = page.getByRole('dialog', { name: 'Link', exact: true });
  const reference = 'https://example.org/reference.png';
  await link.getByLabel('URL', { exact: true }).fill(reference);
  await link.getByRole('button', { name: 'Add', exact: true }).click();
  await send('Make it brighter', 4);

  const merged = { model: routerModel, n: 2, size: '1536x864', quality: 'low', output_format: 'webp', output_compression: 0 };
  expect(requests).toEqual([
    { ...merged, prompt: 'Draw a tree' },
    { ...merged, prompt: 'Make it brighter', input_fidelity: 'high', images: [{ image_url: reference }] },
  ]);

  await selectRoute('/api/images');
  await settingsButton.click();
  await expect(general.getByLabel('Image size')).toHaveValue('');
  await expect(general.getByLabel('Number of images')).toHaveValue('1');
  await expect(general.getByLabel('Max images per call')).toBeVisible();
  const other = general.getByRole('region', { name: 'Other', exact: true });
  await expect(other.getByLabel('Seed')).toBeVisible();
  await expect(other.getByLabel('Edit mask')).toBeVisible();
  await expect(general.getByLabel('Output format')).toHaveCount(0);
  await expect(settings.getByRole('tab', { name: 'OpenRouter', exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await chooseModel(page, 'GPT Image 2');
  await settingsButton.click();
  await settings.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  const openai = settings.getByRole('tabpanel', { name: 'OpenAI', exact: true });
  await expect(openai.getByRole('region', { name: 'Markup', exact: true }).getByLabel('Markup image')).toBeVisible();
  await expect(openai.getByRole('heading', { name: 'Safety', exact: true })).toHaveCount(0);
});

async function prepareImageDecisions(page: Page, useDirectChat = false) {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model }, { id: 'openai/gpt-6-luna', type: 'decision' },
    { id: imagen, type: 'image', name: 'Imagen' }, { id: gptImage1, type: 'image', name: 'GPT Image 1' },
    { id: gptImage2, type: 'image', name: 'GPT Image 2', description: 'An image editor.' },
    { id: 'openai/other-image', type: 'image', name: 'Other Image' },
    { id: 'imagerouter/vendor/image', type: 'image', name: 'ImageRouter image' },
    { id: 'openrouter/vendor/image', type: 'image', name: 'OpenRouter image' },
  ] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  if (useDirectChat) {
    await page.route('https://api.openai.com/v1/models', route => route.fulfill({ json: { data: [{ id: 'gpt-4.1-mini' }] } }));
    await openRoute(page, 'Direct');
    await page.getByRole('menuitemradio', { name: '/v1/responses', exact: true }).click();
    await chooseChatModel(page);
  }
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(modelPicker(page)).toHaveText('Select models');
  await modelPicker(page).click();
  await expect(page.getByRole('listbox', { name: 'Model' })).toHaveAttribute('aria-multiselectable', 'true');
  await expect(page.getByRole('option', { name: 'gpt-6-luna', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: 'Imagen', exact: true }).click();
  await page.getByRole('option', { name: 'GPT Image 1', exact: true }).click();
  await page.getByRole('option', { name: 'GPT Image 2', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(modelPicker(page)).toHaveText('imagen-4, gpt-image-1, gpt-image-2');
}

test('Images routes checked models through the shared agent and generates with the winner’s settings', async ({ page }) => {
  const calls: string[] = [];
  const requests: unknown[] = [];
  const reference = 'https://example.org/private-reference.png';
  for (const endpoint of ['/v1/decisions', '/api/decisions']) {
    await page.route(`**/gateway${endpoint}`, async route => {
      calls.push(endpoint);
      expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
      const body = route.request().postDataJSON();
      expect(body.model).toBe('openai/gpt-6-luna');
      const v1 = endpoint === '/v1/decisions';
      const question = v1 ? body.questions[0] : body.questions.chat_model;
      expect(question.instructions).toContain('Choose one offered model');
      const choices: Record<string, string> = v1 ? Object.fromEntries(question.choices.map(({ value, description }: { value: string; description: string }) => [value, description])) : question.criteria;
      expect(Object.keys(choices)).toEqual(v1 ? [imagen, gptImage1, gptImage2] : [gptImage1, gptImage2]);
      expect(JSON.parse(choices[gptImage2])).toMatchObject({ provider: 'openai', description: 'An image editor.' });
      const input = v1 ? JSON.parse(body.input) : body.state[0].value;
      expect(JSON.stringify(input)).not.toContain(reference);
      expect(input).toMatchObject(v1
        ? { prompt: 'A blue bird', operation: 'generate', route: '/v1/images/generations', references: 0 }
        : { prompt: 'Make it brighter', operation: 'edit', route: '/v1/images/edits', references: 1 });
      const answer = { type: 'choice', choice: gptImage2 };
      await route.fulfill({ json: { answers: v1 ? [{ ...answer, name: 'chat_model' }] : { chat_model: answer } } });
    });
  }
  await page.route(/\/gateway\/v1\/images\/(edits|generations)$/, async route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    await route.fulfill({ json: { data: Array(body.n).fill({ b64_json: imagePng }) } });
  });
  await prepareImageDecisions(page, true);
  const composer = page.getByRole('form', { name: 'Image composer' });
  const prompt = composer.getByRole('textbox', { name: 'Image prompt' });
  const generated = page.getByRole('img', { name: 'Generated image' });
  const send = async (text: string, count: number) => {
    await prompt.fill(text);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(generated).toHaveCount(count);
    await expect(prompt).toHaveValue('');
  };
  const toggleRouters = async () => {
    await modelPicker(page).click();
    await page.getByRole('option', { name: 'ImageRouter image', exact: true }).click();
    await page.getByRole('option', { name: 'OpenRouter image', exact: true }).click();
    await page.keyboard.press('Escape');
  };
  await toggleRouters();
  await composer.getByRole('button', { name: 'Image settings' }).click();
  const imageSettings = page.getByRole('dialog', { name: 'Image settings' });
  await imageSettings.getByLabel('Number of images').fill('5');
  await imageSettings.getByLabel('Aspect ratio').fill('16:9');
  await expect(imageSettings.getByRole('combobox', { name: 'Image model', exact: true })).toHaveCount(0);
  await expect(imageSettings.getByRole('tab', { name: 'Google', exact: true })).toHaveCount(0);
  await imageSettings.getByRole('tab', { name: 'ImageRouter', exact: true }).click();
  await imageSettings.getByRole('tabpanel', { name: 'ImageRouter', exact: true }).getByLabel('Quality').selectOption('low');
  await imageSettings.getByRole('tab', { name: 'OpenRouter', exact: true }).click();
  await imageSettings.getByRole('tabpanel', { name: 'OpenRouter', exact: true }).getByLabel('Quality').selectOption('medium');
  await imageSettings.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  await imageSettings.getByRole('tabpanel', { name: 'OpenAI', exact: true }).getByLabel('Quality').selectOption('high');
  await imageSettings.getByRole('button', { name: 'Save image settings', exact: true }).click();

  await openRoute(page);
  await page.getByRole('menuitemradio', { name: '/v1/images/generations', exact: true }).click();
  await composer.getByRole('button', { name: 'Image settings' }).click();
  const general = imageSettings.getByRole('tabpanel', { name: 'General', exact: true });
  await expect(general.getByLabel('Quality')).toHaveValue('high');
  await general.getByLabel('Number of images').fill('5');
  await expect(imageSettings.getByRole('tab', { name: 'OpenAI', exact: true })).toHaveCount(0);
  await expect(imageSettings.getByLabel('Edit mask')).toHaveCount(0);
  await expect(imageSettings.getByRole('tab', { name: 'Google', exact: true })).toHaveCount(0);
  await imageSettings.getByRole('tab', { name: 'ImageRouter', exact: true }).click();
  await expect(imageSettings.getByRole('tabpanel', { name: 'ImageRouter', exact: true }).getByLabel('Quality')).toHaveValue('low');
  await imageSettings.getByRole('tab', { name: 'OpenRouter', exact: true }).click();
  await expect(imageSettings.getByRole('tabpanel', { name: 'OpenRouter', exact: true }).getByLabel('Quality')).toHaveValue('medium');
  await imageSettings.getByRole('button', { name: 'Save image settings', exact: true }).click();
  await toggleRouters();
  await send('A blue bird', 5);
  await openRoute(page, 'Decisions');
  await page.getByRole('menuitemradio', { name: '/api/decisions', exact: true }).click();
  await openRoute(page);
  await page.getByRole('menuitemradio', { name: '/v1/images/edits', exact: true }).click();
  await composer.getByRole('button', { name: 'Add attachments' }).click();
  await page.getByRole('menu', { name: 'Add attachments', exact: true }).getByRole('menuitem', { name: 'Link', exact: true }).click();
  const link = page.getByRole('dialog', { name: 'Link', exact: true });
  await link.getByLabel('URL', { exact: true }).fill(reference);
  await link.getByRole('button', { name: 'Add', exact: true }).click();
  await send('Make it brighter', 10);
  expect(requests).toEqual([
    { model: gptImage2, prompt: 'A blue bird', n: 5, quality: 'high' },
    { model: gptImage2, prompt: 'Make it brighter', n: 5, quality: 'high', images: [{ image_url: reference }] },
  ]);
  await openRoute(page, 'Decisions');
  await page.getByRole('menuitemradio', { name: 'Off', exact: true }).click();
  await modelPicker(page).click();
  await expect(page.getByRole('listbox', { name: 'Model' })).not.toHaveAttribute('aria-multiselectable', 'true');
  await page.getByRole('option', { name: 'GPT Image 1', exact: true }).click();
  await expect(page.getByRole('listbox', { name: 'Model' })).toBeHidden();
  await openRoute(page);
  await page.getByRole('menuitemradio', { name: '/v1/images/generations', exact: true }).click();
  await send('Use a manual pick', 15);
  expect(requests.at(-1)).toMatchObject({ model: gptImage1 });
  expect(calls).toEqual(['/v1/decisions', '/api/decisions']);

  await openCatalog(page, 'Models');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Route', exact: true })).toHaveCount(0);
});

const geminiSpeech = 'google/gemini-3.8-flash-tts';
const openaiSpeech = 'openai/gpt-4o-mini-tts';
async function prepareSpeech(page: Page, extraModels: { id: string; type: string; name: string; tags: string[] }[] = []) {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model }, { id: 'openai/gpt-6-luna', type: 'decision' },
    { id: geminiSpeech, type: 'speech' }, { id: openaiSpeech, type: 'speech' }, ...extraModels,
  ] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
  await showSettings(page);
  await addKey(page);
  await addKey(page, 'Google', 'test-google-key');
  await closeSettings(page);
  await page.getByRole('button', { name: 'Speech', exact: true }).click();
  await expect(page).toHaveURL(/\/speech$/);
  await expect(modelPicker(page)).toHaveText('gemini-3.8-flash-tts');
}

test('Show Voice Models hides only tagged options, falls back, and leaves the model overview intact', async ({ page }) => {
  const tagged = { id: 'openai/fixture-speech', type: 'speech', name: 'Speech Fixture Tagged', tags: ['voice'] };
  const untagged = { id: `${openaiSpeech}/voice-like`, type: 'speech', name: 'Speech Fixture Untagged', tags: ['voiceover'] };
  await prepareSpeech(page, [tagged, untagged]);
  const settings = await showSettings(page, 'Speech');
  const panel = settings.getByRole('tabpanel', { name: 'Speech', exact: true });
  const toggle = panel.getByRole('switch', { name: 'Show Voice Models', exact: true });
  await expect(panel.getByRole('textbox', { name: 'Preview', exact: true })).toHaveValue('Hello, this is what my voice sounds like. How can I help you today?');
  await expect(toggle).toBeChecked();
  await closeSettings(page);

  const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  const option = (name: string) => page.getByRole('option', { name, exact: true });
  const searchPicker = async () => {
    await modelPicker(page).click();
    await search.fill('Speech Fixture');
  };
  // Replace the default rather than adding to it, so hiding the tag must restore the default.
  await modelPicker(page).click();
  await option('gemini-3.8-flash-tts').click();
  await search.fill('Speech Fixture');
  await expect(option(untagged.name)).toBeVisible();
  await option(tagged.name).click();
  await search.press('Escape');
  await expect(modelPicker(page)).toHaveText(tagged.name);

  await showSettings(page, 'Speech');
  await toggle.uncheck();
  await closeSettings(page);
  await expect(modelPicker(page)).toHaveText('gemini-3.8-flash-tts');
  await searchPicker();
  await expect(option(tagged.name)).toHaveCount(0);
  await expect(option(untagged.name)).toBeVisible();
  await search.press('Escape');

  await showSettings(page, 'Speech');
  await toggle.check();
  await closeSettings(page);
  await expect(modelPicker(page)).toHaveText('gemini-3.8-flash-tts');
  await searchPicker();
  await expect(option(tagged.name)).toBeVisible();
  await search.press('Escape');

  await showSettings(page, 'Speech');
  await toggle.uncheck();
  await closeSettings(page);
  await openCatalog(page, 'Models');
  await page.getByRole('searchbox', { name: 'Search models', exact: true }).fill(tagged.name);
  await expect(page.getByRole('heading', { name: tagged.name, exact: true })).toBeVisible();

  await page.reload();
  await showSettings(page, 'Speech');
  await expect(toggle).not.toBeChecked();

  await settings.getByRole('tab', { name: 'General', exact: true }).click();
  await selectOptionByName(page, settings.getByRole('combobox', { name: 'Language', exact: true }), 'Nederlands');
  const dutch = page.getByRole('dialog', { name: 'Instellingen', exact: true });
  await dutch.getByRole('tab', { name: 'Spraak', exact: true }).click();
  await expect(dutch.getByRole('switch', { name: 'Stemmodellen tonen', exact: true })).not.toBeChecked();
  await expect(dutch.getByRole('textbox', { name: 'Voorbeeld', exact: true })).toHaveValue('Hallo, zo klinkt mijn stem. Hoe kan ik je vandaag helpen?');
  await dutch.getByRole('tab', { name: 'Algemeen', exact: true }).click();
  await selectOptionByName(page, dutch.getByRole('combobox', { name: 'Taal', exact: true }), 'Español');
  const spanish = page.getByRole('dialog', { name: 'Configuración', exact: true });
  await spanish.getByRole('tab', { name: 'Voz', exact: true }).click();
  await expect(spanish.getByRole('switch', { name: 'Mostrar modelos de voz', exact: true })).not.toBeChecked();
  await expect(spanish.getByRole('textbox', { name: 'Muestra', exact: true })).toHaveValue('Hola, así suena mi voz. ¿En qué puedo ayudarte hoy?');
});

test('model cards play and stop one speech preview without saving a clip', async ({ page }) => {
  const first = { id: 'mistral/voxtral-mini-tts-3-0/en_paul_neutral', type: 'speech', name: 'First Preview Fixture', tags: ['voice'] };
  const next = { id: 'astica/fixture-voice', type: 'speech', name: 'Second Preview Fixture', tags: ['voice'] };
  const base = { id: 'mistral/voxtral-mini-tts-3-0', type: 'speech', name: 'Base Preview Fixture', tags: ['realtime'] };
  const chatOnly = { id: 'openai/preview-language', type: 'language', name: 'Language Preview Fixture', tags: ['voice'] };
  const custom = 'Read this.\nThen read this.';
  const requests: { model: string; text: string }[] = [];
  let reject = false;
  await page.addInitScript(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik.speech.settings.v1:${scope}`, JSON.stringify({ general: { voice: 'another-voice', outputFormat: 'pcm' } }));
    let active: HTMLMediaElement | undefined;
    HTMLMediaElement.prototype.play = async function (this: HTMLMediaElement) {
      const { dataset } = document.documentElement;
      if (!dataset.fixtureBlocked) {
        dataset.fixtureBlocked = 'true';
        throw new DOMException('Gesture required', 'NotAllowedError');
      }
      if (active) throw new Error('Overlapping speech previews');
      active = this;
      dataset.previewStarts = String(Number(dataset.previewStarts ?? 0) + 1);
    };
    HTMLMediaElement.prototype.pause = function (this: HTMLMediaElement) {
      if (active === this) active = undefined;
    };
    document.addEventListener('finish-preview', () => active?.dispatchEvent(new Event('ended')));
  });
  await page.route('**/gateway/api/speech', async route => {
    requests.push(route.request().postDataJSON());
    if (reject) return route.fulfill({ status: 400, json: { error: { message: 'Fixture preview rejected.' } } });
    await route.fulfill({ json: { audio: { base64: speechWav().toString('base64'), format: 'wav', mediaType: 'audio/wav' } } });
  });
  await prepareSpeech(page, [first, next, base, chatOnly]);
  const settings = await showSettings(page, 'Speech');
  await settings.getByRole('switch', { name: 'Show Voice Models', exact: true }).uncheck();
  await settings.getByRole('textbox', { name: 'Preview', exact: true }).fill(custom);
  await closeSettings(page);
  await page.reload();
  await showSettings(page, 'Speech');
  await expect(settings.getByRole('textbox', { name: 'Preview', exact: true })).toHaveValue(custom);
  await addKey(page);
  await addKey(page, 'Mistral', 'test-mistral-key');
  await addKey(page, 'Astica', 'test-astica-key');
  await closeSettings(page);
  await openCatalog(page, 'Models');
  const action = (kind: 'Play' | 'Stop', name: string) => page.getByRole('button', { name: `${kind} preview of ${name}`, exact: true });
  for (const model of [base, chatOnly]) {
    await expect(page.getByRole('heading', { name: model.name, exact: true })).toBeVisible();
    await expect(action('Play', model.name)).toHaveCount(0);
  }
  const firstPlay = action('Play', first.name);
  await expect(firstPlay).toHaveText('');
  await firstPlay.click();
  await expect(page.locator('html')).toHaveAttribute('data-fixture-blocked', 'true');
  await firstPlay.click();
  await expect(page.locator('html')).toHaveAttribute('data-preview-starts', '1');
  await expect(action('Stop', first.name)).toBeVisible();
  expect(requests).toEqual([{ model: first.id, text: custom }]);

  await action('Play', next.name).click();
  await expect(firstPlay).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-preview-starts', '2');
  await page.evaluate(() => document.dispatchEvent(new Event('finish-preview')));
  await expect(action('Play', next.name)).toBeVisible();
  expect(requests[1]).toEqual({ model: next.id, text: custom });

  reject = true;
  await firstPlay.click();
  await expect(page.getByRole('alert')).toContainText('Fixture preview rejected.');
  reject = false;
  await firstPlay.click();
  await expect(page.locator('html')).toHaveAttribute('data-preview-starts', '3');
  await action('Stop', first.name).click();
  await expect(firstPlay).toBeVisible();
  await page.getByRole('button', { name: 'Speech', exact: true }).click();
  await expect(page.getByRole('region', { name: 'My speech' }).getByRole('link', { name: 'Download' })).toHaveCount(0);

  await openCatalog(page, 'Models');
  const card = page.locator('.catalog-card').filter({ hasText: first.name });
  await expect(card.getByText('Voice', { exact: true }).locator('svg')).toBeVisible();
  await showSettings(page, 'General');
  await selectOptionByName(page, settings.getByRole('combobox', { name: 'Language', exact: true }), 'Nederlands');
  await page.getByRole('dialog', { name: 'Instellingen', exact: true }).getByRole('button', { name: 'Sluiten', exact: true }).click();
  await page.getByRole('button', { name: 'Meer pagina’s', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Modellen', exact: true }).click();
  await expect(card.getByText('Stem', { exact: true }).locator('svg')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Stem (2)', exact: true })).toBeVisible();
  await expect(card.getByText('Spraak', { exact: true })).toBeVisible();
});

function speechWav() {
  const wav = Buffer.alloc(44 + 1600);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

async function sendReadAloudFixture(page: Page) {
  await page.route('**/gateway/api/chat', route => {
    const reasoning = [{ type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', delta: 'Not for playback.' },
      { type: 'reasoning-end', id: 'r' }].map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
    const body = sse('Read this assistant reply.', 1).replace(/^(data: [^\n]+\n\n)/, `$1${reasoning}`);
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body });
  });
  await chooseChatModel(page);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Do not read this user message.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const reply = page.getByRole('article', { name: 'Assistant', exact: true });
  await expect(reply.getByText('Read this assistant reply.', { exact: true })).toBeVisible();
  return reply;
}

const speechSockets = [
  { id: 'palabraai/tts', url: 'wss://stream.palabra.ai/tts-api/v1/text-to-speech/stream', token: 'palabra-fixture' },
  { id: 'deepgram/aura-2-asteria-en', url: 'wss://api.deepgram.com/v1/speak?model=aura-2-asteria-en', token: 'deepgram-fixture' },
  { id: 'cartesia/tts/sonic-3.6/fixture-voice', url: 'wss://api.cartesia.ai/tts/websocket?cartesia_version=2026-08-14', token: 'cartesia-fixture' },
  { id: 'mistral/voxtral-mini-tts-3-0', url: 'wss://api.mistral.ai/v1/audio/speech/realtime?model=voxtral-mini-tts-3-0', token: 'rt_fixture' },
  { id: 'openai/gpt-realtime', url: 'wss://api.openai.com/v1/realtime?model=gpt-realtime', token: 'ek_fixture' },
  { id: 'openai/gpt-realtime-2.1-mini/cedar', url: 'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini', token: 'ek_fixture' },
  { id: 'smallestai/lightning_v3.1/fixture-voice', url: 'wss://api.smallest.ai/waves/v1/tts/live', token: 'wat_fixture' },
];

async function prepareRealtimeSpeech(page: Page, id: string, tags = ['realtime']) {
  await page.addInitScript(id => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik.agents.v1:${scope}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, assignments: {}, local: [],
      overrides: [{ id: 'speech', definition: { name: 'SpeechAgent', description: 'Creates speech.', instructions: 'Create speech', model: { id } } }] }));
    if (id.startsWith('openai/')) window.WebSocket = new Proxy(WebSocket, { construct(target, args) {
      if (String(args[0]).startsWith('wss://api.openai.com/v1/realtime?'))
        document.documentElement.dataset.speechSocketProtocols = JSON.stringify(args[1]);
      return Reflect.construct(target, args);
    } });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      start.apply(this, args);
      const root = document.documentElement;
      root.dataset.pcmStarts = String(Number(root.dataset.pcmStarts ?? 0) + 1);
    };
  }, id);
  const openAI = id.startsWith('openai/');
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model }, ...(openAI ? [{ id, type: 'audio', tags }] : []),
    { id, name: 'Realtime Speech Fixture', type: 'speech', tags },
    { id: openaiSpeech, type: 'speech' },
  ] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
  await showSettings(page);
  await addKey(page);
  const provider = id.split('/')[0];
  if (!openAI) await addKey(page, provider === 'smallestai' ? 'SmallestAI' : provider === 'palabraai' ? 'PalabraAI' : provider[0].toUpperCase() + provider.slice(1), `test-${provider}-key`);
  await closeSettings(page);
  await page.getByRole('button', { name: 'Speech', exact: true }).click();
  await expect(page).toHaveURL(/\/speech$/);
  await expect(modelPicker(page)).toHaveText('Realtime Speech Fixture');
}

test('realtime-only speech cards obtain a gateway credential and play the default sample', async ({ page }) => {
  const { id, url, token } = speechSockets[0];
  let http = 0;
  const text: string[] = [];
  await page.route('**/gateway/api/speech', route => { http++; return route.abort(); });
  await page.route(`**/gateway/api/realtime/token/${id}`, route => {
    expect(route.request().postDataJSON()).toEqual({ sessionConfig: { providerOptions: {
      palabraai: { connection_type: 'ws', expires_in_seconds: 90, single_use: true },
    } } });
    return route.fulfill({ json: { url, token, expiresAt: Math.floor(Date.now() / 1000) + 60 } });
  });
  await page.routeWebSocket(`${url}*`, socket => {
    expect(new URL(socket.url()).searchParams.get('token')).toBe(token);
    socket.onMessage(payload => {
      const event = JSON.parse(String(payload));
      if (event.type === 'init') socket.send(JSON.stringify({ message_type: 'init_response' }));
      if (event.type !== 'text') return;
      text.push(event.text);
      socket.send(JSON.stringify({ message_type: 'audio_chunk', data: {
        generation_id: event.generation_id, audio: speechWav().subarray(44).toString('base64'), last_chunk: true,
      } }));
    });
  });
  await prepareRealtimeSpeech(page, id, ['realtime', 'voice']);
  await openCatalog(page, 'Models');
  const play = page.getByRole('button', { name: 'Play preview of Realtime Speech Fixture', exact: true });
  await play.click();
  await expect(page.locator('html')).toHaveAttribute('data-pcm-starts', '1');
  await expect(play).toBeVisible();
  expect(text).toEqual(['Hello, this is what my voice sounds like. How can I help you today?']);
  expect(http).toBe(0);
});

for (const { id, url, token } of speechSockets) {
  const provider = id.split('/')[0];
  const alias = provider === 'openai' && id.endsWith('/cedar');
  test(`Direct WebSocket speech streams ${alias ? 'openai Cedar alias' : provider} on Send and Read aloud`, async ({ page }) => {
    let http = 0, tokens = 0, closed = 0, canceled = 0;
    let complete: (() => void) | undefined;
    const inputs: string[] = [];
    const wave = speechWav(), pcm = wave.subarray(44);
    await page.route(provider === 'openai' ? '**/gateway/v1/realtime/client_secrets' : `**/gateway/api/realtime/token/${id}`, async route => {
      tokens++;
      if (provider === 'openai') {
        expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
        expect(route.request().postDataJSON()).toMatchObject({ session: { type: 'realtime', model: id,
          output_modalities: ['audio'], tools: [], tool_choice: 'none', audio: { input: { turn_detection: null },
            output: { format: { type: 'audio/pcm', rate: 24000 }, voice: alias ? 'cedar' : 'marin' } } }, expires_after: { anchor: 'created_at', seconds: 60 } });
        return route.fulfill({ json: { value: token, expires_at: Math.floor(Date.now() / 1000) + 60 } });
      }
      expect(route.request().postDataJSON()).toEqual(provider === 'palabraai' ? { sessionConfig: { providerOptions: {
        palabraai: { connection_type: 'ws', expires_in_seconds: 90, single_use: true },
      } } } : {});
      return route.fulfill({ json: { url, token, expiresAt: Math.floor(Date.now() / 1000) + 60 } });
    });
    await page.route(/\/gateway\/(api\/speech(?:\/stream)?|v1\/audio\/speech)$/, route => { http++; return route.abort(); });
    await page.routeWebSocket(`${url}*`, socket => {
      let text = '';
      const send = (value: object) => socket.send(JSON.stringify(value));
      socket.onClose(() => { closed++; });
      socket.onMessage(payload => {
        const event = JSON.parse(String(payload));
        if (provider === 'deepgram') {
          expect(new URL(socket.url()).searchParams.get('sample_rate')).toBe('24000');
          if (event.type === 'Speak') text += event.text;
          if (event.type === 'Flush') {
            inputs.push(text);
            socket.send(pcm.subarray(0, 799)); socket.send(pcm.subarray(799));
            complete = () => send({ type: 'Flushed' });
          }
        } else if (provider === 'palabraai') {
          expect(new URL(socket.url()).searchParams.get('token')).toBe(token);
          if (event.type === 'cancel') { canceled++; return; }
          if (event.type === 'init') {
            expect(event).toMatchObject({ output: { format: 'pcm', sample_rate: 24000 }, language: 'en' });
            send({ message_type: 'init_response' });
          } else if (event.type === 'text') {
            text += event.text;
            if (event.is_eos) {
              inputs.push(text);
              send({ message_type: 'audio_chunk', data: { generation_id: 'unrelated', audio: 'ignored' } });
              send({ message_type: 'audio_chunk', data: { generation_id: event.generation_id, audio: pcm.toString('base64'), size: pcm.length } });
              complete = () => send({ message_type: 'audio_chunk', data: { generation_id: event.generation_id, last_chunk: true } });
            }
          }
        } else if (provider === 'cartesia') {
          expect(new URL(socket.url()).searchParams.get('access_token')).toBe(token);
          expect(event).toMatchObject({ model_id: 'sonic-3.6', voice: { id: 'fixture-voice' } });
          if (event.continue) text += event.transcript;
          else {
            inputs.push(text);
            send({ type: 'chunk', context_id: 'unrelated-context', data: 'ignored' });
            send({ type: 'chunk', context_id: event.context_id, data: pcm.toString('base64') });
            complete = () => send({ type: 'done', context_id: event.context_id });
          }
        } else if (provider === 'openai') {
          if (event.type === 'session.update') {
            expect(event.session.model).toBeUndefined();
            expect(event.session.audio.output.voice).toBe(alias ? 'cedar' : 'marin');
            send({ type: 'session.updated', session: event.session });
          } else {
            expect(event).toMatchObject({ type: 'response.create', response: { conversation: 'none', tools: [], tool_choice: 'none' } });
            inputs.push(event.response.input[0].content[0].text);
            const responseId = `speech-${inputs.length}`;
            send({ type: 'response.created', response: { id: responseId, metadata: event.response.metadata } });
            send({ type: 'response.output_audio.delta', response_id: 'unrelated-response', delta: 'ignored' });
            send({ type: 'response.output_audio.delta', response_id: responseId, delta: pcm.toString('base64') });
            complete = () => send({ type: 'response.done', response: { id: responseId, status: 'completed' } });
          }
        } else if (provider === 'smallestai') {
          expect(Object.fromEntries(new URL(socket.url()).searchParams)).toEqual({ api_key: token });
          if (event.cancel_request) { canceled++; return; }
          expect(event.voice_id).toBe('fixture-voice');
          if (event.continue) {
            expect(event).toMatchObject({ model: 'lightning_v3.1', output_format: 'pcm', sample_rate: 24000 });
            text += event.text;
          } else {
            inputs.push(text);
            send({ status: 'chunk', context_id: 'unrelated-context', data: { audio: 'ignored' } });
            send({ status: 'chunk', context_id: event.context_id, request_id: 'segment', data: { audio: pcm.toString('base64') } });
            complete = () => send({ status: 'complete', context_id: event.context_id, request_id: 'segment' });
          }
        } else {
          if (event.type === 'session.update') send({ type: 'session.updated', session: event.session });
          if (event.type === 'input_text.append') text += event.text;
          if (event.type === 'input_text.end') {
            inputs.push(text);
            send({ type: 'speech.audio.delta', audio_data: wave.subarray(0, 13).toString('base64') });
            send({ type: 'speech.audio.delta', audio_data: wave.subarray(13).toString('base64') });
            complete = () => send({ type: 'speech.audio.done' });
          }
        }
      });
      if (provider === 'mistral') send({ type: 'session.created' });
    });

    await prepareRealtimeSpeech(page, id, alias ? ['realtime', 'voice'] : ['realtime']);
    await openRoute(page, 'Gateway');
    await expect(page.getByRole('menuitemradio', { name: 'WebSocket', exact: true })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: 'Speech', exact: true }).click();
    const composer = page.getByRole('form', { name: 'Speech composer' });
    const sendSpeech = async (text: string) => {
      await composer.getByRole('textbox', { name: 'Speech text' }).fill(text);
      await composer.getByRole('button', { name: 'Send', exact: true }).click();
    };
    const starts = () => page.locator('html').evaluate(el => Number((el as HTMLElement).dataset.pcmStarts ?? 0));
    await sendSpeech('Realtime input');
    await expect.poll(starts).toBeGreaterThan(0);
    if (provider === 'openai') await expect(page.locator('html')).toHaveAttribute('data-speech-socket-protocols',
      JSON.stringify(['realtime', `openai-insecure-api-key.${token}`]));
    const downloads = page.getByRole('link', { name: 'Download' });
    await expect(downloads).toHaveCount(0);
    complete!();
    await expect(downloads).toHaveAttribute('download', 'Realtime input.wav', { timeout: 10_000 });
    const savedHeader = await downloads.evaluate(async el => {
      const audio = new DataView(await (await fetch((el as HTMLAnchorElement).href)).arrayBuffer());
      return [audio.getUint32(24, true), audio.getUint32(40, true)];
    });
    expect(savedHeader).toEqual([provider === 'mistral' ? 8000 : 24000, pcm.length]);
    await expect.poll(() => closed).toBe(1);

    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    const reply = await sendReadAloudFixture(page);
    const read = reply.getByRole('button', { name: 'Read aloud', exact: true });
    await read.click();
    await expect(reply.getByRole('button', { name: 'Stop reading aloud', exact: true })).toBeVisible();
    await expect.poll(() => inputs.length).toBe(2);
    complete!();
    await expect(read).toBeEnabled({ timeout: 10_000 });
    await read.click();
    await expect.poll(() => inputs.length).toBe(3);
    await reply.getByRole('button', { name: 'Stop reading aloud', exact: true }).click();
    await expect.poll(() => closed).toBe(3);
    await expect(read).toBeEnabled();
    expect(inputs).toEqual(['Realtime input', 'Read this assistant reply.', 'Read this assistant reply.']);
    expect(tokens).toBe(3);
    expect(http).toBe(0);
    if (provider === 'smallestai' || provider === 'palabraai') expect(canceled).toBe(1);
    await page.getByRole('button', { name: 'Speech', exact: true }).click();
    await expect(downloads).toHaveCount(1);
    if (provider === 'openai') {
      await openRoute(page, 'Gateway');
      await page.getByRole('menuitemradio', { name: '/api/speech', exact: true }).click();
      await sendSpeech('Use the realtime transport');
      await expect.poll(() => inputs.length).toBe(4);
      complete!();
      await expect(downloads).toHaveCount(2);
      expect([http, tokens]).toEqual([0, 4]);
    }
  });
}

test('Speech persists explicit Gateway and WebSocket overrides and never retries a different route', async ({ page }) => {
  test.setTimeout(60_000);
  const { id, url } = speechSockets.find(({ id }) => id.startsWith('deepgram/'))!;
  let tokens = 0, http = 0;
  await page.route(`**/gateway/api/realtime/token/${id}`, route => {
    tokens++;
    return route.fulfill({ json: { url, token: 'temporary', expiresAt: Math.floor(Date.now() / 1000) + 60 } });
  });
  await page.routeWebSocket(`${url}*`, socket => socket.onMessage(() => socket.close()));
  await page.route('**/gateway/api/speech', route => {
    http++;
    expect(route.request().postDataJSON().model).toBe(id);
    return route.fulfill({ json: { audio: { base64: speechWav().toString('base64'), format: 'wav', mediaType: 'audio/wav' } } });
  });
  await prepareRealtimeSpeech(page, id);
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/speech', exact: true }).click();
  await page.reload();
  await openRoute(page, 'Gateway');
  await expect(page.getByRole('menuitemradio', { name: '/api/speech', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: 'Speech', exact: true }).click();
  await showSettings(page); await addKey(page, 'Deepgram', 'test-deepgram-key'); await closeSettings(page);
  const composer = page.getByRole('form', { name: 'Speech composer' });
  const submit = async () => {
    await composer.getByRole('textbox', { name: 'Speech text' }).fill('Test route override');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
  };
  await submit();
  await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(1);
  expect([http, tokens]).toEqual([1, 0]);

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: 'WebSocket', exact: true }).click();
  await page.reload();
  await showSettings(page); await addKey(page); await addKey(page, 'Deepgram', 'test-deepgram-key'); await closeSettings(page);
  await submit();
  await expect(page.getByRole('alert')).toHaveText('The speech WebSocket closed before completion.');
  expect([http, tokens]).toEqual([1, 1]);

  const settings = page.getByRole('dialog', { name: 'Speech settings' });
  await composer.getByRole('button', { name: 'Speech settings', exact: true }).click();
  await settings.getByRole('tabpanel', { name: 'General' }).getByRole('combobox', { name: 'Format', exact: true }).selectOption('mp3');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await submit();
  await expect(page.getByRole('alert')).toContainText('The selected output format is not supported');
  expect([http, tokens]).toEqual([1, 1]);

  await modelPicker(page).click();
  await page.getByRole('option', { name: 'gpt-4o-mini-tts', exact: true }).click();
  await page.getByRole('option', { name: 'Realtime Speech Fixture', exact: true }).click();
  await page.keyboard.press('Escape');
  await submit();
  await expect(page.getByRole('alert')).toContainText('This speech model does not support WebSocket.');
  expect([http, tokens]).toEqual([1, 1]);
});

test('Entra Speech uses the Gateway WebSocket route and a short-lived provider credential', async ({ page }) => {
  const site = 'http://localhost:15174';
  const { id, url, token } = speechSockets.find(({ id }) => id.startsWith('deepgram/'))!;
  await page.route(href => href.origin === site && href.pathname === '/src/auth.ts', route => route.fulfill({
    contentType: 'application/javascript', body: `export const readMcpScopes = () => undefined;
    export async function createEntraAuth() { return {
      getAccount: () => ({ homeAccountId: 'speech-fixture', tenantId: 'test', name: 'Test User' }),
      headers: () => ({ Authorization: 'Bearer gateway-fixture-token' }),
    }; }`,
  }));
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id, name: 'Realtime Speech Fixture', type: 'speech', tags: ['realtime'] },
  ] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  let credentials = 0;
  await page.route(`**/gateway/api/realtime/token/${id}`, async route => {
    credentials++;
    expect(await route.request().headerValue('authorization')).toBe('Bearer gateway-fixture-token');
    expect(await route.request().headerValue('x-deepgram-key')).toBeNull();
    await route.fulfill({ json: { url, token, expiresAt: Math.floor(Date.now() / 1000) + 60 } });
  });
  await page.routeWebSocket(`${url}*`, socket => socket.onMessage(message => {
    const event = JSON.parse(String(message));
    if (event.type === 'Speak') expect(event.text).toBe('Speech using Entra.');
    if (event.type === 'Flush') {
      socket.send(speechWav().subarray(44));
      socket.send(JSON.stringify({ type: 'Flushed' }));
    }
  }));
  await page.addInitScript(() => {
    window.WebSocket = new Proxy(WebSocket, { construct(target, args) {
      if (String(args[0]).startsWith('wss://api.deepgram.com/'))
        document.documentElement.dataset.speechSocketProtocols = JSON.stringify(args[1]);
      return Reflect.construct(target, args);
    } });
  });
  await page.goto(`${site}/speech`);
  async function selectSpeechModel() {
    await modelPicker(page).click();
    await page.getByRole('option', { name: 'Realtime Speech Fixture', exact: true }).click();
    await expect(modelPicker(page)).toHaveText('Realtime Speech Fixture');
  }
  await selectSpeechModel();
  const webSocket = page.getByRole('menuitemradio', { name: 'WebSocket', exact: true });
  await openRoute(page, 'Gateway');
  await expect(webSocket).toHaveAttribute('aria-checked', 'true'); // Inferred from the model with no saved route.
  await page.getByRole('menuitemradio', { name: '/api/speech', exact: true }).click();
  await openRoute(page, 'Gateway');
  await expect(webSocket).toHaveAttribute('aria-checked', 'false');
  await webSocket.click();
  await page.reload();
  await openRoute(page, 'Gateway');
  await expect(webSocket).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: 'Speech', exact: true }).click();
  await selectSpeechModel();
  const composer = page.getByRole('form', { name: 'Speech composer' });
  await composer.getByRole('textbox', { name: 'Speech text' }).fill('Speech using Entra.');
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Download' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-speech-socket-protocols', JSON.stringify(['bearer', token]));
  expect(credentials).toBe(1);
});

test('chat Read aloud stays visible but disabled without a model from the Speech agent', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id: openaiSpeech, type: 'speech' }] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  const reply = await sendReadAloudFixture(page);
  const read = reply.getByRole('button', { name: 'Read aloud', exact: true });
  await expect(read).toBeVisible();
  await expect(read).toBeDisabled();
  await expect(read).toHaveText('');
  await expect(page.getByRole('article', { name: 'You', exact: true }).getByRole('button', { name: 'Read aloud' })).toHaveCount(0);
});

test('chat Read aloud uses the Speech agent and settings, cancels, retries playback, and does not save a clip', async ({ page }) => {
  await page.addInitScript(() => {
    const fetch = window.fetch;
    let intercepted = false, playAttempts = 0;
    window.fetch = (input, init) => {
      if (intercepted || !String(input).endsWith('/gateway/v1/audio/speech')) return fetch(input, init);
      intercepted = true;
      document.documentElement.dataset.speechRequest = 'pending';
      return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => {
        document.documentElement.dataset.speechRequest = 'aborted';
        reject(init.signal?.reason);
      }, { once: true }));
    };
    HTMLMediaElement.prototype.play = async function () {
      if (++playAttempts === 1) throw new DOMException('Autoplay blocked', 'NotAllowedError');
      document.documentElement.dataset.speechPlayback = 'playing';
      window.addEventListener('finish-message-speech', () => this.dispatchEvent(new Event('ended')), { once: true });
    };
    HTMLMediaElement.prototype.pause = function () { document.documentElement.dataset.speechPlayback = 'stopped'; };
  });
  let requests = 0;
  await page.route('**/gateway/v1/audio/speech', async route => {
    requests++;
    expect(await route.request().headerValue('x-google-key')).toBe('test-google-key');
    expect(route.request().postDataJSON()).toEqual({ model: geminiSpeech, input: 'Read this assistant reply.', response_format: 'wav', speed: 1.25 });
    if (requests === 2) return route.fulfill({ status: 503 });
    return route.fulfill({ contentType: 'audio/wav', body: speechWav() });
  });
  await prepareSpeech(page);
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/audio/speech', exact: true }).click();
  await page.getByRole('button', { name: 'Speech settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Speech settings', exact: true });
  await settings.getByLabel('Speed', { exact: true }).fill('1.25');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const reply = await sendReadAloudFixture(page);
  const read = reply.getByRole('button', { name: 'Read aloud', exact: true });
  const stop = reply.getByRole('button', { name: 'Stop reading aloud', exact: true });
  await expect(read).toBeEnabled();
  expect(requests).toBe(0);

  await read.click();
  await expect(page.locator('html')).toHaveAttribute('data-speech-request', 'pending');
  await reply.getByRole('button', { name: 'Cancel speech generation', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-speech-request', 'aborted');

  await read.click();
  await expect(reply.getByRole('status')).toHaveText('Select Read aloud again to play this message.');
  await read.click();
  await expect(stop).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-speech-playback', 'playing');
  expect(requests).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('finish-message-speech')));
  await expect(read).toBeEnabled();
  await expect(page.locator('html')).toHaveAttribute('data-speech-playback', 'stopped');

  await read.click();
  await expect(reply.getByRole('alert')).toHaveText('The gateway could not complete the request (HTTP 503).');
  await read.click();
  await expect(stop).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-speech-playback', 'playing');
  await page.getByRole('button', { name: 'Speech', exact: true }).click();
  await expect(page).toHaveURL(/\/speech$/);
  await expect(page.locator('html')).toHaveAttribute('data-speech-playback', 'stopped');
  await expect(page.getByRole('region', { name: 'My speech' }).getByRole('link', { name: 'Download' })).toHaveCount(0);
});

test('Speech details show saved gateway cost and optional provider usage', async ({ page }) => {
  const wav = speechWav().toString('base64');
  const timestamp = new Date(Date.now() - 10 * 60_000).toISOString();
  await page.route(/^https:\/\/t0\.gstatic\.com\/faviconV2\?.*url=https%3A%2F%2Fai\.google\.dev%2F/, route => route.fulfill(iconResponse));
  await page.route('**/gateway/api/speech', route => route.fulfill({ json: {
    audio: { base64: wav, format: 'wav', mediaType: 'audio/wav' }, response: { timestamp, modelId: 'native-model-id' },
    ...(route.request().postDataJSON().text === 'Batch fixture' && {
      providerMetadata: { gateway: { cost: 0 }, google: { fixture: true } }, usage: { provider_count: 7 },
    }),
  } }));
  await page.route('**/gateway/api/speech/stream', route => route.fulfill({ contentType: 'text/event-stream', body: [
    { type: 'response-metadata', timestamp }, { type: 'audio', audio: wav, audioFormat: { type: 'wav' } },
    { type: 'finish', providerMetadata: { gateway: { cost: 0.00125 } }, usage: { outputTokens: 7, raw: { provider_units: 21 } } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') }));

  await prepareSpeech(page);
  const composer = page.getByRole('form', { name: 'Speech composer' });
  const card = (text: string) => page.getByRole('region', { name: 'My speech' }).getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: `Details: ${text}`, exact: true }) });
  async function send(text: string) {
    await composer.getByRole('textbox', { name: 'Speech text' }).fill(text);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(card(text)).toBeVisible();
  }
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/speech', exact: true }).click();
  await send('Batch fixture');
  await send('Unmetered fixture');
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/speech/stream', exact: true }).click();
  await send('Stream fixture');
  await expect(card('Stream fixture').getByRole('img', { name: 'Gateway cost: 0.00125' })).toBeVisible();
  await page.reload();

  const dialog = page.getByRole('dialog', { name: 'Speech', exact: true });
  async function openDetails(text: string) {
    await card(text).getByRole('button', { name: `Details: ${text}`, exact: true }).click();
    await expect(dialog.getByRole('tab', { name: 'Gateway', exact: true })).toHaveCount(0);
  }
  await expect(card('Batch fixture').getByRole('img', { name: 'Gateway cost: 0.00' })).toBeVisible();
  await expect(card('Unmetered fixture')).toBeVisible();
  await expect(card('Unmetered fixture').getByRole('img', { name: /^Gateway cost:/ })).toHaveCount(0);
  await openDetails('Batch fixture');
  const general = dialog.getByRole('tabpanel', { name: 'General' });
  const identity = general.locator('.chat-badge .chat-speaker');
  await expect(identity.locator('img')).toBeVisible();
  await expect(identity).toHaveText('gemini-3.8-flash-tts');
  await expect(general.locator('time')).toHaveText(/^\d+ minutes ago$/);
  await expect(general.locator('time')).toHaveAttribute('datetime', timestamp);
  await expect(general.getByRole('img', { name: 'Gateway cost: 0.00' })).toBeVisible();
  await expect(dialog.getByRole('tab', { name: 'Google', exact: true })).toBeVisible();
  await dialog.getByRole('tab', { name: 'Usage', exact: true }).click();
  await expect(dialog.getByRole('tree', { name: 'Usage' })).toContainText('provider_count');
  await page.keyboard.press('Escape');

  await openDetails('Stream fixture');
  await dialog.getByRole('tab', { name: 'Usage', exact: true }).click();
  await dialog.getByRole('button', { name: 'Expand all' }).click();
  await expect(dialog.getByRole('tree', { name: 'Usage' })).toContainText('provider_units');
  await page.keyboard.press('Escape');

  const settings = await showSettings(page, 'Chat');
  await settings.getByRole('switch', { name: 'Show provider logo' }).uncheck();
  await closeSettings(page);
  await openDetails('Unmetered fixture');
  await expect(identity).toHaveText(geminiSpeech);
  await expect(identity.locator('img')).toHaveCount(0);
  await expect(dialog.getByRole('tab', { name: 'Usage', exact: true })).toHaveCount(0);
  await expect(general.getByRole('img', { name: /^Gateway cost:/ })).toHaveCount(0);
});

test('Speech imports local text, routes via Decisions, and saves playable history', async ({ page }) => {
  const wav = speechWav();
  let calls = 0;
  await page.route('**/gateway/v1/decisions', route => {
    const { input, questions } = route.request().postDataJSON();
    expect(JSON.parse(input)).toMatchObject({ text: 'Read this.\n\nFrom a file.', route: '/api/speech' });
    expect(questions[0].choices.map(({ value }: { value: string }) => value)).toEqual([geminiSpeech, openaiSpeech]);
    return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: openaiSpeech }] } });
  });
  await page.route('**/gateway/api/speech', async route => {
    calls++;
    expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
    expect(await route.request().headerValue('x-google-key')).toBeNull();
    expect(route.request().postDataJSON()).toEqual({ model: openaiSpeech, text: 'Read this.\n\nFrom a file.', voice: 'cedar', outputFormat: 'wav' });
    await route.fulfill({ json: { audio: { base64: wav.toString('base64'), format: 'wav', mediaType: 'audio/wav' } } });
  });
  await page.route(openAiFavicon, route => route.fulfill(iconResponse));
  await prepareSpeech(page);
  const library = page.getByRole('region', { name: 'My speech' });
  const search = library.getByRole('searchbox', { name: 'Search speech' });
  await expect(search).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'My speech', exact: true })).toHaveCount(0);
  await openRoute(page, 'Gateway');
  await expect(page.getByRole('menuitemradio', { name: '/api/speech', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('menuitemradio', { name: '/api/speech/stream', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: '/v1/audio/speech', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await modelPicker(page).click();
  await page.getByRole('option', { name: 'gpt-4o-mini-tts', exact: true }).click();
  await page.keyboard.press('Escape');
  const composer = page.getByRole('form', { name: 'Speech composer' });
  const input = composer.getByRole('textbox', { name: 'Speech text' });
  const settings = page.getByRole('dialog', { name: 'Speech settings' });
  await composer.getByRole('button', { name: 'Speech settings' }).click();
  await expect(settings.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
  const general = settings.getByRole('tabpanel', { name: 'General' });
  async function equalRow(left: string, right: string) {
    const [a, b] = await Promise.all([left, right].map(name => {
      const byName = { name, exact: true };
      return general.getByRole('textbox', byName).or(general.getByRole('spinbutton', byName))
        .or(general.getByRole('combobox', byName)).boundingBox();
    }));
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
    expect(Math.abs(a!.width - b!.width)).toBeLessThan(2);
    expect(a!.x).toBeLessThan(b!.x);
    return a!;
  }
  const speed = await equalRow('Speed', 'Format');
  expect((await equalRow('Voice', 'Language')).y).toBeGreaterThan(speed.y);
  await settings.getByRole('tab', { name: 'Google' }).click();
  await expect(settings.getByRole('button', { name: 'Add speaker' })).toBeVisible();
  await expect(settings.getByLabel('Temperature')).toHaveCount(0);
  await settings.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  const provider = settings.getByRole('tabpanel', { name: 'OpenAI', exact: true });
  await provider.getByRole('combobox', { name: 'Voice', exact: true }).selectOption('cedar');
  await provider.getByRole('combobox', { name: 'Format', exact: true }).selectOption('wav');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await input.fill('Read this.');
  await composer.locator('input[type=file]').setInputFiles({ name: 'script.txt', mimeType: 'text/plain', buffer: Buffer.from('From a file.') });
  await expect(input).toHaveValue('Read this.\n\nFrom a file.');
  expect(calls).toBe(0);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  const download = library.getByRole('link', { name: 'Download' });
  await expect(download).toHaveAttribute('download', 'Read this. From a file.wav');
  await expect(download).toHaveText('');
  const downloaded = page.waitForEvent('download');
  await download.click();
  expect(await readFile(await (await downloaded).path())).toEqual(wav);
  await expect(library.locator('.catalog-mark img')).toBeVisible();
  await expect(library.locator('.speech-clip-preview')).toHaveCSS('white-space', 'nowrap');
  await expect(library.locator('.speech-clip-preview')).toHaveText('Read this.…');
  const details = library.locator('footer').getByRole('button', { name: 'Details: Read this. From a file.' });
  await details.click();
  const speechDialog = page.getByRole('dialog', { name: 'Speech', exact: true });
  await expect(speechDialog.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
  await expect(speechDialog.getByRole('group', { name: 'Read this. From a file.' }).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await speechDialog.getByRole('tab', { name: 'Text' }).click();
  await expect(speechDialog.getByRole('tabpanel', { name: 'Text' })).toContainText('From a file.');
  await page.keyboard.press('Escape');
  await expect(speechDialog).toBeHidden();
  await expect(details).toBeFocused();
  await expect(search).toHaveAttribute('placeholder', 'Search...');
  await search.fill('no matching text');
  await expect(library.getByRole('status')).toHaveText('No matches found.');
  await expect(download).toHaveCount(0);
  await search.fill('FROM A FILE');
  await expect(download).toBeVisible();
  await expect(input).toHaveValue('');
  expect(calls).toBe(1);
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/audio/speech', exact: true }).click();
  await composer.getByRole('button', { name: 'Speech settings' }).click();
  await expect(general.getByRole('combobox', { name: 'Voice', exact: true })).toHaveValue('cedar');
  await expect(general.getByRole('combobox', { name: 'Format', exact: true })).toHaveValue('wav');
  await expect(general.getByRole('combobox', { name: 'Stream format', exact: true })).toHaveCount(0);
  const nativeSpeed = await equalRow('Speed', 'Format');
  const voice = general.getByRole('combobox', { name: 'Voice', exact: true });
  expect(Math.abs((await voice.boundingBox())!.width - nativeSpeed.width)).toBeLessThan(2);
  await voice.selectOption('custom');
  expect((await equalRow('Voice', 'Custom voice')).y).toBeGreaterThan(nativeSpeed.y);
  await expect(settings.getByRole('tab', { name: 'OpenAI', exact: true })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('link', { name: 'Download' })).toBeVisible();
  await openRoute(page, 'Gateway');
  await expect(page.getByRole('menuitemradio', { name: '/v1/audio/speech', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  const saved = page.locator('.speech-clip audio');
  await expect(saved).toHaveJSProperty('paused', true);
  await library.getByRole('group', { name: 'Read this. From a file.' }).getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => saved.evaluate(audio => (audio as HTMLAudioElement).duration)).toBeGreaterThan(0);
  await library.getByRole('button', { name: 'More actions for Read this. From a file.' }).press('Enter');
  const deleteSpeech = page.getByRole('menuitem', { name: 'Delete', exact: true });
  await expect(deleteSpeech).toBeFocused();
  await deleteSpeech.press('Enter');
  await expect(saved).toHaveCount(0);
  await expect(search).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(0);
});

test('Speech shimmer matches the completed card and clears on success, cancellation, and failure', async ({ page }) => {
  const wav = speechWav();
  const success = Promise.withResolvers<void>();
  const failure = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  await page.route('**/gateway/api/speech', async route => {
    switch (route.request().postDataJSON().text) {
      case 'First speech clip':
        await success.promise;
        return route.fulfill({ json: { audio: { base64: wav.toString('base64'), format: 'wav', mediaType: 'audio/wav' } } });
      case 'Cancel speech': await cancelled.promise; return route.abort();
      default: await failure.promise; return route.fulfill({ status: 503 });
    }
  });
  await prepareSpeech(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const library = page.getByRole('region', { name: 'My speech' });
  const composer = page.getByRole('form', { name: 'Speech composer' });
  const pending = library.locator('.speech-clip-pending');
  const clip = library.locator('.speech-clip:not(.speech-clip-pending)');
  async function send(text: string) {
    await composer.getByRole('textbox', { name: 'Speech text' }).fill(text);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(pending).toBeVisible();
  }
  try {
    await send('First speech clip');
    await expect(library.getByRole('searchbox')).toHaveCount(0);
    await expect(library.getByRole('listitem')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'Generating speech…' })).toHaveCSS('clip-path', 'inset(50%)');
    expect(await pending.evaluate(node => getComputedStyle(node, '::after').animationName)).toBe('none');
    const before = (await pending.boundingBox())!;
    success.resolve();
    await expect(pending).toHaveCount(0);
    await expect(clip.getByRole('link', { name: 'Download' })).toBeVisible();
    await expect.poll(async () => Math.abs((await clip.boundingBox())!.height - before.height)).toBeLessThan(2);
    expect(Math.abs((await clip.boundingBox())!.width - before.width)).toBeLessThan(2);

    await send('Cancel speech');
    await expect(library.locator('.speech-clips > :first-child')).toHaveClass(/speech-clip-pending/);
    await composer.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(pending).toHaveCount(0);
    cancelled.resolve();
    await expect(clip).toHaveCount(1);

    await send('Failed speech');
    failure.resolve();
    await expect(page.getByRole('alert')).toContainText('HTTP 503');
    await expect(pending).toHaveCount(0);
    await expect(clip).toHaveCount(1);
  } finally {
    success.resolve(); cancelled.resolve(); failure.resolve();
  }
});

test('Speech drops a Google transcript as a standalone draft and remembers edited speaker voices', async ({ page }) => {
  const input = [{ type: 'user_input', content: [
    { type: 'text', text: 'Hello Jane!', annotations: [{ type: 'speech_metadata', speaker: 'Joe', style: 'calm' }] },
    { type: 'text', text: 'Hi Joe!', annotations: [{ type: 'speech_metadata', speaker: 'Jane' }] },
  ] }];
  await page.route('**/gateway/api/speech', route => {
    const body = route.request().postDataJSON();
    const speech = body.text === 'Single voice'
      ? [{ voice: 'voice_custom', language: 'nl-NL' }]
      : { speakers: [{ speaker: 'Joe', voice: 'Charon' }, { speaker: 'Jane', voice: 'Kore' }] };
    expect(body).toMatchObject({ model: geminiSpeech, outputFormat: 'wav', providerOptions: { google: { generation_config: { speech_config: speech } } } });
    if (body.text !== 'Single voice') expect(JSON.parse(body.text)).toEqual(input);
    return route.fulfill({ json: { audio: { base64: speechWav().toString('base64'), format: 'wav', mimeType: 'audio/wav' } } });
  });
  await prepareSpeech(page);
  const composer = page.getByRole('form', { name: 'Speech composer' });
  const textarea = composer.getByRole('textbox', { name: 'Speech text' });
  await textarea.fill('An old draft');
  const text = JSON.stringify(input);
  const dataTransfer = await page.evaluateHandle(text => {
    const data = new DataTransfer();
    data.items.add(new File([text], 'dialogue.json', { type: 'application/json' }));
    return data;
  }, text);
  await textarea.dispatchEvent('drop', { dataTransfer });
  await expect(textarea).toHaveValue(text);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('In Google speech settings, assign a voice to each speaker using the exact names in the transcript.')).toBeVisible();
  const settings = page.getByRole('dialog', { name: 'Speech settings' });
  await composer.getByRole('button', { name: 'Speech settings' }).click();
  await settings.getByRole('tab', { name: 'Google' }).click();
  const googleFields = settings.getByRole('tabpanel', { name: 'Google' });
  const singleVoice = googleFields.getByLabel('Voice', { exact: true }).first();
  const language = googleFields.getByLabel('Language', { exact: true });
  await singleVoice.fill('voice_custom');
  await language.fill('nl-NL');
  const add = settings.getByRole('button', { name: 'Add speaker' });
  await add.click();
  await add.click();
  const first = settings.getByRole('group', { name: 'Speaker 1' });
  await expect(first.getByLabel('Speaker', { exact: true })).toHaveValue('Joe');
  await expect(first.getByRole('button', { name: 'Remove speaker' })).toHaveText('');
  await first.getByLabel('Voice').selectOption('Charon');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'Hello Jane!.wav');
  await page.reload();
  const search = page.getByRole('searchbox', { name: 'Search speech' });
  await search.fill('hi joe');
  await expect(page.locator('.speech-clip-preview')).toHaveText('Hello Jane!…');
  await showSettings(page);
  await addKey(page, 'Google', 'test-google-key');
  await closeSettings(page);
  await expect(modelPicker(page)).toHaveText('gemini-3.8-flash-tts');
  await composer.getByRole('button', { name: 'Speech settings' }).click();
  await settings.getByRole('tab', { name: 'Google' }).click();
  await expect(first.getByLabel('Voice')).toHaveValue('Charon');
  await expect(singleVoice).toHaveValue('voice_custom');
  await expect(language).toHaveValue('nl-NL');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await search.clear();
  await textarea.fill('Single voice');
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.speech-clip-preview').filter({ hasText: /^Single voice$/ })).toBeVisible();
});

test('Google Live settings share voice and language across Web transports and expose reasoning', async ({ page }) => {
  const ids = ['gemini-live-1', 'gemini-live-duplex-1', 'gemini-4-live'];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: ids.map(id => ({
    id: `google/${id}`, type: 'audio', tags: ['realtime'],
  })) } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
  await showSettings(page); await addKey(page, 'Google', 'test-google-key'); await closeSettings(page);
  const config = page.getByRole('dialog', { name: 'Settings', exact: true });
  for (const id of ids) {
    await chooseModel(page, id);
    await expect(page.getByRole('combobox', { name: 'Reasoning level', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await config.getByRole('tab', { name: 'Google', exact: true }).click();
    const voice = config.getByLabel('Voice', { exact: true });
    const language = config.getByLabel('Language', { exact: true });
    if (id === ids[0]) {
      await voice.fill('Kore');
      await language.fill('nl-NL');
      await config.getByRole('button', { name: 'Save', exact: true }).click();
    } else {
      await expect(voice).toHaveValue('Kore');
      await expect(language).toHaveValue('nl-NL');
      await config.getByRole('button', { name: 'Close', exact: true }).click();
    }
  }
});

test('Speech plays supported MP3 while streaming and falls back to saved WAV controls', async ({ page }) => {
  // Consecutive silent MPEG-1 layer III frames, generated locally without a vendor call.
  const frame = Buffer.alloc(417); frame.set([0xff, 0xfb, 0x90, 0x44]);
  const mp3 = Buffer.concat(Array(100).fill(frame)).toString('base64');
  await page.addInitScript(({ mp3, wav }) => {
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (!String(input).endsWith('/gateway/api/speech/stream')) return fetch(input, init);
      const text = JSON.parse(String(init?.body)).text[0].text;
      const type = text === 'WAV fallback' ? 'wav' : 'mp3';
      const encode = (value: object) => new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
      const stream = new ReadableStream({ start(controller) {
        controller.enqueue(encode({ type: 'audio', audio: type === 'wav' ? wav : mp3, audioFormat: { type } }));
        if (type === 'wav') { controller.enqueue(encode({ type: 'finish' })); controller.close(); return; }
        const finish = () => { controller.enqueue(encode({ type: 'finish' })); controller.close(); };
        window.addEventListener('finish-speech-fixture', finish, { once: true, signal: init?.signal ?? undefined });
      } });
      return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  }, { mp3, wav: speechWav().toString('base64') });
  await prepareSpeech(page);
  test.skip(!await page.evaluate(() => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg')), 'MP3 MediaSource is unavailable');
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/speech/stream', exact: true }).click();
  const composer = page.getByRole('form', { name: 'Speech composer' });
  const text = composer.getByRole('textbox', { name: 'Speech text' });
  const send = async (value: string) => { await text.fill(value); await composer.getByRole('button', { name: 'Send', exact: true }).click(); };
  const live = page.locator('audio[aria-label="Live speech playback"]');
  const player = page.getByRole('group', { name: 'Live speech playback', exact: true });
  await send('Play before finish');
  await expect(player).toBeVisible();
  await expect.poll(() => live.evaluate(audio => (audio as HTMLAudioElement).currentTime)).toBeGreaterThan(0);
  await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('finish-speech-fixture')));
  await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(1);
  await send('Cancel before finish');
  await expect(player).toBeVisible();
  await composer.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(player).toBeHidden();
  await expect(live).not.toHaveAttribute('src', /.+/);
  await expect(text).toHaveValue('Cancel before finish');
  await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(1);
  await send('WAV fallback');
  await expect(player).toBeHidden();
  await expect(page.locator('.speech-clip audio')).toHaveCount(2);
});

test('edit masks stay visible for Google and warn instead of silently losing the mask', async ({ page }) => {
  const gemini = 'google/gemini-2.5-flash-image';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }, { id: gemini, type: 'image' }] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await chooseModel(page, 'gemini-2.5-flash-image');
  const composer = page.getByRole('form', { name: 'Image composer' });
  await composer.getByRole('textbox', { name: 'Image prompt' }).fill('Make it brighter');
  await composer.getByRole('button', { name: 'Image settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Image settings' });
  const mask = settings.getByLabel('Edit mask');
  await expect(mask).toBeVisible();
  await mask.setInputFiles({ name: 'mask.png', mimeType: 'image/png', buffer: Buffer.from(imagePng, 'base64') });
  const warning = 'None of the selected models support image masks.';
  await expect(settings.getByText(warning, { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Save image settings', exact: true }).click();
  await expect(page.getByText(warning, { exact: true })).toBeVisible();
  const send = composer.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeDisabled();
  await openRoute(page);
  await page.getByRole('menuitemradio', { name: '/v1/images/generations', exact: true }).click();
  await expect(page.getByText('Remove the mask or choose an image edit route.', { exact: true })).toBeVisible();
  await composer.getByRole('button', { name: 'Image settings' }).click();
  await settings.getByRole('button', { name: 'Remove mask.png', exact: true }).click();
  await settings.getByRole('button', { name: 'Save image settings', exact: true }).click();
  await expect(send).toBeEnabled();
});

test('Images retains its draft when the decision is invalid or stopped', async ({ page }) => {
  let calls = 0;
  let imageCalls = 0;
  const response = Promise.withResolvers<void>();
  await page.route('**/gateway/api/images', route => { imageCalls++; return route.abort(); });
  await page.route('**/gateway/v1/decisions', async route => {
    const attempt = ++calls;
    if (attempt > 1) await response.promise;
    await route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: attempt === 1 ? 'openai/other-image' : gptImage2 }] } }).catch(() => {});
  });
  await prepareImageDecisions(page);
  const prompt = page.getByRole('textbox', { name: 'Image prompt' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await prompt.fill('Keep this draft');
  await send.click();
  await expect(page.getByRole('alert')).toContainText('Decisions did not return one of the selected models.');
  await expect(prompt).toHaveValue('Keep this draft');
  const deciding = page.waitForRequest('**/gateway/v1/decisions');
  await send.click();
  await deciding;
  try {
    await expect(page.getByText('Choosing a model…', { exact: true })).toBeVisible();
    await expect(modelPicker(page)).toBeDisabled();
    await expect(page.locator('.image-shimmer')).toHaveCount(0);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(send).toBeEnabled();
    await expect(prompt).toHaveValue('Keep this draft');
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally { response.resolve(); }
  expect(calls).toBe(2);
  expect(imageCalls).toBe(0);

  const settings = await showSettings(page, 'Agents');
  await settings.getByRole('combobox', { name: 'Select a model', exact: true }).click();
  await settings.getByRole('option', { name: 'None', exact: true }).click();
  await closeSettings(page);
  await modelPicker(page).click();
  await expect(page.getByRole('listbox', { name: 'Model' })).not.toHaveAttribute('aria-multiselectable', 'true');
  await expect(page.getByRole('option', { selected: true })).toHaveText('Imagen');
});

const candidate = 'anthropic/vendor/claude-example';
const candidateLabel = 'Claude candidate';
const decisionModelSummary = `${model}, vendor/claude-example`;

async function prepareModelDecisions(page: Page, primaryModel = model) {
  await page.route('**/gateway/v1/models', (route) => route.fulfill({ json: { data: [
    { id: primaryModel, name: 'GPT Mini', pricing: { input: ' ', output: 1 } },
    { id: candidate, name: 'A non-chat entry', type: 'image', description: 'Not the selected chat model.', pricing: { input: 1, output: 1 } },
    { id: candidate, name: candidateLabel, type: 'language', description: 'A candidate for this request.',
      tags: ['Streaming'], context_window: 8192, max_tokens: 1024,
      pricing: { input: '0.000003', output: 0.000015, input_cache_read: 0, input_cache_write: 0.000004 } },
    { id: 'groq/gpt-4.1-mini', name: 'Groq Mini', type: 'language' },
    { id: 'openai/gpt-6-luna', name: 'Decision model', type: 'decision' },
  ] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await addKey(page, 'Anthropic', 'test-anthropic-key'); await closeSettings(page);
  await modelPicker(page).click();
  await expect(page.getByRole('option', { name: 'Decision model', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: 'GPT Mini', exact: true }).click();
  await page.keyboard.press('Escape');
}

async function selectTwoModels(page: Page, expectedSummary = decisionModelSummary) {
  await chooseModel(page, 'GPT Mini');
  await modelPicker(page).click();
  await page.getByRole('option', { name: candidateLabel, exact: true }).click();
  await expect(page.getByRole('option', { selected: true })).toHaveText([candidateLabel, 'GPT Mini']);
  await expect(page.getByRole('option', { name: 'Groq Mini', exact: true })).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.press('Escape');
  await expect(modelPicker(page)).toHaveText(expectedSummary);
}

test('Route decision uses the model winner, catalog hint and overridden Select Route instructions', async ({ page }) => {
  const instructions = 'Choose a Gateway endpoint for this turn.';
  await page.addInitScript(instructions => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, local: [], assignments: {}, overrides: [{
      id: 'select-route', definition: { name: 'SelectRouteAgent', description: 'A custom route selector.', instructions,
        model: { id: 'openai/gpt-6-luna', type: 'decision' } },
    }] }));
  }, instructions);
  const sequence: string[] = [];
  await page.route('**/gateway/v1/decisions', route => {
    const body = route.request().postDataJSON();
    const question = body.questions[0];
    const choices = question.choices.map(({ value }: { value: string }) => value);
    if (choices.includes(candidate)) {
      sequence.push('model');
      expect(choices).toEqual([model, candidate]);
      return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: candidate }] } });
    }
    sequence.push('route');
    expect(choices).toEqual(['/api/chat', '/v1/responses', '/v1/messages', '/v1/chat/completions']);
    expect(question.instructions).toBe(instructions);
    expect(JSON.parse(body.input)).toEqual({ model: candidate, currentRoute: '/api/chat', nativeEndpointHints: ['/v1/messages'],
      browserTools: false, conversation: [{ role: 'user', text: 'Run the analysis end to end' }] });
    return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: '/v1/messages', confidence: 0.9 }] } });
  });
  await page.route('**/gateway/v1/messages', route => {
    sequence.push('chat');
    expect(route.request().postDataJSON().model).toBe(candidate);
    return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse('/v1/messages', candidate, [], 'Native Messages reply.') });
  });
  await prepareModelDecisions(page);
  await selectTwoModels(page);
  const settings = await showSettings(page, 'Decisions');
  await settings.getByRole('switch', { name: 'Route decision', exact: true }).check();
  await closeSettings(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Run the analysis end to end'); await composer.press('Enter');
  await expect(page.getByText('Native Messages reply.', { exact: true })).toBeVisible();
  expect(sequence).toEqual(['model', 'route', 'chat']);
  await openRoute(page, 'Gateway');
  await expect(page.getByRole('menuitemradio', { name: '/api/chat', exact: true })).toBeChecked();
  await page.keyboard.press('Escape');

  const card = page.getByRole('article').filter({ hasText: 'Native Messages reply.' }).getByRole('region', { name: 'Assistant activity' });
  const title = card.getByText('Route decision', { exact: true });
  await expect(card).toHaveCount(0);
  const chatSettings = await showSettings(page, 'Chat');
  const showDecisions = chatSettings.getByRole('switch', { name: 'Show decisions', exact: true });
  await expect(showDecisions).not.toBeChecked();
  await showDecisions.check();
  await closeSettings(page);
  await expect(title).toBeVisible();
  const input = card.getByRole('tabpanel', { name: 'Input', exact: true });
  await expect(input).toContainText(instructions);
  await expect(input).toContainText('/api/chat');
  await expect(input).not.toContainText('Run the analysis end to end');
  await card.getByRole('tab', { name: 'Output', exact: true }).click();
  const output = card.getByRole('tabpanel', { name: 'Output', exact: true });
  await expect(output).toContainText('selectedRoute');
  await expect(output).toContainText('/v1/messages');
  await expect(output).toContainText('0.9');
  await card.getByRole('button', { name: 'Previous activity', exact: true }).click();
  await expect(card.getByText('Decision', { exact: true })).toBeVisible();

  await page.reload();
  await expect(title).toBeVisible();
  await showSettings(page, 'Chat');
  await showDecisions.uncheck();
  await closeSettings(page);
  await expect(card).toHaveCount(0);
  expect(sequence).toEqual(['model', 'route', 'chat']);
});

test('Route decision is off by default, falls back on invalid choices and does nothing when Hosted is selected', async ({ page }) => {
  let decisions = 0;
  let replies = 0;
  await page.route('**/gateway/v1/decisions', route => {
    const choice = ++decisions === 1 ? 'not-a-gateway-route' : '/api/chat';
    return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice }] } });
  });
  await page.route('**/gateway/api/chat', route => route.fulfill(pluginResponse(++replies, undefined, `API Chat reply ${replies}.`)));
  await prepareModelDecisions(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (prompt: string, reply: number) => {
    await composer.fill(prompt); await composer.press('Enter');
    await expect(page.getByText(`API Chat reply ${reply}.`, { exact: true })).toBeVisible();
  };
  const settings = await showSettings(page, 'Decisions');
  const toggle = settings.getByRole('switch', { name: 'Route decision', exact: true });
  await expect(toggle).not.toBeChecked();
  await closeSettings(page);
  await send('Default route', 1);
  expect(decisions).toBe(0);

  await showSettings(page, 'Decisions'); await toggle.check(); await closeSettings(page);
  await send('Choose a route', 2);
  await send('Choose the current route', 3);
  expect(decisions).toBe(2);

  const chatSettings = await showSettings(page, 'Chat');
  await chatSettings.getByRole('switch', { name: 'Show decisions', exact: true }).check();
  await closeSettings(page);
  const routeCard = (reply: number) => page.getByRole('article').filter({ hasText: `API Chat reply ${reply}.` })
    .getByRole('region', { name: 'Assistant activity' });
  await expect(routeCard(1)).toHaveCount(0);
  const fallback = routeCard(2);
  await expect(fallback.getByText('Route decision', { exact: true })).toBeVisible();
  await expect(fallback.getByText('Fallback used', { exact: true })).toBeVisible();
  await fallback.getByRole('tab', { name: 'Output', exact: true }).click();
  await expect(fallback.getByRole('tabpanel', { name: 'Output', exact: true })).toContainText('/api/chat');
  const unchanged = routeCard(3);
  await expect(unchanged.getByText('Route decision', { exact: true })).toBeVisible();
  await expect(unchanged.getByText('Completed', { exact: true })).toBeVisible();

  await showSettings(page, 'Decisions');
  const execution = settings.getByRole('combobox', { name: 'Execution', exact: true });
  const selectExecution = async (value: 'Client' | 'Hosted') => {
    if (await execution.evaluate(el => el instanceof HTMLSelectElement)) await execution.selectOption(value.toLowerCase());
    else await selectOptionByName(page, execution, value);
  };
  await selectExecution('Hosted');
  await expect(toggle).toBeDisabled(); await closeSettings(page);
  await send('Hosted execution with a single selected model', 4);
  await expect(routeCard(4)).toHaveCount(0);
  expect(decisions).toBe(2);
  await page.reload();
  await showSettings(page, 'Decisions');
  await expect(toggle).toBeDisabled();
  await selectExecution('Client');
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
});

test('Route decision preserves the OpenAI encrypted reasoning opt-out and rejects incompatible endpoints', async ({ page }) => {
  await page.addInitScript(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik-chat-preferences:${scope}`, JSON.stringify({ routeDecision: true,
      providerSettings: { openai: { includeEncryptedReasoning: false } } }));
  });
  const sequence: string[] = [];
  let routeDecisions = 0;
  await page.route('**/gateway/v1/decisions', route => {
    const { input, questions: [{ choices }] } = route.request().postDataJSON();
    const values = choices.map(({ value }: { value: string }) => value);
    const modelDecision = values.includes(model);
    sequence.push(modelDecision ? 'model' : 'route');
    if (!modelDecision) {
      expect(values).toEqual(['/api/chat', '/v1/responses']);
      expect(JSON.parse(input).model).toBe(model);
    }
    const choice = modelDecision ? model : ++routeDecisions === 1 ? '/v1/responses' : '/v1/messages';
    return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice }] } });
  });
  await page.route('**/gateway/v1/responses', route => {
    sequence.push('responses');
    expect(route.request().postDataJSON()).toMatchObject({ model, include: [] });
    return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse('/v1/responses', model, [], 'Native opt-out reply.') });
  });
  await page.route('**/gateway/api/chat', route => {
    sequence.push('api');
    expect(route.request().postDataJSON()).toMatchObject({ model, providerMetadata: { openai: { include: [] } } });
    return route.fulfill(pluginResponse(2, undefined, 'API opt-out fallback.'));
  });
  await prepareModelDecisions(page);
  await selectTwoModels(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Choose a native route with encrypted reasoning off'); await composer.press('Enter');
  await expect(page.getByText('Native opt-out reply.', { exact: true })).toBeVisible();
  await composer.fill('Keep the opt-out if the choice was invalid'); await composer.press('Enter');
  await expect(page.getByText('API opt-out fallback.', { exact: true })).toBeVisible();
  expect(sequence).toEqual(['model', 'route', 'responses', 'model', 'route', 'api']);
});

test('Route decision can choose API Chat or native with tools enabled and pins each continuation', async ({ page }) => {
  const plugin = 'local_ai_models_search';
  let decisions = 0;
  let apiCalls = 0;
  let nativeCalls = 0;
  await page.route('**/gateway/v1/decisions', route => {
    decisions++;
    const { input, questions: [{ choices }] } = route.request().postDataJSON();
    expect(choices.map(({ value }: { value: string }) => value)).toEqual(['/api/chat', '/v1/responses', '/v1/messages', '/v1/chat/completions']);
    expect(JSON.parse(input)).toMatchObject({ currentRoute: decisions === 1 ? '/v1/chat/completions' : '/api/chat', browserTools: true, model });
    const choice = decisions === 1 ? '/api/chat' : '/v1/chat/completions';
    return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice }] } });
  });
  await page.route('**/gateway/api/chat', route => {
    const request = route.request().postDataJSON();
    expect(request.model).toBe(model);
    expect(request.tools).toContainEqual(expect.objectContaining({ name: plugin }));
    expect(JSON.stringify(request)).not.toContain('streaik_client_route_decision');
    if (++apiCalls === 1) return route.fulfill(pluginResponse(1, { name: plugin, input: { query: 'GPT Mini' } }));
    expect(request.messages.at(-1).parts).toContainEqual(expect.objectContaining({ state: 'output-available', toolCallId: 'plugin-call-1' }));
    return route.fulfill({ ...pluginResponse(2, undefined, 'unused'), body: sse('Approved reply.', 2).replace(/^data: [^\n]+\n\n/, '') });
  });
  await page.route('**/gateway/v1/chat/completions', route => {
    const request = route.request().postDataJSON();
    expect(request.model).toBe(model);
    expect(request.tools).toContainEqual(expect.objectContaining({ function: expect.objectContaining({ name: plugin }) }));
    expect(JSON.stringify(request)).not.toContain('streaik_client_route_decision');
    const first = ++nativeCalls === 1;
    if (!first) expect(request.messages).toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: 'native-plugin' }));
    return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse('/v1/chat/completions', model,
      first ? [{ id: 'native-plugin', name: plugin, input: { query: 'GPT Mini' } }] : [], 'Native tool reply.') });
  });
  await prepareModelDecisions(page);
  await enableLocalPlugins(page, 'Artificial Intelligence');
  const settings = await showSettings(page, 'Decisions');
  await settings.getByRole('switch', { name: 'Route decision', exact: true }).check();
  await closeSettings(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();
  await composer.fill('Search for models and ask me to approve'); await composer.press('Enter');
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeVisible();
  expect(apiCalls).toBe(1);
  await approve.click();
  await expect(page.getByText('Approved reply.', { exact: true })).toBeVisible();

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await composer.fill('Run the native model search end to end'); await composer.press('Enter');
  await expect(page.getByText('Native tool reply.', { exact: true })).toBeVisible();
  await expect(approve).toHaveCount(0);
  expect({ decisions, apiCalls, nativeCalls }).toEqual({ decisions: 2, apiCalls: 2, nativeCalls: 2 });
});

for (const endpoint of ['/api/chat', '/v1/responses'] as const) test(`Hosted Decisions can route to its own language model on ${endpoint}`, async ({ page }) => {
  const models = ['openai/gpt-6-luna', 'openai/gpt-6.1-terra', 'openai/gpt-6.2-sol'];
  const [luna, terra] = models;
  const api = endpoint === '/api/chat';
  const decisionRequests: { model: string; questions: { choices: { value: string }[] }[] }[] = [];
  const chatRequests: { model: string; tools?: object[] }[] = [];
  // Keep background welcome and title requests out of this routing test.
  await page.addInitScript(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, local: [], overrides: [],
      assignments: { 'welcome-message': null, 'conversation-name': null } }));
  });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    ...models.map(id => ({ id, type: 'language' })), { id: luna, type: 'decision', name: 'Luna Decisions' },
  ] } }));
  await page.route('**/gateway/v1/decisions', route => {
    decisionRequests.push(route.request().postDataJSON());
    return route.fulfill({ json: { answers: [{ type: 'choice', name: 'chat_model', choice: terra }] } });
  });
  await page.route(`**/gateway${endpoint}`, route => {
    const turn = chatRequests.push(route.request().postDataJSON());
    const [reply, winner] = turn === 1 ? ['Client chose Terra.', terra] : ['Hosted chose Luna.', luna];
    return route.fulfill({ contentType: 'text/event-stream', ...(api && { headers: { 'x-vercel-ai-ui-message-stream': 'v1' } }),
      body: api ? sse(reply, turn, winner) : nativeToolSse(endpoint, winner, [], reply) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  if (!api) {
    await openRoute(page, 'Gateway');
    await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
  }
  await expect(modelPicker(page)).toHaveText('gpt-6-luna, gpt-6.1-terra, gpt-6.2-sol');
  await modelPicker(page).click();
  await expect(page.getByRole('option', { name: 'Luna Decisions', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Route in the client'); await composer.press('Enter');
  await expect(page.getByText('Client chose Terra.', { exact: true })).toBeVisible();
  expect(decisionRequests).toHaveLength(1);
  expect(decisionRequests[0].model).toBe(luna);
  expect(decisionRequests[0].questions[0].choices.map(({ value }) => value)).toEqual(models);
  expect(chatRequests[0].model).toBe(terra);
  expect(chatRequests[0].tools ?? []).not.toContainEqual(expect.objectContaining({ name: 'select_model' }));

  const settings = await showSettings(page, 'Decisions');
  const execution = settings.getByRole('combobox', { name: 'Execution', exact: true });
  if (await execution.evaluate(el => el instanceof HTMLSelectElement)) await execution.selectOption('hosted');
  else await selectOptionByName(page, execution, 'Hosted');
  await closeSettings(page);
  await composer.fill('Route on the gateway'); await composer.press('Enter');
  await expect(page.getByText('Hosted chose Luna.', { exact: true })).toBeVisible();
  expect(decisionRequests).toHaveLength(1);
  expect(chatRequests).toHaveLength(2);
  expect(chatRequests[1].model).toBe(luna);
  expect(chatRequests[1].tools).toContainEqual(api
    ? { name: 'select_model', inputSchema: { type: 'object', select_model: { models } } }
    : { type: 'select_model', name: 'select_model', models });
  const reply = page.getByRole('article').filter({ hasText: 'Hosted chose Luna.' });
  await expect(reply.getByText('gpt-6-luna', { exact: true })).toBeVisible();
});

test('Hosted Decisions is opt-in and an API Chat continuation uses the selected model', async ({ page }) => {
  let chatCalls = 0;
  let decisionCalls = 0;
  const plugin = 'local_ai_models_search';
  await page.route('**/gateway/v1/decisions', route => {
    decisionCalls++;
    expect(decisionCalls).toBe(1);
    return route.fulfill({ json: { answers: [{ type: 'choice', name: 'chat_model', choice: candidate }] } });
  });
  await page.route('**/gateway/api/chat', async route => {
    const request = route.request();
    const body = request.postDataJSON();
    const selector = body.tools?.filter(({ name }: { name: string }) => name === 'select_model');
    expect(await request.headerValue('x-anthropic-key')).toBe('test-anthropic-key');
    if (++chatCalls === 1) {
      expect(decisionCalls).toBe(1);
      expect(body.model).toBe(candidate);
      expect(selector ?? []).toEqual([]);
      return route.fulfill({ ...pluginResponse(1, undefined, 'Client selection complete.'), body: sse('Client selection complete.', 1, candidate) });
    }
    if (chatCalls === 2) {
      expect(await request.headerValue('x-openai-key')).toBe(fakeKey);
      expect(body.model).toBe('openai/gpt-6-luna');
      expect(selector).toEqual([{ name: 'select_model', inputSchema: { type: 'object', select_model: { models: [model, candidate] } } }]);
      expect(body.tools).toContainEqual(expect.objectContaining({ name: plugin }));
      return route.fulfill(pluginResponse(2, { name: plugin, input: { query: 'GPT Mini' }, answerModel: candidate }));
    }
    expect(body.model).toBe(candidate);
    expect(selector).toEqual([]);
    expect(await request.headerValue('x-openai-key')).toBeNull();
    expect(body.messages.at(-1).parts).toContainEqual(expect.objectContaining({ state: 'output-available', toolCallId: 'plugin-call-2' }));
    return route.fulfill({ ...pluginResponse(3, undefined, 'Hosted continuation complete.'),
      body: sse('Hosted continuation complete.', 3, candidate).replace(/^data: [^\n]+\n\n/, '') });
  });
  await prepareModelDecisions(page);
  await selectTwoModels(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Select a model in the client');
  await composer.press('Enter');
  await expect(page.getByText('Client selection complete.', { exact: true })).toBeVisible();
  const settings = await showSettings(page, 'Decisions');
  expect((await settings.getByRole('tab').allTextContents()).slice(-2)).toEqual(['Speech', 'Decisions']);
  const execution = settings.getByRole('combobox', { name: 'Execution', exact: true });
  const value = () => execution.evaluate(el => el instanceof HTMLSelectElement ? el.value : el.textContent);
  await expect.poll(value).toMatch(/client/i);
  if (await execution.evaluate(el => el instanceof HTMLSelectElement)) await execution.selectOption('hosted');
  else await selectOptionByName(page, execution, 'Hosted');
  await closeSettings(page);
  await enableLocalPlugins(page, 'Artificial Intelligence');
  await composer.fill('Use the model search');
  await composer.press('Enter');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Hosted continuation complete.', { exact: true })).toBeVisible();
  expect(chatCalls).toBe(3);
  expect(decisionCalls).toBe(1);
  await page.reload();
  await showSettings(page, 'Decisions');
  await expect.poll(value).toMatch(/hosted/i);
  await settings.getByRole('tab', { name: 'General', exact: true }).click();
  await selectOptionByName(page, settings.getByRole('combobox', { name: 'Language', exact: true }), 'Nederlands');
  const translated = page.getByRole('dialog', { name: 'Instellingen', exact: true });
  await translated.getByRole('tab', { name: 'Beslissen', exact: true }).click();
  await expect(translated.getByRole('combobox', { name: 'Uitvoering', exact: true })).toBeVisible();
  await expect(translated.getByRole('switch', { name: 'Beslis route', exact: true })).toBeDisabled();
});

test('long shadcn conversations scroll without moving the composer or the page', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('streaik.theme', 'shadcn');
    localStorage.setItem('streaik.color-mode', 'dark');
  });
  await page.route('**/gateway/v1/decisions', route => route.fulfill({ json: {
    answers: [{ type: 'choice', name: 'chat_model', choice: candidate }],
  } }));
  await page.route('**/gateway/api/chat', route => route.fulfill({ contentType: 'text/event-stream',
    headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('End of the conversation.', 1, candidate) }));
  await prepareModelDecisions(page);
  await (await showSettings(page, 'Chat')).getByRole('switch', { name: 'Show decisions', exact: true }).check();
  await closeSettings(page);
  await selectTwoModels(page);

  const transcript = page.getByRole('region', { name: 'Conversation', exact: true });
  const composer = page.getByRole('form', { name: 'Message composer', exact: true });
  const message = composer.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill(Array.from({ length: 100 }, (_, index) => `Long conversation line ${index + 1}`).join('\n'));
  await message.press('Enter');
  const reply = transcript.getByText('End of the conversation.', { exact: true });
  await expect(reply).toBeVisible();

  const card = transcript.getByRole('region', { name: 'Assistant activity' });
  await expect(card.getByText('Decision', { exact: true })).toBeVisible();
  const input = card.getByRole('tabpanel', { name: 'Input', exact: true });
  await input.getByRole('button', { name: 'Expand all' }).click();
  const tree = input.getByRole('tree');
  await expect.poll(() => tree.evaluate(node => {
    node.scrollTop = node.scrollHeight;
    return node.scrollTop;
  })).toBeGreaterThan(0);

  const expectNoPageScroll = async () => {
    expect(await page.evaluate(() => {
      const root = document.scrollingElement!;
      return root.scrollHeight - root.clientHeight;
    }), 'document should have no vertical scroll range').toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  };
  const dock = await composer.boundingBox();
  await transcript.evaluate(node => { node.scrollTop = 0; });
  await expectNoPageScroll();
  expect(await composer.boundingBox()).toEqual(dock);

  const viewport = (await transcript.boundingBox())!;
  await page.mouse.move(viewport.x + 4, viewport.y + viewport.height / 2);
  await page.mouse.wheel(0, 10_000);
  await expect(reply).toBeInViewport();
  await page.mouse.wheel(0, 10_000);
  await expectNoPageScroll();
  expect(await composer.boundingBox()).toEqual(dock);

  await page.setViewportSize({ width: 390, height: 640 });
  await expect(composer).toBeInViewport({ ratio: 1 });
  await expectNoPageScroll();
  await composer.getByRole('button', { name: /^(Add attachments|Add to message)$/ }).click();
  await expect(page.getByRole('menu', { name: /^(Add attachments|Add to message)$/ }).getByRole('menuitem', { name: 'Files', exact: true })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expectNoPageScroll();
});

test('BYOK chooses between chat models through the selected Decisions route, or bypasses it when Off', async ({ page }) => {
  const pricedModel = 'openai/gpt-5.4-mini';
  const pricedSummary = 'gpt-5.4-mini, vendor/claude-example';
  const bundled = directory.providers.find(({ id }) => id === 'openai')?.tokenPricing?.[pricedModel];
  expect(bundled, `${pricedModel} must have bundled pricing to exercise the fallback`).toBeDefined();
  const calls: string[] = [];
  for (const endpoint of ['/v1/decisions', '/api/decisions']) {
    await page.route(`**/gateway${endpoint}`, async (route) => {
      calls.push(endpoint);
      expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
      expect(await route.request().headerValue('x-anthropic-key')).toBeNull();
      const body = route.request().postDataJSON();
      expect(body.model).toBe('openai/gpt-6-luna');
      const openAI = endpoint === '/v1/decisions';
      const question = openAI ? body.questions[0] : body.questions.chat_model;
      expect(question.instructions).toContain('Choose one offered model');
      expect(question.instructions).toContain('prefer the lower expected cost');
      const criteria: Record<string, string> = openAI
        ? Object.fromEntries(question.choices.map(({ value, description }: { value: string; description: string }) => [value, description]))
        : question.criteria;
      expect(Object.keys(criteria)).toEqual([pricedModel, candidate]);
      expect(JSON.parse(criteria[pricedModel])).toStrictEqual({ name: 'GPT Mini', provider: 'openai', tags: [], pricing: bundled });
      expect(JSON.parse(criteria[candidate])).toStrictEqual({ name: candidateLabel, provider: 'anthropic', description: 'A candidate for this request.',
        tags: ['streaming'], contextWindow: 8192, maxTokens: 1024,
        pricing: { input: 0.000003, output: 0.000015, cacheRead: 0, cacheWrite: 0.000004 } });
      expect((openAI ? JSON.parse(body.input) : body.state[0].value).at(-1)).toEqual({ role: 'user', text: `Send through ${endpoint}` });
      const answer = { type: 'choice', choice: candidate };
      await route.fulfill({ json: { answers: openAI ? [{ ...answer, name: 'chat_model', confidence: 0.85,
        probabilities: [{ value: pricedModel, probability: 0.22 }, { value: candidate, probability: 0.78 }] }]
        : { chat_model: { ...answer, probabilities: { [pricedModel]: 0.33, [candidate]: 0.67 } } } } });
    });
  }
  await page.route('**/gateway/api/chat', async (route) => {
    const body = route.request().postDataJSON();
    expect(JSON.stringify(body.messages)).not.toContain('streaik_client_model_decision');
    const routed = /Send through/.test(body.messages.at(-1).parts[0].text);
    const winner = routed ? candidate : pricedModel;
    expect(body).toMatchObject({ model: winner, reasoning: 'medium' });
    expect(body.decision).toBeUndefined();
    expect(await route.request().headerValue('x-openai-key')).toBe(routed ? null : fakeKey);
    expect(await route.request().headerValue('x-anthropic-key')).toBe(routed ? 'test-anthropic-key' : null);
    const turn = calls.length + (routed ? 0 : calls.length ? 10 : 0);
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse(`Reply ${turn}`, turn, winner) });
  });
  await prepareModelDecisions(page, pricedModel);
  const send = async (text: string, turn: number) => {
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(text); await composer.press('Enter');
    await expect(page.getByText(`Reply ${turn}`, { exact: true })).toBeVisible();
  };
  await openRoute(page, 'Decisions');
  await expect(page.getByRole('menuitemradio', { name: '/v1/decisions', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: '/v1/decisions', exact: true }).click();
  await chooseModel(page, 'GPT Mini');
  const reasoning = page.getByRole('combobox', { name: 'Reasoning level', exact: true });
  if (await reasoning.evaluate(el => el instanceof HTMLSelectElement)) await reasoning.selectOption('medium');
  else await selectOptionByName(page, reasoning, 'Medium');
  await send('One model only', 0);
  expect(calls).toEqual([]);
  const decisions = page.getByText('Decision', { exact: true });
  await expect(decisions).toHaveCount(0);
  await selectTwoModels(page, pricedSummary);
  await send('Send through /v1/decisions', 1);
  await expect(decisions).toHaveCount(0);
  const outputSettings = await showSettings(page, 'Chat');
  const toggle = outputSettings.getByRole('switch', { name: 'Show decisions', exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await closeSettings(page);
  const card = page.getByRole('article').filter({ hasText: 'Reply 1' }).getByRole('region', { name: 'Assistant activity' });
  await expect(card.getByText('Decision', { exact: true })).toBeVisible();
  const input = card.getByRole('tabpanel', { name: 'Input', exact: true });
  await expect(input).toContainText('/v1/decisions');
  await expect(input).toContainText('Choose one offered model');
  await expect(input).not.toContainText('Send through /v1/decisions');
  await card.getByRole('tab', { name: 'Output', exact: true }).click();
  const output = card.getByRole('tabpanel', { name: 'Output', exact: true });
  await expect(output).toContainText(candidate);
  await expect(output).toContainText('confidence');
  await expect(output).toContainText('0.85');
  await output.getByRole('button', { name: 'Expand all' }).click();
  await expect(output).toContainText('0.78');

  await showSettings(page, 'Chat');
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await closeSettings(page);
  await expect(decisions).toHaveCount(0);
  await openRoute(page, 'Decisions');
  await page.getByRole('menuitemradio', { name: '/api/decisions', exact: true }).click();
  await send('Send through /api/decisions', 2);
  await expect(decisions).toHaveCount(0);
  const settings = await showSettings(page);
  await settings.getByRole('tab', { name: 'Agents', exact: true }).click();
  const role = settings.getByRole('combobox', { name: 'Select a model', exact: true });
  await role.click();
  await settings.getByRole('option', { name: 'None', exact: true }).click();
  await closeSettings(page);
  await expect(modelPicker(page)).toHaveText('GPT Mini');
  await modelPicker(page).click();
  await expect(page.getByRole('listbox', { name: 'Model' })).not.toHaveAttribute('aria-multiselectable', 'true');
  await expect(page.getByRole('option', { selected: true })).toHaveText('GPT Mini');
  await page.keyboard.press('Escape');
  await showSettings(page);
  await settings.getByRole('tab', { name: 'Agents', exact: true }).click();
  await role.click();
  await settings.getByRole('option', { name: 'SelectModelAgent', exact: true }).click();
  await expect(role).toHaveText('SelectModelAgent');
  const { origins } = await page.context().storageState();
  const savedAgents = origins.flatMap(({ localStorage }) => localStorage).find(({ name }) => name.startsWith('streaik.agents.v1:'));
  expect(savedAgents && JSON.parse(savedAgents.value).assignments).toEqual({});
  await closeSettings(page);
  await expect(modelPicker(page)).toHaveText(pricedSummary);
  await openRoute(page, 'Decisions');
  await page.getByRole('menuitemradio', { name: 'Off', exact: true }).click();
  await expect(modelPicker(page)).toHaveText('GPT Mini');
  await send('Manual model only', 12);
  expect(calls).toEqual(['/v1/decisions', '/api/decisions']);
  await page.reload();
  await expect(page.getByText('Reply 2', { exact: true })).toBeVisible();
  await expect(decisions).toHaveCount(0);
  await showSettings(page, 'Chat');
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await closeSettings(page);
  await expect(decisions).toHaveCount(2);
  const apiCard = page.getByRole('article').filter({ hasText: 'Reply 2' }).getByRole('region', { name: 'Assistant activity' });
  await apiCard.getByRole('tab', { name: 'Output', exact: true }).click();
  const apiOutput = apiCard.getByRole('tabpanel', { name: 'Output', exact: true });
  await apiOutput.getByRole('button', { name: 'Expand all' }).click();
  await expect(apiOutput).toContainText('0.67');
  await expect(apiOutput).not.toContainText('confidence');
  await openRoute(page, 'Decisions');
  await expect(page.getByRole('menuitemradio', { name: 'Off', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.evaluate(() => localStorage.setItem('streaik.language', 'nl'));
  await page.reload();
  await expect(page.getByText('Beslissing', { exact: true })).toHaveCount(2);
});

for (const [provider, keyLabel, name] of [
  ['openai', 'OpenAI', 'apply_patch'], ['anthropic', 'Anthropic', 'str_replace_based_edit_tool'], ['google', 'Google', 'local_canvas_create'],
  ['openai', 'OpenAI', 'local_canvas_create'], ['anthropic', 'Anthropic', 'local_canvas_create'],
] as const) {
  test(`${provider} API Chat ${name} awaits approval and saves Markdown in Files`, async ({ page }) => {
    const model = `${provider}/editor-test`;
    const title = `${keyLabel} Editor Fixture`;
    const file = 'editor-notes.md';
    const text = '# Workspace notes';
    const canvas = name === 'local_canvas_create';
    await page.addInitScript(({ canvas }) => {
      const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
      const key = `streaik-chat-preferences:${scope}`;
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ plugins: ['local-canvas'], ...(!canvas && { providerSettings: {
        openai: { tools: [{ type: 'apply_patch' }] },
        anthropic: { tools: [{ type: 'text_editor_20250728', name: 'str_replace_based_edit_tool' }] },
      } }) }));
    }, { canvas });
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, name: title, type: 'language' }] } }));
    const requests: { tools?: { name: string }[]; providerMetadata?: Record<string, { tools: unknown[] }>; messages: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
    const id = 'call_editor_1';
    const headers = { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' };
    await page.route('**/gateway/api/chat', route => {
      const round = requests.push(route.request().postDataJSON());
      if (round % 2 === 0) return route.fulfill({ headers, body: sse(`Finished editing ${round / 2}`, round, model).replace(/^data: [^\n]+\n\n/, '') });
      const call = (round + 1) / 2, callId = `call_editor_${call}`, itemId = `apc_editor_${call}`;
      const operation = call === 1 ? { type: 'create_file', path: file, diff: `+${text}` }
        : call === 2 ? { type: 'update_file', path: file, diff: '@@\n-# Workspace notes\n+# Updated notes' }
          : { type: 'delete_file', path: file };
      const input = name === 'apply_patch' ? { callId, itemId, operation }
        : canvas ? { path: 'editor-notes', file_text: text } : { command: 'create', path: file, file_text: text };
      const frames = [
        { type: 'start' }, { type: 'start-step' },
        { type: 'tool-input-available', toolCallId: callId, toolName: name, input, dynamic: true, providerExecuted: false,
          ...(name === 'apply_patch' && { providerMetadata: { openai: { itemId } } }) },
        { type: 'tool-approval-request', toolCallId: callId, approvalId: `review-editor-${call}`, signature: 'fixture-signature' },
        { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
      ];
      return route.fulfill({ headers, body: frames.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
    });
    await page.goto('/');
    await showSettings(page); await addKey(page, keyLabel, `fixture-${provider}`); await closeSettings(page);
    await chooseModel(page, title);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Save notes in Files.'); await composer.press('Enter');
    const approve = page.getByRole('dialog', { name: 'Tool', exact: true }).getByRole('button', { name: 'Approve', exact: true });
    await expect(approve).toBeVisible();
    expect(requests).toHaveLength(1);
    expect(requests[0].tools?.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'local_canvas_create', 'local_canvas_read', 'local_canvas_insert', 'local_canvas_replace',
    ]));
    if (canvas) expect(requests[0].providerMetadata?.[provider]?.tools ?? []).toEqual([]);
    else expect(requests[0].providerMetadata?.[provider].tools).toEqual([provider === 'openai'
      ? { type: 'apply_patch' } : { type: 'text_editor_20250728', name }]);
    await approve.click();
    await expect(page.getByText('Finished editing 1', { exact: true })).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1].messages.flatMap(message => message.parts)).toContainEqual(expect.objectContaining({ toolCallId: id, state: 'output-available',
      output: name === 'apply_patch' ? { status: 'completed', output: `Created ${file}.` } : !canvas
        ? `Created ${file}.` : expect.objectContaining({ structuredContent: { text: `Created ${file}.` } }) }));
    expect(JSON.stringify(requests[1])).not.toContain('streaikMarkdownPreview');
    const assertSnapshot = async (turn: number, heading: string) => {
      const card = page.getByRole('article', { name: 'Assistant' }).filter({ hasText: `Finished editing ${turn}` });
      await expect(card.getByRole('tab', { name: file, exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(card.getByRole('tabpanel', { name: file }).getByRole('heading', { name: heading, exact: true })).toBeVisible();
    };
    await assertSnapshot(1, 'Workspace notes');
    if (name === 'apply_patch') {
      for (const [command, turn] of [['Update the notes.', 2], ['Delete the notes.', 3]] as const) {
        await composer.fill(command); await composer.press('Enter');
        await approve.click();
        await expect(page.getByText(`Finished editing ${turn}`, { exact: true })).toBeVisible();
      }
      expect(JSON.stringify(requests)).not.toContain('streaikMarkdownPreview');
      expect(JSON.stringify(requests[5])).toContain(`Deleted ${file}.`);
      await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
      await page.reload();
      await assertSnapshot(1, 'Workspace notes');
      await assertSnapshot(2, 'Updated notes');
      await expect(page.getByRole('tab', { name: file, exact: true })).toHaveCount(2);
      return;
    }
    await page.getByRole('button', { name: 'More pages', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Files', exact: true }).click();
    await expect(page.getByText(file, { exact: true }).first()).toBeVisible();
  });
}

for (const [provider, keyLabel, endpoint] of [
  ['openai', 'OpenAI', '/v1/responses'], ['anthropic', 'Anthropic', '/v1/messages'], ['google', 'Google', '/v1/chat/completions'],
] as const) {
  test(`${endpoint} editor continues in the browser with its native tool result`, async ({ page }) => {
    const model = `${provider}/editor-test`, title = `${keyLabel} Editor Fixture`;
    const file = 'native-notes.md', text = '# Native notes', done = 'Finished native editing';
    const name = provider === 'anthropic' ? 'str_replace_based_edit_tool' : 'local_canvas_create';
    const input = { ...(provider === 'anthropic' && { command: 'create' }), path: file, file_text: text };
    const operation = { type: 'create_file', path: file, diff: `+${text}` };
    await page.addInitScript(() => {
      const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
      const key = `streaik-chat-preferences:${scope}`;
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ plugins: ['local-canvas'], providerSettings: {
        openai: { tools: [{ type: 'apply_patch' }] },
        anthropic: { tools: [{ type: 'text_editor_20250728', name: 'str_replace_based_edit_tool' }] },
      } }));
    });
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, name: title, type: 'language' }] } }));
    const requests: { input?: unknown[]; messages?: { content: unknown; role: string; tool_call_id?: string }[] }[] = [];
    await page.route(`**/gateway${endpoint}`, route => {
      const first = requests.push(route.request().postDataJSON()) === 1;
      const id = first ? 'initial' : 'final';
      let frames: object[];
      if (provider === 'openai') {
        const envelope = { id: `resp_${id}`, created_at: 1, model, usage: { input_tokens: 3, output_tokens: 3 } };
        const item = first ? { type: 'apply_patch_call', id: 'apc_notes', call_id: 'call_notes', status: 'completed', operation }
          : { type: 'message', id: 'msg_final', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: done, annotations: [] }] };
        frames = [{ type: 'response.created', response: envelope },
          { type: 'response.output_item.added', output_index: 0, item: first ? { ...item, status: 'in_progress', operation: { ...operation, diff: '' } } : { ...item, status: 'in_progress', content: [] } },
          ...(!first ? [{ type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: done }] : []),
          { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: { ...envelope, output: [item] } }];
      } else if (provider === 'anthropic') {
        frames = [{ type: 'message_start', message: { type: 'message', id, role: 'assistant', model, content: [], usage: { input_tokens: 3, output_tokens: 0 } } },
          { type: 'content_block_start', index: 0, content_block: first ? { type: 'tool_use', id: 'call_notes', name, input: {} } : { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: first ? { type: 'input_json_delta', partial_json: JSON.stringify(input) } : { type: 'text_delta', text: done } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: first ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 3 } }, { type: 'message_stop' }];
      } else {
        frames = [{ id, object: 'chat.completion.chunk', model, created: 1, choices: [{ index: 0,
          delta: { role: 'assistant', ...(first ? { tool_calls: [{ index: 0, id: 'call_notes', type: 'function', function: { name, arguments: JSON.stringify(input) } }] } : { content: done }) },
          finish_reason: first ? 'tool_calls' : 'stop' }] }];
      }
      return route.fulfill({ contentType: 'text/event-stream', body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
    });
    await page.goto('/');
    await showSettings(page); await addKey(page, keyLabel, `fixture-${provider}`); await closeSettings(page);
    await chooseModel(page, title);
    await openRoute(page, 'Gateway');
    await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Write a Markdown file.'); await composer.press('Enter');
    await expect(page.getByText(done, { exact: true })).toBeVisible();
    expect(requests).toHaveLength(2);
    const followup = requests[1];
    if (provider === 'openai') expect(followup.input).toContainEqual({ type: 'apply_patch_call_output', call_id: 'call_notes', status: 'completed', output: `Created ${file}.` });
    else if (provider === 'anthropic') expect(followup.messages?.flatMap(message => message.content)).toContainEqual(expect.objectContaining({ type: 'tool_result', tool_use_id: 'call_notes', content: `Created ${file}.` }));
    else expect(followup.messages).toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: 'call_notes' }));
    await expect(page.getByRole('tab', { name: file, exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Native notes', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'More pages', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Files', exact: true }).click();
    await expect(page.getByText(file, { exact: true }).first()).toBeVisible();
  });
}

for (const [endpoint, direct] of [['/api/chat', false], ['/v1/messages', false], ['/v1/messages', true]] as const) {
  test(`Memory shares native and generic operations on ${direct ? 'Direct ' : ''}${endpoint} and lists saved files`, async ({ page }) => {
    const api = endpoint === '/api/chat';
    const model = 'anthropic/claude-memory-test', title = 'Anthropic Memory Fixture';
    const path = '/memories/project/preference.txt', preference = 'Prefers short replies.';
    await page.addInitScript(() => {
      const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
      const key = `streaik-chat-preferences:${scope}`;
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ plugins: ['local-memory'], providerSettings: {
        anthropic: { tools: [{ type: 'memory_20250818', name: 'memory' }, { type: 'text_editor_20250728', name: 'str_replace_based_edit_tool' }] },
      } }));
    });
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, name: title, type: 'language' }] } }));
    if (direct) await page.route('https://api.anthropic.com/v1/models**', route => route.fulfill({
      json: { data: [{ id: 'claude-memory-test', type: 'model', display_name: title, created_at: '2026-01-01T00:00:00Z' }], has_more: false },
      headers: { 'access-control-allow-origin': '*' },
    }));
    const requests: { tools?: { type?: string; name: string; input_schema?: unknown }[]; providerMetadata?: Record<string, { tools: unknown[] }>;
      messages: { parts?: unknown[]; content?: unknown[] }[] }[] = [];
    await page.route(direct ? `https://api.anthropic.com${endpoint}**` : `**/gateway${endpoint}`, route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*',
        'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*' } });
      const round = requests.push(route.request().postDataJSON());
      const send = round % 2 !== 0, writing = round <= 2;
      const done = writing ? 'Memory write done' : 'Memory read done';
      const name = writing ? 'memory' : 'local_memory_view';
      const id = writing ? 'memory_create' : 'memory_view';
      const input = writing ? { command: 'create', path, file_text: preference } : { path, view_range: [1, -1] };
      if (api && !send) return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
        body: sse(done, round, model).replace(/^data: [^\n]+\n\n/, '') });
      const frames = api ? [{ type: 'start' }, { type: 'start-step' },
        { type: 'tool-input-available', toolCallId: id, toolName: name, input, dynamic: true, providerExecuted: false },
        { type: 'tool-approval-request', toolCallId: id, approvalId: `review-${id}`, signature: 'fixture-signature' },
        { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' }]
        : [{ type: 'message_start', message: { type: 'message', id: `m${round}`, role: 'assistant', model, content: [], usage: { input_tokens: 3, output_tokens: 0 } } },
          { type: 'content_block_start', index: 0, content_block: send ? { type: 'tool_use', id, name, input: {} } : { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: send ? { type: 'input_json_delta', partial_json: JSON.stringify(input) } : { type: 'text_delta', text: done } },
          { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: send ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 3 } }, { type: 'message_stop' }];
      return route.fulfill({ headers: { 'content-type': 'text/event-stream', ...(direct && { 'access-control-allow-origin': '*' }), ...(api && { 'x-vercel-ai-ui-message-stream': 'v1' }) },
        body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
    });
    await page.goto('/');
    await showSettings(page); await addKey(page, 'Anthropic', 'fixture-anthropic'); await closeSettings(page);
    await chooseModel(page, title);
    if (!api) { await openRoute(page, direct ? 'Direct' : 'Gateway'); await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click(); }
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    const approve = page.getByRole('dialog', { name: 'Tool', exact: true }).getByRole('button', { name: 'Approve', exact: true });
    for (const [prompt, done] of [['Save this preference.', 'Memory write done'], ['Read that preference.', 'Memory read done']]) {
      await composer.fill(prompt); await composer.press('Enter');
      if (api) await approve.click();
      await expect(page.getByText(done, { exact: true })).toBeVisible();
    }
    expect(requests).toHaveLength(4);
    const declaration = api ? requests[0].providerMetadata?.anthropic.tools : requests[0].tools;
    expect(declaration).toContainEqual({ type: 'memory_20250818', name: 'memory' });
    expect(declaration).toContainEqual({ type: 'text_editor_20250728', name: 'str_replace_based_edit_tool' });
    expect(requests[0].tools?.filter(tool => tool.name.startsWith('local_memory_'))).toHaveLength(6);
    const results = requests[3].messages.flatMap(message => api ? message.parts ?? [] : message.content ?? []);
    expect(results).toContainEqual(expect.objectContaining(api ? { toolCallId: 'memory_view', output: expect.stringContaining(preference) }
      : { type: 'tool_result', tool_use_id: 'memory_view', content: expect.stringContaining(preference) }));
    expect(JSON.stringify(requests[2].messages)).not.toContain('memory_create');
    await page.getByRole('button', { name: 'More pages', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Files', exact: true }).click();
    await page.getByRole('tab', { name: 'Memory', exact: true }).click();
    await expect(page.getByRole('heading', { name: path, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add files', exact: true })).toHaveCount(0);
    await page.reload();
    await page.getByRole('tab', { name: 'Memory', exact: true }).click();
    await expect(page.getByRole('heading', { name: path, exact: true })).toBeVisible();
  });
}

test('a custom form replaces the generic editor and saves native values', { tag: '@provider-forms' }, async ({ page }) => {
  const model = 'openai/native-form-fixture';
  const requests: Record<string, unknown>[] = [];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, name: 'Native Options Fixture', type: 'language' }] } }));
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Native options saved', 1, model) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'OpenAI', 'fixture-key'); await closeSettings(page);
  await chooseModel(page, 'Native Options Fixture');
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  await expect(settings.getByText('Native options', { exact: true })).toHaveCount(0);
  await expect(settings.locator('.chat-provider-schema')).toHaveCount(0);
  await settings.getByRole('combobox', { name: 'Text verbosity', exact: true }).selectOption({ label: 'high' });
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Test the native option'); await message.press('Enter');
  await expect(page.getByText('Native options saved', { exact: true })).toBeVisible();
  expect(requests[0].providerMetadata).toMatchObject({ openai: { text: { verbosity: 'high' } } });
});

test('Abliteration custom settings send native search on API Chat and offer fetch only on Messages', { tag: '@provider-forms' }, async ({ page }) => {
  const model = 'abliteration/arlen-1';
  const requests: Record<string, unknown>[] = [];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, name: 'Arlen 1', type: 'language' }] } }));
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Native search saved', 1, model) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'Abliteration', 'fixture-key'); await closeSettings(page);
  await chooseModel(page, 'Arlen 1');
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const open = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: 'Abliteration', exact: true }).click();
  };
  await open();
  await expect(settings.getByRole('switch', { name: 'Web fetch' })).toHaveCount(0);
  await settings.getByRole('switch', { name: 'Web search', exact: true }).click();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Test search'); await message.press('Enter');
  await expect(page.getByText('Native search saved', { exact: true })).toBeVisible();
  expect(requests[0].providerMetadata).toEqual({ abliteration: { tools: [{ type: 'web_search' }] } });

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/messages', exact: true }).click();
  await open();
  await expect(settings.getByRole('switch', { name: 'Web fetch', exact: true })).toBeVisible();
  await expect(settings.getByRole('switch', { name: 'Web search', exact: true })).not.toBeChecked();
});

test('Jassie Beat saves and sends native tags and duration from its custom speech form', { tag: '@provider-forms' }, async ({ page }) => {
  const model = 'jassieai/jassie-beat';
  const requests: Record<string, unknown>[] = [];
  await page.route('**/gateway/api/speech', route => {
    const body = route.request().postDataJSON();
    if (body.model === model) requests.push(body);
    return route.fulfill({ contentType: 'application/json', json: {
      audio: { base64: speechWav().toString('base64'), format: 'wav', mimeType: 'audio/wav' },
    } });
  });
  await prepareSpeech(page, [{ id: model, type: 'speech', name: 'Jassie Beat', tags: [] }]);
  await showSettings(page, 'Speech'); await addKey(page, 'JassieAI', 'fixture-key'); await closeSettings(page);
  await modelPicker(page).click();
  await page.getByRole('option', { name: 'Jassie Beat', exact: true }).click();
  await page.getByRole('option', { name: 'gemini-3.8-flash-tts', exact: true }).click();
  await page.keyboard.press('Escape');
  const composer = page.getByRole('form', { name: 'Speech composer' });
  const settings = page.getByRole('dialog', { name: 'Speech settings', exact: true });
  const open = async () => {
    await composer.getByRole('button', { name: 'Speech settings', exact: true }).click();
    await settings.getByRole('tab', { name: 'JassieAI', exact: true }).click();
  };
  await open();
  const tags = settings.getByRole('textbox', { name: 'Tags', exact: true });
  const duration = settings.getByRole('spinbutton', { name: 'Duration (s)', exact: true });
  await expect(tags).toHaveJSProperty('tagName', 'INPUT');
  await expect(duration).toHaveValue('60');
  await tags.fill('lo-fi'); await tags.press('Enter');
  await tags.fill('piano, remove-me');
  await settings.getByRole('button', { name: 'Add', exact: true }).click();
  await settings.getByRole('button', { name: 'Remove: remove-me', exact: true }).click();
  await duration.fill('75');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await open();
  await expect(settings.getByRole('button', { name: 'Remove: piano', exact: true })).toBeVisible();
  await expect(duration).toHaveValue('75');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await composer.getByRole('textbox', { name: 'Speech text' }).fill('Original lyric');
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => requests[0]?.providerOptions).toEqual({ jassieai: { tags: 'lo-fi, piano', duration: 75 } });
  await expect(page.getByRole('link', { name: 'Download', exact: true })).toBeVisible();
});

test('a catalog-only form edits a native value and sends it without a provider override', { tag: '@provider-forms' }, async ({ page }) => {
  const model = 'zerog/form-fixture';
  const requests: Record<string, unknown>[] = [];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, name: 'ZeroG Form Fixture', type: 'language' }] } }));
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse('Native options saved', 1, model) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'ZeroG', 'fixture-key'); await closeSettings(page);
  await chooseModel(page, 'ZeroG Form Fixture');
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'ZeroG', exact: true }).click();
  await expect(settings.getByText('Native options', { exact: true })).toHaveCount(0);
  const verify = settings.getByRole('combobox', { name: 'Verify TEE', exact: true });
  await expect(verify).toHaveClass(/\bui-select\b/);
  await verify.click();
  await settings.getByRole('option', { name: 'false', exact: true }).click();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Test the catalog form'); await message.press('Enter');
  await expect(page.getByText('Native options saved', { exact: true })).toBeVisible();
  expect(requests[0].providerMetadata).toEqual({ zerog: { verify_tee: false } });
});

test('Speko chat settings do not infer a language and reach the selected native route', { tag: '@provider-forms' }, async ({ page }) => {
  const speko = 'speko/complete';
  const route = '/v1/chat/completions';
  await page.route('**/gateway/v1/models', request => request.fulfill({ json: { data: [{ id: speko, name: 'Speko Complete', type: 'language' }] } }));
  const requests: Record<string, unknown>[] = [];
  await page.route(`**/gateway${route}`, request => {
    requests.push(request.request().postDataJSON());
    return request.fulfill({ contentType: 'text/event-stream', body: nativeChatSse('Speko reply') });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'Speko', 'test-speko-key'); await closeSettings(page);
  await modelPicker(page).click();
  const option = page.getByRole('option', { name: 'Speko Complete', exact: true });
  if (await option.getAttribute('aria-selected') !== 'true') await option.click();
  await page.keyboard.press('Escape');
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: route, exact: true }).click();

  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await settings.getByRole('tab', { name: 'Speko', exact: true }).click();
  const language = settings.getByRole('textbox', { name: 'Language', exact: true });
  await settings.getByRole('combobox', { name: 'Region', exact: true }).selectOption('europe-west3');
  await expect(language).toHaveValue('');
  await language.fill('nl-NL');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Hallo'); await composer.press('Enter');
  await expect(page.getByText('Speko reply', { exact: true })).toBeVisible();
  expect(requests).toEqual([expect.objectContaining({ model: speko, speko: { intent: { region: 'europe-west3', language: 'nl-NL' } } })]);
});

test('OpenRouter settings preserve provider priority and native hosted tool parameters', { tag: '@provider-forms' }, async ({ page }) => {
  const model = 'openrouter/vendor/model';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model, name: 'Router Chat', type: 'language' },
    { id: 'openrouter/vendor/image', name: 'Router Image', type: 'image' },
    { id: 'openrouter/openrouter/auto', name: 'Router Auto', type: 'language' },
    { id: 'openai/other', name: 'Other Chat', type: 'language' },
    { id: 'openai/other-image', name: 'Other Image', type: 'image' },
  ] } }));
  const requests: unknown[] = [];
  await page.route('**/gateway/api/chat', async route => {
    requests.push(route.request().postDataJSON().providerMetadata?.openrouter);
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Router reply ${requests.length}`, requests.length, model) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'OpenRouter', 'test-open-router-key'); await closeSettings(page);
  await modelPicker(page).click();
  const option = page.getByRole('option', { name: 'Router Chat', exact: true });
  if (await option.getAttribute('aria-selected') !== 'true') await option.click();
  await page.keyboard.press('Escape');
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const tab = settings.getByRole('tabpanel', { name: 'OpenRouter', exact: true });
  const open = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: 'OpenRouter', exact: true }).click();
  };
  const send = async (n: number) => {
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(`Message ${n}`); await composer.press('Enter');
    await expect(page.getByText(`Router reply ${n}`, { exact: true })).toBeVisible();
  };
  await send(1);
  expect(requests[0]).toBeUndefined();
  await open();
  const tools = ['Web search', 'Web fetch', 'Image generation', 'Date & Time', 'Advisor'];
  const toggle = (name: string) => tab.getByRole('switch', { name, exact: true });
  const card = (name: string) => tab.getByRole('region', { name, exact: true });
  const save = settings.getByRole('button', { name: 'Save', exact: true });
  for (const name of tools) await expect(toggle(name)).not.toBeChecked();
  await expect(tab.getByRole('button', { name: 'Model', exact: true })).toHaveCount(0);
  for (const [label, names] of Object.entries({ Order: ['OpenAI', 'Azure'], Only: ['Google', 'Google AI Studio'], Ignore: ['Moonshot AI'] })) {
    await tab.getByRole('button', { name: label, exact: true }).click();
    const list = page.getByRole('listbox', { name: label, exact: true });
    for (const name of names) await list.getByRole('option', { name, exact: true }).click();
    await page.keyboard.press('Escape');
  }
  await tab.getByLabel('Allow fallbacks', { exact: true }).selectOption('false');
  await tab.getByLabel('Service tier', { exact: true }).selectOption('ultrafast');
  await tab.getByLabel('Data collection', { exact: true }).selectOption('deny');
  for (const name of tools) await toggle(name).check();
  await card('Web search').getByLabel('Engine').selectOption('perplexity');
  await card('Web search').getByLabel('Max results').fill('5');
  await card('Web fetch').getByLabel('Max uses').fill('2');
  for (const [title, name, excluded] of [['Image generation', 'Router Image', 'Router Chat'], ['Advisor', 'Router Auto', 'Router Image']]) {
    await card(title).getByRole('button', { name: 'Model', exact: true }).click();
    const list = page.getByRole('listbox', { name: 'Model', exact: true });
    await expect(list.getByRole('option', { name: excluded })).toHaveCount(0);
    await expect(list.getByRole('option', { name: /Other/ })).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Search models', exact: true }).fill(name);
    await list.getByRole('option', { name, exact: true }).click();
  }
  await card('Date & Time').getByLabel('Time zone').fill('Europe/Amsterdam');
  await card('Advisor').getByLabel('Instructions').fill('Review');
  await save.click(); await send(2);
  expect(requests[1]).toEqual({ provider: { order: ['openai', 'azure'], only: ['google-vertex', 'google-ai-studio'], ignore: ['moonshotai'],
    allow_fallbacks: false, data_collection: 'deny' }, service_tier: 'ultrafast', tools: [
    { type: 'openrouter:web_search', parameters: { engine: 'perplexity', max_results: 5 } },
    { type: 'openrouter:web_fetch', parameters: { max_uses: 2 } },
    { type: 'openrouter:image_generation', parameters: { model: 'vendor/image' } },
    { type: 'openrouter:datetime', parameters: { timezone: 'Europe/Amsterdam' } },
    { type: 'openrouter:advisor', parameters: { model: 'openrouter/auto', instructions: 'Review' } },
  ] });
  assertFormOutput({ provider: 'openrouter', type: 'language', route: '/api/chat', model }, requests[1]);
  await open();
  await expect(tab.getByRole('button', { name: 'Order', exact: true })).toContainText('OpenAI, Azure');
  for (const name of ['Order', 'Only', 'Ignore']) await tab.getByRole('button', { name: `Clear ${name}`, exact: true }).click();
  for (const name of ['Allow fallbacks', 'Data collection', 'Service tier']) await tab.getByLabel(name, { exact: true }).selectOption('');
  for (const name of tools.filter(name => name !== 'Image generation')) await toggle(name).uncheck();
  await card('Image generation').getByRole('button', { name: 'Clear model selection' }).click();
  await save.click(); await send(3);
  expect(requests[2]).toEqual({ tools: [{ type: 'openrouter:image_generation' }] });
});

test('Anthropic chat settings send native fields and headers, persist edits, and restore explicit defaults', { tag: '@provider-forms' }, async ({ page }) => {
  const claude = 'anthropic/claude-example';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: claude, name: 'Claude Example', type: 'language' }] } }));
  const requests: { headers: Record<string, string>; metadata: { anthropic: Record<string, unknown> } }[] = [];
  await page.route('**/gateway/api/chat', async route => {
    const request = route.request();
    const payload = request.postDataJSON();
    expect(payload.model).toBe(claude);
    requests.push({ headers: request.headers(), metadata: payload.providerMetadata });
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Anthropic reply ${requests.length}`, requests.length, claude) });
  });
  await page.goto('/');
  const connect = async () => { await showSettings(page); await addKey(page, 'Anthropic', 'test-anthropic-key'); await closeSettings(page); };
  await connect();
  await modelPicker(page).click();
  const option = page.getByRole('option', { name: 'Claude Example', exact: true });
  if (await option.getAttribute('aria-selected') !== 'true') await option.click();
  await page.keyboard.press('Escape');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (next: number) => {
    await composer.fill(`Message ${next}`); await composer.press('Enter');
    await expect(page.getByText(`Anthropic reply ${next}`, { exact: true })).toBeVisible();
  };
  await send(1);
  expect(requests[0].headers['anthropic-version']).toBe('2026-10-21');
  expect(requests[0].metadata).toEqual({ anthropic: { max_tokens: 128000 } });

  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const open = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: 'Anthropic', exact: true }).click();
  };
  const limit = settings.getByRole('spinbutton', { name: 'Maximum output tokens', exact: true });
  const version = settings.getByLabel('API version', { exact: true });
  const beta = 'cache-diagnosis-2026-04-07';
  const betaSwitch = settings.getByRole('switch', { name: beta, exact: true });
  const save = settings.getByRole('button', { name: 'Save', exact: true });
  const anthropic = settings.getByRole('tabpanel', { name: 'Anthropic', exact: true });
  const fetch = anthropic.getByRole('region', { name: 'Web fetch', exact: true });
  const search = fetch.getByRole('switch', { name: 'Search', exact: true });
  const strict = fetch.getByRole('switch', { name: 'Strict', exact: true });
  await open();
  await expect(anthropic.getByRole('heading')).toHaveText([
    'Cache', 'Context compaction', 'Thinking', 'Output', 'Container', 'Web search', 'Web fetch', 'Code execution', 'Text editor',
    'Memory', 'Advisor', 'Tool search (BM25)', 'Tool search (regex)', 'Context management', 'Session budget', 'Resumption', 'Other', 'Headers',
  ]);
  await expect(settings.getByRole('heading', { name: 'Headers', exact: true })).toHaveCount(1);
  await expect(settings.getByRole('heading', { name: 'Anthropic beta headers', exact: true })).toHaveCount(0);
  await expect(settings.getByRole('heading', { name: 'Other', exact: true })).toBeVisible();
  for (const name of ['Speed', 'Service tier', 'Inference geography']) {
    await expect(settings.getByRole('combobox', { name, exact: true })).toBeVisible();
  }
  await expect(settings.getByLabel('Custom Anthropic API version', { exact: true })).toHaveCount(0);
  await expect(settings.getByLabel('Additional beta headers', { exact: true })).toHaveCount(0);
  await expect(settings.getByRole('heading', { name: 'Advanced Anthropic options', exact: true })).toHaveCount(0);
  await expect(settings.getByRole('heading', { name: 'Bash', exact: true })).toHaveCount(0);
  await expect(limit).toHaveValue('128000');
  await limit.fill('2048');
  await version.selectOption('2023-06-01');
  await settings.getByRole('switch', { name: 'Cache', exact: true }).check();
  await anthropic.getByRole('region', { name: 'Cache', exact: true }).getByLabel('Duration', { exact: true }).selectOption('1h');
  await settings.getByRole('switch', { name: 'Web fetch', exact: true }).check();
  await expect(fetch.getByLabel('Version', { exact: true })).toHaveValue('web_fetch_20260318');
  const method = fetch.getByRole('button', { name: 'Method', exact: true });
  await method.click();
  await expect(page.getByRole('option', { name: 'Direct', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('option', { name: 'Code (20260521)', exact: true }).click();
  await page.keyboard.press('Escape');
  await search.check();
  await strict.check();
  await betaSwitch.check();
  await save.click();
  await send(2);
  expect(requests[1].headers['anthropic-version']).toBe('2023-06-01');
  expect(requests[1].headers['anthropic-beta']).toBe(beta);
  expect(requests[1].metadata).toEqual({ anthropic: { max_tokens: 2048, cache_control: { type: 'ephemeral', ttl: '1h' },
    tools: [{ type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 5, allowed_callers: ['direct', 'code_execution_20260521'],
      citations: { enabled: true }, defer_loading: true, strict: true }] } });
  assertFormOutput({ provider: 'anthropic', type: 'language', model: claude, route: '/api/chat' }, {
    ...requests[1].metadata.anthropic,
    'anthropic-version': requests[1].headers['anthropic-version'],
    'anthropic-beta': requests[1].headers['anthropic-beta'],
  });

  await expect.poll(() => page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith('streaik-chat-preferences:'))
    .some(key => JSON.parse(localStorage.getItem(key)!).providerSettings?.anthropic?.max_tokens === 2048))).toBe(true);
  await open();
  await expect(limit).toHaveValue('2048');
  await expect(version).toHaveValue('2023-06-01');
  await expect(betaSwitch).toBeChecked();
  await expect(search).toBeChecked();
  await expect(strict).toBeChecked();
  await search.uncheck();
  await strict.uncheck();
  await save.click();
  await send(3);
  const [tool] = requests[2].metadata.anthropic.tools as Record<string, unknown>[];
  expect(tool.allowed_callers).toEqual(['direct', 'code_execution_20260521']);
  expect(tool).not.toHaveProperty('defer_loading');
  expect(tool).not.toHaveProperty('strict');

  await open();
  await settings.getByRole('button', { name: 'Reset provider settings', exact: true }).click();
  await expect(limit).toHaveValue('128000');
  await expect(version).toHaveValue('2026-10-21');
  await expect(betaSwitch).not.toBeChecked();
  await save.click();
  await send(4);
  expect(requests[3].headers['anthropic-version']).toBe('2026-10-21');
  expect(requests[3].headers['anthropic-beta']).toBeUndefined();
  expect(requests[3].metadata).toEqual({ anthropic: { max_tokens: 128000 } });
});

test('mixed Anthropic programmatic tools use API Chat and replay hosted history from the UI', async ({ page }) => {
  const claude = 'anthropic/claude-example';
  const local = 'local_ai_providers_list';
  const snapshot = { model: claude, id: 'msg_mixed', stopReason: 'tool_use',
    hosted: { prefix: [], results: [{ type: 'tool_result', tool_use_id: 'hosted', content: 'UTC' }] }, hostedProof: 'fixture-proof' };
  await page.addInitScript(({ local }) => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik-chat-preferences:${scope}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      dateTime: { enabled: true, execution: 'hosted' }, toolRequestConfig: { [local]: { allowed_callers: ['programmatic'] } },
      providerSettings: { anthropic: { tools: [{ type: 'code_execution_20260521', name: 'code_execution' }] } },
    }));
  }, { local });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: claude, name: 'Claude Example', type: 'language' }] } }));
  let native = 0;
  await page.route('**/gateway/v1/messages', route => { native++; return route.abort(); });
  const requests: { tools: unknown[]; messages: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
  const headers = { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' };
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    if (requests.length > 1) return route.fulfill({ headers, body: sse('Mixed Anthropic completed', 2, claude) });
    const frames = [
      { type: 'start' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId: 'hosted', toolName: 'get_current_date_time', input: {}, dynamic: true, providerExecuted: true,
        toolMetadata: { streaikHosted: true } },
      { type: 'tool-output-available', toolCallId: 'hosted', output: 'UTC', dynamic: true, providerExecuted: true },
      { type: 'tool-input-available', toolCallId: 'browser', toolName: local, input: {}, dynamic: true },
      { type: 'tool-approval-request', toolCallId: 'browser', approvalId: 'browser-review', signature: 'fixture-signature' },
      { type: 'reasoning-start', id: 'messages-step' },
      { type: 'reasoning-end', id: 'messages-step', providerMetadata: { anthropic: { nativeMessagesStep: snapshot } } },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' },
    ];
    return route.fulfill({ headers, body: frames.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'Anthropic', 'test-anthropic-key'); await closeSettings(page);
  await chooseModel(page, 'Claude Example');
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/messages', exact: true }).click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Artificial Intelligence', exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Run a hosted and a browser tool.'); await composer.press('Enter');
  const approve = page.getByRole('dialog', { name: 'Tool', exact: true }).getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].tools).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: local, allowed_callers: ['programmatic'] }),
    expect.objectContaining({ name: 'date_time', inputSchema: expect.objectContaining({ date_time: {} }) }),
  ]));
  await approve.click();
  await expect(page.getByText('Mixed Anthropic completed', { exact: true })).toBeVisible();
  expect(native).toBe(0);
  expect(requests).toHaveLength(2);
  const parts = requests[1].messages.filter(message => message.role === 'assistant').flatMap(message => message.parts);
  expect(parts).toEqual(expect.arrayContaining([
    expect.objectContaining({ toolCallId: 'browser', state: 'output-available' }),
    expect.objectContaining({ type: 'reasoning', providerMetadata: { anthropic: { nativeMessagesStep: snapshot } } }),
  ]));
  expect(parts.some(part => part.toolCallId === 'hosted')).toBe(false);
});

test('native provider settings match active chat models and send only the Decisions winner’s options', async ({ page }) => {
  const cerebras = 'cerebras/gpt-oss-120b';
  const together = 'together/openai/gpt-oss-120b';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model, name: 'GPT Mini' }, { id: cerebras, name: 'Cerebras OSS', type: 'language' },
    { id: together, name: 'Together OSS', type: 'language' }, { id: 'openai/gpt-6-luna', type: 'decision' },
  ] } }));
  let choices = 0;
  await page.route('**/gateway/v1/decisions', route => {
    const body = route.request().postDataJSON();
    expect(body.providerMetadata).toBeUndefined();
    expect(body.questions[0].choices.map(({ value }: { value: string }) => value)).toEqual(expect.arrayContaining([model, cerebras, together]));
    choices++;
    return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: together }] } });
  });
  const requests: { model: string; providerMetadata?: unknown }[] = [];
  await page.route('**/gateway/api/chat', async route => {
    const request = route.request().postDataJSON();
    requests.push(request);
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Native settings reply ${requests.length}`, requests.length, request.model) });
  });
  await page.goto('/');
  await showSettings(page);
  await addKey(page);
  await addKey(page, 'Cerebras', 'test-cerebras-key');
  await addKey(page, 'Together', 'test-together-key');
  await closeSettings(page);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openProvider = async (provider: string) => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await settings.getByRole('tab', { name: provider, exact: true }).click();
  };
  const save = settings.getByRole('button', { name: 'Save', exact: true });
  const effort = settings.getByLabel('Reasoning effort', { exact: true });
  await modelPicker(page).click();
  for (const name of ['GPT Mini', 'Cerebras OSS', 'Together OSS']) {
    const option = page.getByRole('option', { name, exact: true });
    if (await option.getAttribute('aria-selected') !== 'true') await option.click();
  }
  await page.keyboard.press('Escape');
  await openProvider('OpenAI');
  await settings.getByLabel('Service tier', { exact: true }).selectOption('flex');
  await settings.getByRole('tab', { name: 'Cerebras', exact: true }).click();
  await settings.getByRole('spinbutton', { name: 'Seed', exact: true }).fill('0');
  await settings.getByLabel('Parallel tool calls', { exact: true }).selectOption('false');
  await settings.getByRole('tab', { name: 'Together AI', exact: true }).click();
  await effort.selectOption('high');
  await save.click();
  await openProvider('Together AI');
  await effort.selectOption('low');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();

  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (text: string, next: number) => {
    await composer.fill(text); await composer.press('Enter');
    await expect(page.getByText(`Native settings reply ${next}`, { exact: true })).toBeVisible();
  };
  await send('Choose among the active providers', 1);
  expect(choices).toBe(1);
  expect(requests[0]).toMatchObject({ model: together, providerMetadata: { together: { reasoning_effort: 'high' } } });
  expect(Object.keys(requests[0].providerMetadata as object)).toEqual(['together']);
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
  await page.reload();
  // The BYOK sample drops session-only credentials on reload, not saved chat preferences.
  await showSettings(page); await addKey(page, 'Together', 'test-together-key'); await closeSettings(page);
  await expect(modelPicker(page)).toBeEnabled();
  await openProvider('Together AI');
  await expect(effort).toHaveValue('high');
  await expect(settings.getByRole('tab', { name: 'Cerebras', exact: true })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Reset provider settings', exact: true }).click();
  await expect(effort).toHaveValue('');
  await save.click();
  await send('Use provider defaults again', 2);
  expect(requests[1].model).toBe(together);
  expect(requests[1].providerMetadata).toBeUndefined();

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await expect(settings.getByRole('tab', { name: 'Together AI', exact: true })).toHaveCount(0);
});

test('Perplexity Agent sends optional native hosted tools only for tagged models', { tag: '@provider-forms' }, async ({ page }) => {
  const model = 'perplexity/agent/openai/research-fixture';
  const requests: { model: string; providerMetadata?: unknown }[] = [];
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model, type: 'language', tags: ['agent'] }, { id: 'perplexity/orchestrator/chat-fixture', type: 'language' },
  ] } }));
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Reply ${requests.length}`, requests.length, requests.at(-1)!.model) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page, 'Perplexity', 'fixture-key'); await closeSettings(page);
  await chooseModel(page, 'agent/openai/research-fixture');
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const tab = dialog.getByRole('tab', { name: 'Perplexity', exact: true });
  const settings = page.getByRole('button', { name: 'Chat settings', exact: true });
  const toggle = (name: string) => dialog.getByRole('switch', { name, exact: true });
  const send = async (count: number) => {
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(`Request ${count}`); await composer.press('Enter');
    await expect(page.getByText(`Reply ${count}`, { exact: true })).toBeVisible();
    return requests[count - 1].providerMetadata;
  };
  await settings.click(); await tab.click();
  await expect(dialog.getByLabel('Search type')).toHaveCount(0);
  await dialog.getByLabel('Max research steps').fill('500');
  await dialog.getByLabel('Response language').fill('nl');
  for (const title of ['Web search', 'Fetch URL', 'Image search', 'Finance search', 'People search', 'Sandbox', 'Browser']) {
    await expect(toggle(title)).not.toBeChecked(); await toggle(title).check();
  }
  await dialog.getByLabel('Search type').selectOption('fast');
  await dialog.getByLabel('Recency').selectOption('week');
  await dialog.getByLabel('Domains').fill('-example.org');
  await dialog.getByLabel('Max results').first().fill('50');
  await dialog.getByLabel('Max URLs').fill('10');
  await dialog.getByLabel('Max results').last().fill('30');
  await dialog.getByLabel('Safe search').selectOption('false');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await send(1)).toEqual({ perplexity: { max_steps: 500, language_preference: 'nl', tools: [
    { type: 'web_search', search_type: 'fast', max_results: 50, filters: { search_recency_filter: 'week', search_domain_filter: ['-example.org'] } },
    { type: 'fetch_url', max_urls: 10 }, { type: 'image_search', max_results: 30, filters: { safe_search: false } },
    { type: 'finance_search' }, { type: 'people_search' }, { type: 'sandbox' }, { type: 'browser' },
  ] } });
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('option', { name: 'agent/openai/research-fixture', exact: true }).click();
  await page.getByRole('option', { name: 'orchestrator/chat-fixture', exact: true }).click();
  await page.keyboard.press('Escape');
  await settings.click(); await expect(tab).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  expect(await send(2)).toBeUndefined();
});

test('Google settings and composer tool badges persist native values and clear independently', { tag: '@provider-forms' }, async ({ page }) => {
  const gemini = 'google/gemini-3.8-flash';
  const requests: { model: string; providerMetadata?: unknown }[] = [];
  let clip: string;
  const wav = Buffer.alloc(44 + 16000);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: gemini, type: 'language' }] } }));
  await page.route('**/gateway/api/chat', route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 2) return route.fulfill(attachmentStream([
      { type: 'text-start', id: 'mixed' }, { type: 'text-delta', id: 'mixed', delta: 'Gemini reply 2' }, { type: 'text-end', id: 'mixed' },
      imageFile, { type: 'file', mediaType: 'audio/wav', url: `data:audio/wav;base64,${wav.toString('base64')}` },
      { type: 'file', mediaType: 'video/webm', url: `data:video/webm;base64,${clip}` },
    ]));
    return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(`Gemini reply ${requests.length}`, requests.length, gemini) });
  });
  const addGoogleKey = async () => {
    await showSettings(page); await addKey(page, 'Google', 'google-fixture-key'); await closeSettings(page);
  };
  await page.goto('/');
  await addGoogleKey();
  await chooseModel(page, 'gemini-3.8-flash');
  clip = await recordVideoFixture(page);
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openGoogle = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await dialog.getByRole('tab', { name: 'Google', exact: true }).click();
  };
  const toggle = (name: string) => dialog.getByRole('switch', { name, exact: true });
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  const send = async (count: number) => {
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill(`Request ${count}`); await composer.press('Enter');
    await expect(page.getByText(`Gemini reply ${count}`, { exact: true })).toBeVisible();
    expect(requests[count - 1].model).toBe(gemini);
    return requests[count - 1].providerMetadata;
  };

  await openGoogle();
  await expect(toggle('Thinking')).not.toBeChecked();
  await expect(dialog.getByLabel('Service tier', { exact: true })).toHaveValue('');
  for (const title of ['Safety settings', 'Labels', 'Generation settings'])
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
  await expect(toggle('Enable Service tier')).toHaveCount(0);
  await expect(toggle('Google Search')).not.toBeChecked();
  await toggle('Thinking').check();
  await expect(dialog.getByLabel('Level', { exact: true })).toHaveValue('');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  expect(await send(1)).toBeUndefined();

  await openGoogle();
  await toggle('Thinking').check();
  await dialog.getByLabel('Level', { exact: true }).selectOption('low');
  await dialog.getByLabel('Service tier', { exact: true }).selectOption('priority');
  for (const type of ['Text', 'Image', 'Video', 'Audio']) await toggle(type).check();
  await expect(dialog.getByLabel(/delivery/i)).toHaveCount(0);
  await expect(dialog.getByText('Supported formats and combinations depend on the model.', { exact: false })).toHaveCount(0);
  await dialog.getByLabel('Text format', { exact: true }).selectOption('application/json');
  await dialog.getByLabel('JSON schema', { exact: true }).fill('{"type":"object"}');
  await dialog.getByLabel('Image size', { exact: true }).selectOption('2K');
  await dialog.getByLabel('Resolution', { exact: true }).selectOption('1080p');
  await dialog.getByLabel('Audio MIME type', { exact: true }).selectOption('audio/mp3');
  await dialog.getByLabel('Bitrate (bps)', { exact: true }).fill('64000');
  await toggle('Google Search').check();
  await toggle('Image search').check();
  await toggle('Google Maps').check();
  await toggle('Widget').check();
  await toggle('Widget').uncheck();
  await dialog.getByRole('spinbutton', { name: 'Latitude', exact: true }).fill('0');
  await dialog.getByRole('spinbutton', { name: 'Longitude', exact: true }).fill('4.8');
  await toggle('Web fetch').check();
  await toggle('Tool search').check();
  const searchExecution = dialog.getByRole('region', { name: 'Tool search', exact: true }).getByLabel('Execution', { exact: true });
  await expect(searchExecution).toHaveValue('hosted');
  await save.click();
  const search = { type: 'google_search', search_types: ['web_search', 'image_search'] };
  const url = { type: 'url_context' };
  const badges = page.getByRole('list', { name: 'Active chat context' });
  const urlBadge = badges.getByRole('button', { name: 'Remove Google Url context', exact: true });
  const searchBadge = badges.getByRole('button', { name: 'Remove Google search', exact: true });
  const googleFavicon = /^https:\/\/t0\.gstatic\.com\/faviconV2\?.*&url=https%3A%2F%2Fai\.google\.dev%2F&size=128$/;
  const toolItem = (name: string) => badges.getByRole('listitem').filter({ has: page.getByRole('button', { name, exact: true }) });
  const searchItem = toolItem('Remove Google search');
  const searchMark = searchItem.locator('.catalog-mark');
  await expect(searchBadge).toBeVisible();
  await expect(searchItem.locator('.chat-attachment-name')).toHaveText('Search');
  await expect(searchMark.locator('img')).toHaveAttribute('src', googleFavicon);
  await expect.poll(() => searchMark.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(urlBadge).toBeVisible();
  await expect(toolItem('Remove Google Url context').locator('.chat-attachment-name')).toHaveText('Url context');
  expect(await send(2)).toEqual({ google: { generation_config: { thinking_level: 'low' }, service_tier: 'priority', response_format: [
    { type: 'text', mime_type: 'application/json', schema: { type: 'object' } }, { type: 'image', delivery: 'inline', image_size: '2K' },
    { type: 'video', delivery: 'inline', resolution: '1080p' }, { type: 'audio', delivery: 'inline', mime_type: 'audio/mp3', bit_rate: 64000 },
  ],
    tools: [search, { type: 'google_maps', enable_widget: false, latitude: 0, longitude: 4.8 }, url, { type: 'tool_search' }] } });
  const audio = page.locator('article[data-role="assistant"] audio');
  await expect.poll(() => audio.evaluate((element: HTMLAudioElement) => element.duration)).toBe(1);
  const audioLabel = await audio.getAttribute('aria-label');
  expect(audioLabel).toBeTruthy();
  await expect(page.getByRole('group', { name: audioLabel!, exact: true }).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  const video = page.getByRole('article', { name: 'Generated video', exact: true }).locator('video[controls]');
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth)).toBe(32);

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();
  await expect(urlBadge).toHaveCount(0);
  await page.route(googleFavicon, route => route.abort());
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await expect(urlBadge).toBeVisible();
  await expect(searchMark.locator('svg')).toBeVisible();
  await expect(searchItem.locator('.chat-attachment-name')).toHaveText('Search');
  await urlBadge.click();
  await expect(urlBadge).toHaveCount(0);
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
  await page.reload();
  await addGoogleKey();
  await openGoogle();
  await expect(dialog.getByLabel('Level', { exact: true })).toHaveValue('low');
  await expect(dialog.getByRole('spinbutton', { name: 'Longitude', exact: true })).toHaveValue('4.8');
  await expect(dialog.getByLabel('Audio MIME type', { exact: true })).toHaveValue('audio/mp3');
  await expect(dialog.getByLabel('Service tier', { exact: true })).toHaveValue('priority');
  await dialog.getByLabel('Service tier', { exact: true }).selectOption('');
  for (const type of ['Text', 'Image', 'Audio', 'Video']) await toggle(type).uncheck();
  await expect(dialog.getByLabel('Image size', { exact: true })).toHaveCount(0);
  await expect(toggle('Web fetch')).not.toBeChecked();
  await toggle('Thinking').uncheck();
  await toggle('Google Maps').uncheck();
  await searchExecution.selectOption('client');
  await save.click();
  expect(await send(3)).toEqual({ google: { tools: [search,
    { type: 'tool_search', execution: 'client', name: 'search_tool_registry',
      description: 'Search the available tool registry for functions by name or capability.',
      parameters: { type: 'object', properties: { query: { type: 'string', description: 'The tool name or capability to look for.' } }, required: ['query'] } }] } });

  await openGoogle();
  await toggle('Web fetch').check();
  await save.click();
  await expect(urlBadge).toBeVisible();

  await openGoogle();
  await dialog.getByRole('button', { name: 'Reset provider settings', exact: true }).click();
  await expect(toggle('Google Search')).not.toBeChecked();
  await expect(dialog.getByLabel('Service tier', { exact: true })).toHaveValue('');
  await save.click();
  await expect(urlBadge).toHaveCount(0);
  expect(await send(4)).toBeUndefined();
});

test('invalid or stopped decisions do not submit a chat request', async ({ page }) => {
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (String(input).endsWith('/gateway/v1/decisions')) init?.signal?.addEventListener('abort', () => {
        document.documentElement.dataset.decisionAborted = 'true';
      });
      return fetch(input, init);
    };
  });
  let calls = 0;
  let chatCalls = 0;
  const response = Promise.withResolvers<void>();
  await page.route('**/gateway/api/chat', (route) => { chatCalls++; return route.abort(); });
  await page.route('**/gateway/v1/decisions', async (route) => {
    if (++calls === 1) {
      await route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: 'openai/not-offered' }] } });
    } else {
      await response.promise;
      await route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: candidate }] } }).catch(() => {});
    }
  });
  await prepareModelDecisions(page);
  await (await showSettings(page, 'Chat')).getByRole('switch', { name: 'Show decisions', exact: true }).check();
  await closeSettings(page);
  await selectTwoModels(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Route once'); await composer.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Decisions did not return one of the selected models.');
  const failure = page.getByRole('region', { name: 'Assistant activity' });
  await expect(failure.getByText('Decision', { exact: true })).toBeVisible();
  await expect(failure).toContainText('No model could be selected.');
  await expect(failure).not.toContainText('Route once');
  expect(chatCalls).toBe(0);
  const deciding = page.waitForRequest('**/gateway/v1/decisions');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await deciding;
  try {
    const progress = page.locator('.chat-progress');
    await expect(progress).toHaveText('Choosing a model…');
    await expect(progress.locator('.chat-spinner')).toBeVisible();
    await expect(modelPicker(page)).toBeDisabled();
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-decision-aborted', 'true');
    await expect(progress).toBeEmpty();
    await expect(page.getByText('Decision', { exact: true })).toHaveCount(0);
  } finally { response.resolve(); }
  expect(calls).toBe(2);
  expect(chatCalls).toBe(0);
});

test('direct Responses approves native MCP inline and does not retry an uncertain dispatch', async ({ page }) => {
  const base = 'https://api.openai.com';
  const nativeModel = 'gpt-4.1-mini';
  const approval = { type: 'mcp_approval_request', id: 'mcpr_direct', server_label: 'inventory', name: 'lookup', arguments: '{"sku":"A1"}' };
  const bodies: { input: unknown[]; streaik_mcp_approvals?: unknown }[] = [];
  await page.route(url => url.pathname.startsWith('/gateway/'), route => route.abort());
  await page.route(`${base}/v1/**`, route => {
    const request = route.request();
    const headers = { 'access-control-allow-origin': 'http://localhost:15173', 'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.method() === 'GET') return route.fulfill({ headers, json: { data: [{ id: nativeModel }] } });
    expect(request.url()).toBe(`${base}/v1/responses`);
    bodies.push(request.postDataJSON());
    if (bodies.length > 1) return route.abort();
    const body = nativeToolSse('/v1/responses', nativeModel, [], '').replace('event: response.completed',
      `data: ${JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: approval })}\n\n` +
      `data: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: approval })}\n\nevent: response.completed`);
    return route.fulfill({ headers: { ...headers, 'content-type': 'text/event-stream' }, body });
  });
  await page.goto('/');
  await openRoute(page, 'Direct');
  await page.getByRole('menuitemradio', { name: '/v1/responses', exact: true }).click();
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseModel(page, nativeModel);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Look up A1'); await composer.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Tool', exact: true });
  await expect(dialog.getByRole('tabpanel', { name: 'Input' })).toContainText('A1');
  expect(bodies).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('The MCP tool may have run, but no result was received.', { exact: false })).toBeVisible();
  expect(bodies).toHaveLength(2);
  expect(bodies[1].input).toEqual(expect.arrayContaining([approval,
    { type: 'mcp_approval_response', approval_request_id: approval.id, approve: true }]));
  expect(bodies[1].streaik_mcp_approvals).toBeUndefined();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  expect(bodies).toHaveLength(2);
});

const browserToolRoutes = [
  ...directToolRoutes.map(endpoint => ({ mode: 'Direct' as const, endpoint })),
  { mode: 'Gateway', endpoint: '/v1/messages' },
] as const;

for (const endpoint of ['/v1/responses', '/v1/messages'] as const) test(`browser resource search defers metadata and reads on ${endpoint}`, async ({ page }) => {
  const selector = 'openai/resource-override', uri = 'fixture://deferred/manual';
  let rounds = 0, decisions = 0, reads = 0, serverId = '';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model, type: 'language' }, { id: 'openai/gpt-6-luna', type: 'decision' }, { id: selector, name: 'Resource override', type: 'decision' },
  ] } }));
  await page.route('**/mcp-deferred-resources', route => {
    const { id, method, params } = route.request().postDataJSON();
    const reply = (result: object) => route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    const complete = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
    if (method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { resources: {} } });
    if (method === 'resources/list') return reply({ ...complete, resources: [{ name: 'Deferred manual', uri }] });
    if (method === 'resources/templates/list') return reply({ ...complete, resourceTemplates: [] });
    expect(method).toBe('resources/read');
    expect(params.uri).toBe(uri);
    expect(decisions).toBe(1);
    reads++;
    return reply({ ...complete, contents: [{ uri, text: 'Deferred MCP content' }] });
  });
  await page.route('**/gateway/v1/decisions', route => {
    const body = route.request().postDataJSON();
    expect(body.model).toBe(selector);
    expect(body.questions).toHaveLength(1);
    expect(body.questions[0].instructions).toContain(uri);
    expect(reads).toBe(0);
    decisions++;
    return route.fulfill({ json: { answers: [{ type: 'predicate', name: body.questions[0].name, probability: .9 }] } });
  });
  await page.route(`**/gateway${endpoint}`, route => {
    const body = route.request().postDataJSON();
    expect(body.model).toBe(model);
    const wire = JSON.stringify(body);
    let calls: FixtureToolCall[] = [];
    if (rounds === 0) {
      expect(wire).not.toContain(uri);
      expect(wire).not.toContain('Deferred manual');
      expect(wire).not.toContain('mcpResourceCatalog');
      serverId = /"serverId":"([^"]+)"/.exec(wire.replaceAll('\\"', '"'))?.[1] ?? '';
      expect(serverId).not.toBe('');
      expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining(['client_resource_search', 'read_resource']));
      calls = [{ id: 'find_resource', name: 'client_resource_search', input: { serverId, query: 'manual' } }];
    } else if (rounds === 1) {
      expect(wire).toContain(uri);
      expect(reads).toBe(0);
      calls = [{ id: 'fetch_resource', name: 'read_resource', input: { serverId, uri } }];
    } else {
      expect(wire).toContain('Deferred MCP content');
    }
    rounds++;
    return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse(endpoint, model, calls, 'Deferred resource read complete.') });
  });
  await page.goto('/');
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
  await showSettings(page); await addKey(page, 'OpenAI'); await closeSettings(page);
  await chooseModel(page, 'gpt-4.1-mini');
  const context = await openInstalledMcp(page);
  await connectMcpFixture(page, context, 'Deferred resources fixture', '/mcp-deferred-resources');
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('switch', { name: 'Read resources', exact: true }).check();
  await settings.getByRole('switch', { name: 'Resource search', exact: true }).check();
  const search = settings.getByRole('region', { name: 'Resource search', exact: true });
  await selectOptionByName(page, search.getByRole('button', { name: 'Model', exact: true }), 'Resource override');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Find and read the manual.'); await composer.press('Enter');
  await expect(page.getByText('Deferred resource read complete.', { exact: true })).toBeVisible();
  expect([rounds, decisions, reads]).toEqual([3, 1, 1]);
});

test('browser tool search uses the chat decision override', async ({ page }) => {
  const selector = 'openai/tool-override';
  let rounds = 0, decisions = 0;
  await mockMcpCatalog(page, '/mcp-chart-tool-search', { tools: [{ name: 'chart_data', inputSchema: { type: 'object' } }] });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model, type: 'language' }, { id: 'openai/gpt-6-luna', type: 'decision' }, { id: selector, name: 'Tool override', type: 'decision' },
  ] } }));
  await page.route('**/gateway/v1/decisions', route => {
    const body = route.request().postDataJSON();
    expect(body.model).toBe(selector);
    expect(body.questions).toHaveLength(2);
    expect(body.questions.map(({ instructions }: { instructions: string }) => instructions)).toEqual(expect.arrayContaining([
      expect.stringContaining('local_chart_instructions'), expect.stringContaining('chart_data'),
    ]));
    decisions++;
    return route.fulfill({ json: { answers: body.questions.map(({ name }: { name: string }) => ({ type: 'predicate', name, probability: .9 })) } });
  });
  await page.route('**/gateway/v1/responses', route => {
    const body = route.request().postDataJSON();
    const calls: FixtureToolCall[] = [];
    if (rounds++ === 0) {
      expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining(['client_tool_search', 'local_chart_instructions']));
      calls.push({ id: 'find_chart_tool', name: 'client_tool_search', input: { goal: 'Create a chart' } });
    } else {
      expect(JSON.stringify(body.input)).toContain('local_chart_instructions');
    }
    return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse('/v1/responses', model, calls, 'Tool search complete.') });
  });

  await page.goto('/');
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/responses', exact: true }).click();
  await showSettings(page); await addKey(page, 'OpenAI'); await closeSettings(page);
  await chooseChatModel(page);
  const context = await openInstalledMcp(page);
  await connectMcpFixture(page, context, 'Chart data fixture', '/mcp-chart-tool-search');
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Charts', exact: true }).check();
  await settings.getByRole('tab', { name: 'Hosted', exact: true }).click();
  const search = settings.getByRole('region', { name: 'Tool search', exact: true });
  await search.getByRole('switch').check();
  await selectOptionByName(page, search.getByRole('button', { name: 'Model', exact: true }), 'Tool override');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Find a chart tool.'); await composer.press('Enter');
  await expect(page.getByText('Tool search complete.', { exact: true })).toBeVisible();
  expect([rounds, decisions]).toEqual([2, 1]);
});

for (const { mode, endpoint } of browserToolRoutes) test(`${mode} ${endpoint} runs browser tools and continues without review`, async ({ page }) => {
  const viaGateway = mode === 'Gateway';
  const messagesEndpoint = endpoint === '/v1/messages';
  const anthropic = messagesEndpoint && !viaGateway;
  const testMcp = viaGateway || endpoint === '/v1/chat/completions';
  const modelName = anthropic ? 'claude-sonnet-4-6' : 'gpt-4.1-mini';
  const requestModel = viaGateway ? model : modelName;
  const uri = 'fixture://pages/guide';
  const mcpMethods: string[] = [];
  const requests: unknown[] = [];
  const toolName = 'local_conversations_list_all';
  const calls: FixtureToolCall[] = [{ id: 'call_local_history', name: toolName, input: {} }];
  if (viaGateway) await mockModels(page);
  else await page.route(url => url.pathname.startsWith('/gateway/'), route => route.abort());
  if (testMcp) await page.route('**/mcp-browser-tool-fixture', route => {
    const { id, method, params } = route.request().postDataJSON();
    const reply = (result: object) => route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    const complete = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
    if (method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { tools: {}, resources: {} } });
    if (method === 'tools/list') return reply({ ...complete, tools: [{ name: 'lookup', inputSchema: { type: 'object' } }] });
    if (method === 'resources/list') return reply({ ...complete, resources: [{ name: 'Guide', uri }] });
    if (method === 'resources/templates/list') return reply({ ...complete, resourceTemplates: [] });
    mcpMethods.push(method);
    if (method === 'tools/call') {
      expect(params.name).toBe('lookup');
      return reply({ ...complete, content: [{ type: 'text', text: 'Browser MCP lookup result' }] });
    }
    expect(method).toBe('resources/read');
    expect(params.uri).toBe(uri);
    return reply({ ...complete, contents: [{ uri, text: 'Browser MCP resource result' }] });
  });
  const base = `https://api.${anthropic ? 'anthropic' : 'openai'}.com`;
  await page.route(viaGateway ? `**/gateway${endpoint}` : `${base}/v1/**`, async route => {
    const request = route.request();
    const headers: Record<string, string> = viaGateway ? {} : { 'access-control-allow-origin': 'http://localhost:15173', 'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.method() === 'GET') return route.fulfill({ headers, json: { data: [{ id: modelName }] } });
    expect(request.url()).toBe(viaGateway ? new URL(`/gateway${endpoint}`, page.url()).href : `${base}${endpoint}`);
    const body = request.postDataJSON();
    expect(body.model).toBe(requestModel);
    requests.push(body);
    const names = body.tools.map((tool: { name?: string; function?: { name: string } }) => tool.function?.name ?? tool.name);
    expect(names).toEqual(expect.arrayContaining([toolName, 'local_ai_models_search']));
    expect(JSON.stringify(body)).not.toMatch(/clientToolResultApproval|approval-requested|approval-responded/);
    if (requests.length === 1 && testMcp) {
      const mcpTool = names.find((name: string) => name === 'lookup');
      expect(mcpTool).toBeDefined();
      expect(names).toContain('read_resource');
      const instructions: string[] = messagesEndpoint ? body.system.map(({ text }: { text: string }) => text)
        : body.messages.filter(({ role }: { role: string }) => role === 'system' || role === 'developer')
          .map(({ content }: { content: string }) => content);
      const context = instructions.find(text => text.includes('modelContextProtocolServer'))!;
      const { serverId } = JSON.parse(context).modelContextProtocolServer;
      calls.push({ id: 'call_mcp_lookup', name: mcpTool, input: {} }, { id: 'call_mcp_resource', name: 'read_resource', input: { serverId, uri } });
    }
    const payload = nativeToolSse(endpoint, requestModel, requests.length === 1 ? calls : [], 'Browser tool round complete.');
    return route.fulfill({ headers: { ...headers, 'content-type': 'text/event-stream' }, body: payload });
  });
  await page.goto('/');
  await openRoute(page, mode);
  await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
  await showSettings(page); await addKey(page, anthropic ? 'Anthropic' : 'OpenAI'); await closeSettings(page);
  await chooseModel(page, modelName);

  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  if (testMcp) await settings.getByRole('switch', { name: 'Read resources', exact: true }).check();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await expect(settings.getByText('Local plugins are available only on Gateway routes.')).toHaveCount(0);
  await settings.getByRole('switch', { name: 'Artificial Intelligence', exact: true }).check();
  await settings.getByRole('switch', { name: 'Chat History', exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  if (testMcp) {
    const context = await openComposerContext(page, 'Model Context');
    await context.getByRole('tab', { name: 'Installed', exact: true }).click();
    await context.getByRole('button', { name: 'Add by URL' }).click();
    const editor = page.getByRole('dialog', { name: 'Add MCP server' });
    await editor.getByLabel('Name', { exact: true }).fill('Browser fixture');
    await editor.getByLabel('URL', { exact: true }).fill(new URL('/mcp-browser-tool-fixture', page.url()).href);
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await context.getByRole('switch', { name: 'Browser fixture' }).check();
    await expectMcpConnected(context, 'Browser fixture');
    await context.getByRole('button', { name: 'Close', exact: true }).click();
  }
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Run my enabled tools.'); await composer.press('Enter');
  await expect(page.getByText('Browser tool round complete.', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: /^(Review tool result|Tool)$/ })).toHaveCount(0);
  expect(requests).toHaveLength(2);
  const followup = requests[1] as { input: unknown[]; messages: { role: string; content: unknown }[] };
  const history = expect.stringContaining('"conversations"');
  const outputs = [history, expect.stringContaining('Browser MCP lookup result'), expect.stringContaining('Browser MCP resource result')];
  const local = calls[0];
  if (endpoint === '/v1/responses') expect(followup.input).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'function_call', call_id: local.id, name: toolName }),
    expect.objectContaining({ type: 'function_call_output', call_id: local.id, output: history }),
  ]));
  else if (messagesEndpoint) {
    const blocks = followup.messages.flatMap(message => message.content);
    expect(blocks.filter(block => (block as { type?: string }).type === 'tool_use')).toEqual(calls.map(({ id, name, input }) =>
      expect.objectContaining({ type: 'tool_use', id, name, input })));
    expect(blocks.filter(block => (block as { type?: string }).type === 'tool_result')).toEqual(calls.map(({ id }, index) =>
      expect.objectContaining({ type: 'tool_result', tool_use_id: id, content: outputs[index] })));
  } else {
    expect(followup.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'assistant', tool_calls: calls.map(({ id, name }) => expect.objectContaining({ id, function: expect.objectContaining({ name }) })) }),
      ...calls.map(({ id }, index) => expect.objectContaining({ role: 'tool', tool_call_id: id, content: outputs[index] })),
    ]));
  }
  if (testMcp) expect(mcpMethods).toEqual(['tools/call', 'resources/read']);
});

test('BYOK can chat and persist Direct performance and cost with every gateway request blocked', async ({ page }) => {
  let gatewayCalls = 0;
  let directCalls = 0;
  // Separate samples even when Playwright delivers all SSE frames in one buffer.
  await page.addInitScript(() => {
    const now = performance.now.bind(performance);
    let last = 0;
    Object.defineProperty(performance, 'now', { value: () => last = Math.max(now(), last + 0.125) });
  });
  await page.route(url => url.pathname.startsWith('/gateway/'), async route => { gatewayCalls++; await route.abort(); });
  await page.route('https://api.openai.com/v1/**', async route => {
    const request = route.request();
    const headers = { 'access-control-allow-origin': 'http://localhost:15173', 'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    expect(await request.headerValue('authorization')).toBe(`Bearer ${fakeKey}`);
    expect(await request.headerValue('x-openai-key')).toBeNull();
    if (request.method() === 'GET') {
      expect(request.url()).toBe('https://api.openai.com/v1/models');
      return route.fulfill({ headers, json: { data: [{ id: 'gpt-4.1-mini' }, { id: 'gpt-image-1' }] } });
    }
    expect(request.url()).toBe('https://api.openai.com/v1/chat/completions');
    expect(request.postDataJSON()).toMatchObject({ model: 'gpt-4.1-mini', stream: true, store: false });
    expect(request.postDataJSON().messages.filter(({ role }: { role: string }) => role === 'system' || role === 'developer'))
      .toEqual([expect.objectContaining({ content: 'Chat' })]);
    if (directCalls === 1) expect(JSON.stringify(request.postDataJSON().messages)).toContain('Direct reply 1');
    await route.fulfill({ headers: { ...headers, 'content-type': 'text/event-stream' }, body: nativeChatSse(`Direct reply ${++directCalls}`) });
  });
  await page.goto('/');
  await openRoute(page, 'Gateway');
  await expect(page.getByRole('menuitemradio', { name: '/api/chat', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeFocused();
  await openRoute(page, 'Direct');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  await modelPicker(page).click();
  const list = page.getByRole('listbox', { name: 'Model', exact: true });
  await expect(list).not.toHaveAttribute('aria-multiselectable', 'true');
  const directModel = list.getByRole('option', { name: 'gpt-4.1-mini', exact: true });
  await directModel.click();
  await expect(modelPicker(page)).toHaveText('Select a model');
  await expect(list).toBeHidden();
  await modelPicker(page).click();
  await directModel.click();
  await chooseChatModel(page);
  await openRoute(page, 'Direct');
  await expect(page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('menuitemradio', { name: '/v1/messages', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  const system = context.getByRole('tabpanel', { name: 'System', exact: true });
  await expect(system.getByRole('heading', { name: 'System context', exact: true })).toHaveCount(0);
  await context.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await expect(context.getByRole('tabpanel', { name: 'Instructions', exact: true }).getByText('Chat', { exact: true })).toBeVisible();
  await expect(context.getByRole('tab', { name: 'Skills', exact: true })).toHaveCount(0);
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Offline first question'); await composer.press('Enter');
  await expect(page.getByText('Direct reply 1', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
  await composer.fill('Offline follow-up'); await composer.press('Enter');
  await expect(page.getByText('Direct reply 2', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
  const lastReply = page.getByRole('article', { name: 'Assistant', exact: true }).last();
  const badge = (label: string) => lastReply.getByRole('img', { name: new RegExp(`^${label.replace(/[()]/g, '\\$&')}:`) });
  const total = page.getByRole('img', { name: /^Conversation cost:/ });
  await expect(badge('Estimated cost')).toHaveText('0.0000104');
  await expect(total).toHaveText('0.0000208');
  await enableChatMetrics(page);
  await expect(badge('Time to first token')).toBeVisible();
  await expect(badge('Tokens per second')).toBeVisible();
  const ttft = await badge('Time to first token').textContent();
  const tps = await badge('Tokens per second').textContent();
  expect(gatewayCalls).toBe(0);
  expect(directCalls).toBe(2);

  await page.reload();
  await expect(page.getByText('Direct reply 1', { exact: true })).toBeVisible();
  await expect(page.getByText('Direct reply 2', { exact: true })).toBeVisible();
  await expect(badge('Estimated cost')).toHaveText('0.0000104');
  await expect(total).toHaveText('0.0000208');
  await expect(badge('Time to first token')).toHaveText(ttft!);
  await expect(badge('Tokens per second')).toHaveText(tps!);
  expect(gatewayCalls).toBe(0);
});

test('Cerebras models stay selectable when switching from Gateway to Direct chat completions', async ({ page }) => {
  const oss = 'gpt-oss-120b', qwen = 'qwen-3.8-27b';
  const key = 'test-cerebras-key';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: `cerebras/${oss}`, name: 'Gateway GPT OSS', type: 'language' },
    { id: `cerebras/${qwen}`, name: 'Gateway Qwen', type: 'language' },
  ] } }));
  await page.route('https://api.cerebras.ai/v1/models', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'authorization' };
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    expect(await request.headerValue('authorization')).toBe(`Bearer ${key}`);
    await route.fulfill({ headers, json: { object: 'list', data: [oss, qwen].map(id =>
      ({ id, object: 'model', created: 0, owned_by: 'Cerebras' })) } });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page, 'Cerebras', key); await closeSettings(page);
  await chooseModel(page, 'Gateway GPT OSS');
  await openRoute(page, 'Direct');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();

  const picker = modelPicker(page);
  await expect(picker).toHaveText(oss);
  await picker.click();
  const list = page.getByRole('listbox', { name: 'Model', exact: true });
  await expect(list.getByRole('option', { name: oss, exact: true })).toBeVisible();
  await list.getByRole('option', { name: qwen, exact: true }).click();
  await expect(picker).toHaveText(qwen);

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await expect(picker).toHaveText('Gateway Qwen');
});

test('composer reasoning selection survives switching Gateway and Direct routes', async ({ page }) => {
  await mockModels(page);
  await page.route('https://api.openai.com/v1/models', route => route.fulfill({ json: { data: [{ id: 'gpt-4.1-mini' }] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const reasoning = page.getByRole('combobox', { name: 'Reasoning level', exact: true });
  if (await reasoning.evaluate(el => el.tagName === 'SELECT')) {
    await expect(reasoning).toHaveValue('none');
    await reasoning.selectOption({ label: 'High' });
  } else {
    await expect(reasoning).toContainText('Default');
    await reasoning.click();
    await page.getByRole('option', { name: 'High', exact: true }).click();
  }
  for (const [mode, endpoint] of [
    ['Gateway', '/v1/responses'], ['Gateway', '/v1/messages'], ['Gateway', '/v1/chat/completions'],
    ['Direct', '/v1/chat/completions'], ['Gateway', '/api/chat'],
  ] as const) {
    await openRoute(page, mode);
    await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
    await expect(reasoning).toBeVisible();
    if (await reasoning.evaluate(el => el.tagName === 'SELECT')) await expect(reasoning).toHaveValue('high');
    else await expect(reasoning).toContainText('High');
  }
});

test('conversation cost survives switching between Gateway and Direct and reloading', async ({ page }) => {
  await mockModels(page);
  let gatewayCalls = 0;
  await page.route('**/gateway/api/chat', route => {
    const turn = ++gatewayCalls;
    return route.fulfill({ contentType: 'text/event-stream', body: sse(`Gateway reply ${turn}`, turn, model, 0.125) });
  });
  await page.route('https://api.openai.com/v1/models', route => route.fulfill({ json: { data: [{ id: 'gpt-4.1-mini' }] } }));
  await page.route('https://api.openai.com/v1/chat/completions', route => {
    expect(JSON.stringify(route.request().postDataJSON().messages)).toContain('Gateway reply 1');
    return route.fulfill({ contentType: 'text/event-stream', body: nativeChatSse('Direct reply') });
  });

  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = async (prompt: string, reply: string) => {
    await composer.fill(prompt); await composer.press('Enter');
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
  };
  const total = page.getByRole('img', { name: /^Conversation cost:/ });
  const replyCost = (reply: string) => page.getByRole('article', { name: 'Assistant', exact: true })
    .filter({ hasText: reply }).getByRole('img', { name: /^Estimated cost:/ });
  const gatewayCost = replyCost('Gateway reply 1');
  const directCost = replyCost('Direct reply');

  await send('Start on Gateway', 'Gateway reply 1');
  await expect(gatewayCost).toHaveText('0.125');
  await expect(total).toHaveCount(0);

  await openRoute(page, 'Direct');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();
  await chooseChatModel(page);
  await send('Switch to Direct', 'Direct reply');
  await expect(directCost).toHaveText('0.0000104');
  await expect(total).toHaveText('0.1250104');

  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await chooseChatModel(page);
  await expect(total).toHaveText('0.1250104');
  await send('Return to Gateway', 'Gateway reply 2');
  await expect(total).toHaveText('0.2500104');

  await page.reload();
  await expect(gatewayCost).toHaveText('0.125');
  await expect(directCost).toHaveText('0.0000104');
  await expect(total).toHaveText('0.2500104');
});

test('BYOK can leave a failed gateway model request and discover directly', async ({ page }) => {
  let gatewayCalls = 0;
  await page.route(url => url.pathname.startsWith('/gateway/'), async route => { gatewayCalls++; await route.abort(); });
  await page.route('https://api.openai.com/v1/models', async route => route.fulfill({
    headers: { 'access-control-allow-origin': 'http://localhost:15173' }, json: { data: [{ id: 'gpt-4.1-mini' }] },
  }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await expect(page.getByText(/Could not reach the configured gateway/)).toBeVisible();
  await openRoute(page, 'Direct');
  await page.getByRole('menuitemradio', { name: '/v1/responses', exact: true }).click();
  await chooseChatModel(page);
  expect(gatewayCalls).toBe(1);
});

for (const streaming of [false, true]) test(`API Chat shows the provider diagnostic ${streaming ? 'after partial output' : 'on HTTP rejection'}`, async ({ page }) => {
  const message = 'Unsupported parameter: reasoning.effort is not supported with this model.';
  await mockModels(page);
  await page.route('**/gateway/api/chat', route => {
    if (!streaming) return route.fulfill({ status: 400, json: { error: { type: 'invalid_request_error', message } } });
    const frames = [{ type: 'start' }, { type: 'text-start', id: 'text-1' },
      { type: 'text-delta', id: 'text-1', delta: 'Partial reply.' }, { type: 'error', errorText: message }];
    return route.fulfill({ contentType: 'text/event-stream', body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Try a provider option'); await composer.press('Enter');
  await expect(page.getByRole('alert')).toContainText(message);
  if (streaming) await expect(page.getByText('Partial reply.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
});

test('switching from API Chat to a native gateway route keeps inline history and Retry uses the selected route', async ({ page }) => {
  await mockModels(page);
  const skill = { id: 'openai/skill_native-context', name: 'native-context', description: 'A hosted skill for this chat.' };
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [skill], has_more: false } }));
  const times = ['2026-12-01T18:31:17.829Z', '2026-12-01T18:32:00.000Z'];
  let calls = 0;
  await page.route('**/gateway/api/chat', async route => {
    await route.fulfill({ contentType: 'text/event-stream', body: sse('API Chat reply', 1) });
  });
  await page.route('**/gateway/v1/chat/completions', async route => {
    expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
    expect(await route.request().headerValue('authorization')).toBeNull();
    const body = route.request().postDataJSON();
    expect(body.model).toBe(model);
    const systemText = body.messages.filter(({ role }: { role: string }) => role === 'system').map(({ content }: { content: string }) => content);
    expect(systemText.at(-1)).toBe('Chat');
    const context = systemText.slice(0, -1).map((text: string) => JSON.parse(text));
    expect(context).toEqual([
      { skills: [{ name: skill.name, skill_id: skill.id, description: skill.description }] },
      { systemInformation: { appName: expect.any(String), timezone: expect.any(String) } },
      { preferredLanguage: 'en', darkMode: expect.any(Boolean), theme: 'shadcn' },
    ]);
    expect(JSON.stringify(body.messages)).toContain('API Chat reply');
    expect(JSON.stringify(body.messages)).toContain('Native continuation');
    if (++calls === 1) return route.fulfill({ status: 429, body: 'private provider error' });
    await route.fulfill({ contentType: 'text/event-stream', body: nativeChatSse('Retried native reply') });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const settings = await showChatSkills(page);
  await settings.getByRole('switch', { name: skill.name, exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('First on API Chat'); await composer.press('Enter');
  await expect(page.getByText('API Chat reply', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
  await openRoute(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();
  await page.clock.setFixedTime(new Date(times[0]));
  await composer.fill('Native continuation'); await composer.press('Enter');
  await expect(page.getByRole('alert')).not.toContainText('private provider error');
  await page.clock.setFixedTime(new Date(times[1]));
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText('Retried native reply', { exact: true })).toBeVisible();
  expect(calls).toBe(2);
});

test('model tabs browse the shared catalog without changing the chat picker, draft, or in-flight reply', async ({ page }) => {
  let lists = 0;
  await page.route('**/gateway/v1/models', async route => {
    lists++;
    await route.fulfill({ json: { data: [
      { id: model, type: 'language', tags: ['streaming'], context_window: 8192 },
      { id: 'imagerouter/vendor/img-xl', type: 'image', name: lists === 1 ? 'Image XL' : 'Image XL 2' },
      { id: 'deepgram/nova-3', type: 'transcription', tags: ['realtime'] },
      { id: 'custom/not-classified', type: 'other' },
    ] } });
  });
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let turn = 0;
  await page.route('**/gateway/api/chat', async route => {
    const current = ++turn;
    if (current > 1) await pending;
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(current === 1 ? 'First reply' : 'Reply across views', current) });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const rail = page.getByRole('navigation', { name: 'Chat navigation' });
  await expect(rail.getByRole('button', { name: 'Chat', exact: true })).toHaveCount(0);
  await expect(rail.getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
  const models = rail.getByRole('button', { name: 'Models', exact: true });
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('A chat to reopen');
  await composer.press('Enter');
  await expect(page.getByText('First reply', { exact: true })).toBeVisible();
  await composer.fill('A draft to keep');
  await rail.getByRole('button', { name: 'Toggle navigation' }).click();
  const history = page.getByRole('complementary', { name: 'Chat history' });
  const conversation = history.getByRole('button', { name: 'A chat to reopen', exact: true });
  await expect(history.getByRole('button', { name: /^(Models|Providers)$/ })).toHaveCount(0);
  await railMore(page).click();
  await pagesMenu(page).getByRole('menuitem', { name: 'Models', exact: true }).hover();
  await pagesMenu(page).getByRole('menuitem', { name: 'Pin Models', exact: true }).click();
  await models.click();
  await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toHaveCount(0);
  await expect(models).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Models', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'All (4)' })).toHaveAttribute('aria-selected', 'true');
  const image = page.getByRole('tab', { name: 'Image (1)', exact: true });
  await image.click();
  await image.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Realtime (1)' })).toBeFocused();
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'nova-3' })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByText('Transcription', { exact: true })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'gpt-4.1-mini' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Transcription (1)' }).click();
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'nova-3' })).toBeVisible();
  await page.getByLabel('Provider', { exact: true }).selectOption('imagerouter');
  await image.click();
  const modelSearch = page.getByRole('searchbox', { name: 'Search models' });
  await expect(page.locator('.catalog-filters label')).toHaveText(['Provider']);
  await modelSearch.fill('no-match');
  await expect(page.getByText('No models match these filters.')).toBeVisible();
  await modelSearch.fill('xl imager');
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Image XL', exact: true })).toBeVisible();
  expect(lists).toBe(1);
  const refresh = page.getByRole('button', { name: 'Refresh models', exact: true });
  await expect(refresh).toHaveText('');
  await expect(refresh.locator('svg')).toBeVisible();
  await refresh.click();
  await expect.poll(() => lists).toBe(2);
  await expect(modelSearch).toHaveValue('xl imager');
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Image XL 2', exact: true })).toBeVisible();
  await conversation.click();
  await expect(composer).toHaveValue('A draft to keep');
  await modelPicker(page).click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Escape');
  try {
    await composer.press('Enter');
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await models.click();
    await expect(conversation).toBeEnabled();
    await conversation.click();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    expect(turn).toBe(2);
  } finally { release(); }
  await expect(page.getByText('Reply across views')).toBeVisible();
});

test('sidebar catalog pins are opt-in, independent of navigation, and saved across reloads', async ({ page }) => {
  await mockModels(page);
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  const rail = page.getByRole('navigation', { name: 'Chat navigation' });
  const models = rail.getByRole('button', { name: 'Models', exact: true });
  const providers = rail.getByRole('button', { name: 'Providers', exact: true });
  for (const name of ['New chat', 'Images', 'Videos', 'Transcriptions', 'Agents', 'Skills']) {
    await expect(rail.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(models).toHaveCount(0);
  await expect(providers).toHaveCount(0);

  const more = railMore(page);
  const menu = pagesMenu(page);
  const modelsItem = menu.getByRole('menuitem', { name: 'Models', exact: true });
  const pinModels = menu.getByRole('menuitem', { name: 'Pin Models', exact: true });
  const pinProviders = menu.getByRole('menuitem', { name: 'Pin Providers', exact: true });
  await more.click();
  await expect(menu.getByRole('menuitem')).toHaveCount(12);
  await expect(pinModels).toHaveCSS('opacity', '0');
  await modelsItem.hover();
  await expect(pinModels).toHaveCSS('opacity', '1');
  await expect(pinProviders).toHaveCSS('opacity', '0');
  await modelsItem.click();
  const heading = page.getByRole('heading', { name: 'Models', exact: true });
  await expect(heading).toBeVisible();
  await expect(models).toHaveCount(0);

  await more.press('ArrowDown');
  await expect(modelsItem).toBeFocused();
  await expect(modelsItem).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: 'Pin Usage', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(modelsItem).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(pinModels).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Providers', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(pinProviders).toBeFocused();
  await expect(pinProviders).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  await expect(more).toBeFocused();
  await expect(heading).toBeVisible();
  await expect(providers).toBeVisible();
  await expect(models).toHaveCount(0);

  await more.click();
  await modelsItem.hover();
  await pinModels.click();
  await expect(models).toHaveAttribute('aria-current', 'page');
  await rail.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(models).toBeVisible();
  await page.reload();
  const catalogShortcuts = rail.getByRole('button', { name: /^(More pages|Models|Providers)$/ });
  await expect(catalogShortcuts).toHaveCount(3);
  await expect(catalogShortcuts.first()).toHaveAccessibleName('More pages');
  await models.click();
  await more.click();
  await modelsItem.hover();
  await menu.getByRole('menuitem', { name: 'Unpin Models', exact: true }).click();
  await expect(heading).toBeVisible();
  await expect(models).toHaveCount(0);
  await expect(providers).toBeVisible();
  await page.reload();
  await expect(providers).toBeVisible();
  await expect(models).toHaveCount(0);
});

test('Agent and Voice model tabs filter by tags, with Voice limited to speech models', async ({ page }) => {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: model, type: 'language', name: 'Plain Model' },
    { id: 'openai/hosted-fixture', type: 'language', name: 'Hosted Fixture', tags: ['agent'] },
    { id: 'mistral/voxtral-mini-tts-3-0/alice', type: 'speech', name: 'Spoken Fixture', tags: ['voice', 'voice'] },
    { id: 'openai/live-fixture', type: 'audio', name: 'Live Fixture', tags: ['agent', 'voice', 'realtime'] },
  ] } }));
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await openCatalog(page, 'Models');

  const tabs = page.getByRole('tablist', { name: 'Model capabilities' });
  const results = page.getByRole('tabpanel');
  const tab = (name: string) => tabs.getByRole('tab', { name, exact: true });
  const cards = results.getByRole('article');
  const headings = cards.getByRole('heading');
  await expect(tab('All (4)')).toHaveAttribute('aria-selected', 'true');
  await tab('Agent (2)').click();
  await expect(headings).toHaveText(['Hosted Fixture', 'Live Fixture']);
  await expect(cards.first().getByText('Agent', { exact: true }).locator('svg')).toBeVisible();
  await tab('Voice (1)').click();
  await expect(headings).toHaveText(['Spoken Fixture']);
  await expect(cards.first().getByText('Voice', { exact: true }).locator('svg')).toBeVisible();

  const provider = page.getByLabel('Provider', { exact: true });
  await provider.selectOption('mistral');
  await expect(tab('Voice (1)')).toHaveAttribute('aria-selected', 'true');
  await expect(headings).toHaveText(['Spoken Fixture']);
  const search = page.getByRole('searchbox', { name: 'Search models', exact: true });
  await search.fill('Hosted Fixture');
  await expect(tab('Voice (0)')).toHaveAttribute('aria-selected', 'true');
  await expect(cards).toHaveCount(0);
  await provider.selectOption('openai');
  await tab('Agent (1)').click();
  await expect(headings).toHaveText(['Hosted Fixture']);
  await tab('Language (1)').click();
  await expect(headings).toHaveText(['Hosted Fixture']);

  const settings = await showSettings(page, 'General');
  await selectOptionByName(page, settings.getByRole('combobox', { name: 'Language', exact: true }), 'Español');
  await page.getByRole('dialog', { name: 'Configuración', exact: true }).getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByRole('button', { name: 'Más páginas', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Modelos', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Buscar modelos', exact: true }).clear();
  await page.getByLabel('Proveedor', { exact: true }).selectOption('');
  await page.getByRole('tab', { name: 'Agente (2)', exact: true }).click();
  await expect(cards.first().getByText('Agente', { exact: true }).locator('svg')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Voz (1)', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Síntesis de voz (1)', exact: true })).toBeVisible();
});

for (const [locale, retrieval, realtime, video, steering, ui] of [
  ['en', 'Retrieval', 'Realtime', 'Video', 'Steering', null],
  ['nl', 'Opzoeken', 'Realtime', 'Video', 'Sturen', ['Nederlands', 'Instellingen', 'Sluiten', 'Meer pagina’s', 'Modellen']],
  ['es', 'Recuperación', 'Tiempo real', 'Vídeo', 'Control', ['Español', 'Configuración', 'Cerrar', 'Más páginas', 'Modelos']],
] as const) {
  test(`model capability badges and Retrieval are localized (${locale})`, async ({ page }) => {
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
      { id: model, type: 'language', name: 'Plain Fixture' },
      { id: 'openai/live-fixture', type: 'audio', name: 'Live Fixture', tags: ['realtime', 'video', 'video'] },
      { id: 'openai/agent/fixture', type: 'language', name: 'Agent Fixture', tags: ['agent', 'steering'] },
      { id: 'openai/search-fixture', type: 'embedding', name: 'Search Fixture' },
    ] } }));
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    if (ui) {
      const [language, dialog, close, more, models] = ui;
      const settings = await showSettings(page, 'General');
      await selectOptionByName(page, settings.getByRole('combobox', { name: 'Language', exact: true }), language);
      await page.getByRole('dialog', { name: dialog, exact: true }).getByRole('button', { name: close, exact: true }).click();
      await page.getByRole('button', { name: more, exact: true }).click();
      await page.getByRole('menuitem', { name: models, exact: true }).click();
    } else await openCatalog(page, 'Models');

    const badges = (name: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) })
      .locator('.catalog-type-badge');
    const audio = page.getByRole('tabpanel').getByRole('heading', { name: 'Live Fixture', exact: true });
    await expect(audio).toBeVisible();
    const liveBadges = badges('Live Fixture');
    await expect(liveBadges).toHaveText(['Audio', realtime, video]);
    const liveGlyphs = await liveBadges.locator('svg[aria-hidden=true]').evaluateAll(icons => icons.map(icon => icon.innerHTML));
    expect(new Set(liveGlyphs).size).toBe(3);
    await expect(badges('Agent Fixture').filter({ hasText: steering }).locator('svg[aria-hidden=true]')).toBeVisible();
    await expect(badges('Plain Fixture')).toHaveCount(1);
    await expect(page.getByRole('tab', { name: `${video} (1)`, exact: true })).toHaveCount(0);
    await page.getByRole('tab', { name: `${retrieval} (1)`, exact: true }).click();
    await expect(badges('Search Fixture')).toHaveText([retrieval]);
    await expect(page.getByRole('tabpanel').getByRole('article')).toHaveCount(1);
  });
}

test.describe('Dutch regional settings with English interface', () => {
  test.use({ locale: 'nl-NL' });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('streaik.language', 'en'));
  });

  test('model badges and tabs show distinct icons and regional counts', async ({ page }) => {
    const types = [
      ['language', 'Language'], ['image', 'Image'], ['decision', 'Decision'], ['reranking', 'Reranking'],
      ['speech', 'Speech'], ['transcription', 'Transcription'], ['video', 'Video'], ['embedding', 'Retrieval'],
      ['audio', 'Audio'], ['moderation', 'Moderation'], ['unrecognized', 'Other'],
    ];
    const data = types.map(([type, name]) => ({ id: `openai/example-${type}`, type, name,
      ...(type === 'language' ? { context_window: 128_000, max_tokens: 4_096 } : {}),
      ...(type === 'audio' ? { tags: ['realtime'] } : {}),
    }));
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
      ...data, ...Array.from({ length: 1234 - data.length }, (_, index) => ({ id: `openai/other-${index}`, type: 'other' })),
    ] } }));
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    await openCatalog(page, 'Models');

    const tabs = page.getByRole('tablist', { name: 'Model capabilities' });
    await expect(tabs.getByRole('tab', { name: 'All (1.234)', exact: true })).toBeVisible();
    const tabIcons = tabs.locator('svg[aria-hidden=true]');
    await expect(tabIcons).toHaveCount(types.length + 4); // All, each type, and Realtime, Agent, and Voice.
    const glyphs = await tabIcons.evaluateAll(icons => icons.map(icon => icon.innerHTML));
    expect(await tabs.getByRole('tab', { name: 'Voice (0)', exact: true }).locator('svg').innerHTML())
      .toBe(await tabs.getByRole('tab', { name: 'Audio (1)', exact: true }).locator('svg').innerHTML());
    expect(new Set(glyphs).size).toBe(glyphs.length - 1); // Voice shares the speaker icon with Audio.

    const results = page.getByRole('tabpanel');
    const card = (name: string) => results.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
    for (const [, name] of types) {
      const tab = tabs.getByRole('tab', { name: `${name} (${name === 'Other' ? '1.224' : '1'})`, exact: true });
      await tab.click();
      const badgeIcon = card(name).locator('.catalog-type-badge').first().locator('svg[aria-hidden=true]');
      await expect(badgeIcon).toBeVisible();
      expect(await badgeIcon.innerHTML()).toBe(await tab.locator('svg').innerHTML());
    }

    await tabs.getByRole('tab', { name: 'Image (1)', exact: true }).click();
    await expect(card('Image').locator('.catalog-token-badge')).toHaveCount(0);
    await tabs.getByRole('tab', { name: 'Language (1)', exact: true }).click();
    const contextLabel = 'Context window: 128.000 tokens';
    const outputLabel = 'Maximum output: 4.096 tokens';
    const contextBadge = card('Language').getByRole('img', { name: contextLabel, exact: true });
    const outputBadge = card('Language').getByRole('img', { name: outputLabel, exact: true });
    await expect(contextBadge).toHaveText('128.000');
    await expect(outputBadge).toHaveText('4.096');
    expect(await contextBadge.locator('svg').innerHTML()).not.toBe(await outputBadge.locator('svg').innerHTML());
    await contextBadge.hover();
    await expect(page.getByText(contextLabel, { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await outputBadge.hover();
    await expect(page.getByText(outputLabel, { exact: true })).toBeVisible();
  });

  test('chat metrics use regional grouping and decimal separators', async ({ page }) => {
    await mockModels(page);
    await page.route('**/gateway/api/chat', route => {
      const events = [
        { type: 'start', messageId: 'regional-reply' },
        { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Regional reply' }, { type: 'text-end', id: 't' },
        { type: 'finish', finishReason: 'stop', messageMetadata: {
          usage: { promptTokens: 1200, completionTokens: 34, totalTokens: 1234 },
          providerMetadata: { gateway: { cost: 0.0000104, ttft: 1.25, tps: 20 } },
        } },
      ];
      return route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
        body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
    });
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    await enableChatMetrics(page);
    await chooseChatModel(page);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Show regional metrics');
    await composer.press('Enter');
    const reply = page.getByRole('article', { name: 'Assistant' });
    await expect(reply.getByRole('img', { name: 'Total tokens: 1.234 (1.200 input · 34 output)', exact: true })).toHaveText('1.234');
    await expect(reply.getByRole('img', { name: /^Time to first token:/ })).toHaveText('1,25 s');
    await expect(reply.getByRole('img', { name: /^Estimated cost:/ })).toHaveText('0,0000104');
  });
});

test.describe('touch sidebar', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('catalog pins can be tapped without hovering', async ({ page }) => {
    await page.goto('/');
    await railMore(page).tap();
    const pin = pagesMenu(page).getByRole('menuitem', { name: 'Pin Providers', exact: true });
    await expect(pin).toHaveCSS('opacity', '1');
    await pin.tap();
    await expect(page.getByRole('navigation', { name: 'Chat navigation' }).getByRole('button', { name: 'Providers', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Providers', exact: true })).toHaveCount(0);
  });
});

for (const [host, url] of [['BYOK', '/'], ['Entra', 'http://localhost:15174']] as const) {
  test(`${host} provider directory is read-only and browsable without models`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let discovery = 0;
    // The Entra sample requires sign-in before it renders the shell.
    if (host === 'Entra') await page.route(`${url}/src/auth.ts`, route => route.fulfill({ contentType: 'application/javascript', body: `
      export const readMcpScopes = () => undefined;
      export async function createEntraAuth() {
        const account = { homeAccountId: 'directory-fixture', environment: 'test', tenantId: 'test', username: 'test@example.test' };
        return { getAccount: () => account, headers: () => ({ Authorization: 'Bearer fixture-entra' }),
          signIn: async () => account, signOut: async () => {} };
      }` }));
    await page.route('**/gateway/v1/models', route => { discovery++; return route.fulfill({ json: { data: [] } }); });
    await page.goto(url);
    const appName = host === 'BYOK' ? 'Streaik' : 'Northwind & Co';
    await expect(page).toHaveTitle(appName);
    await expect(page.getByRole('contentinfo')).toContainText(`${appName} can make mistakes.`);
    const rail = page.getByRole('navigation', { name: 'Chat navigation' });
    await rail.getByRole('button', { name: 'Toggle navigation' }).click();
    await openCatalog(page, 'Providers');
    await expect(page.getByRole('heading', { name: 'Providers', exact: true })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Chat history' })).toBeHidden();
    const cards = page.getByRole('main').getByRole('article');
    const tabs = page.getByRole('tablist', { name: 'Provider availability' });
    const all = tabs.getByRole('tab', { name: /^All \(/ });
    const enabled = tabs.getByRole('tab', { name: 'Enabled (0)', exact: true });
    const total = `All (${directory.providers.length.toLocaleString('en-US')})`;
    await expect(all).toHaveAttribute('aria-selected', 'true');
    await expect(all).toHaveAccessibleName(total);
    await expect(enabled).toBeVisible();
    await expect(cards).toHaveCount(48);
    await page.getByRole('button', { name: 'Show more', exact: true }).click();
    await expect(cards).toHaveCount(96);
    await expect(all).toHaveAccessibleName(total);
    await expect(page.getByRole('button', { name: /add provider|favorites/i })).toHaveCount(0);
    await expect(page.getByRole('tablist', { name: 'Model capabilities' })).toHaveCount(0);
    const country = page.getByLabel('Country of origin');
    const region = page.getByLabel('AI region');
    await country.selectOption('US');
    await region.selectOption('World');
    const matching = directory.providers.filter(p => p.country === 'US' && (!p.regions?.length || p.regions.includes('World'))).length;
    await expect(all).toHaveAccessibleName(`All (${matching})`);
    await expect(cards).toHaveCount(Math.min(48, matching));
    const search = page.getByRole('searchbox', { name: 'Search providers' });
    await expect(page.locator('.catalog-filters label')).toHaveText(['Country of origin', 'AI region']);
    await search.fill('valuab artific');
    const openai = cards.filter({ has: page.getByRole('heading', { name: 'OpenAI', exact: true }) });
    await expect(openai).toBeVisible();
    await expect(openai.locator('.catalog-mark img')).toHaveAttribute('src', openAiFavicon);
    for (const label of ['Website', 'Docs', 'Pricing', 'Terms', 'Privacy', 'Console']) {
      const link = openai.getByRole('link', { name: label, exact: true });
      await expect(link).toHaveText('');
      await expect(link).toHaveAttribute('href', /^https:\/\//);
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    const details = openai.getByRole('button', { name: 'Details: OpenAI' });
    const website = openai.getByRole('link', { name: 'Website', exact: true });
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const [infoBox, linkBox, infoIcon, linkIcon] = await Promise.all([
        details.boundingBox(), website.boundingBox(), details.locator('svg').boundingBox(), website.locator('svg').boundingBox(),
      ]);
      expect(infoBox!.width).toBe(infoBox!.height);
      expect(infoBox!.width).toBe(linkBox!.width);
      expect(infoBox!.height).toBe(linkBox!.height);
      expect(infoIcon!.width).toBe(linkIcon!.width);
      expect(infoIcon!.y + infoIcon!.height / 2).toBeCloseTo(linkIcon!.y + linkIcon!.height / 2, 0);
      expect(infoIcon!.x + infoIcon!.width / 2).toBeCloseTo(infoBox!.x + infoBox!.width / 2, 0);
    }
    await details.click();
    const dialog = page.getByRole('dialog', { name: 'OpenAI', exact: true });
    await expect(dialog.getByRole('tab')).toHaveText(['General']);
    const general = dialog.getByRole('tabpanel', { name: 'General', exact: true });
    await expect(general).toContainText('Country of origin: United States');
    await expect(general.getByRole('link', { name: 'Docs', exact: true })).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(general.getByRole('status')).toHaveText('No models available for this provider.');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(details).toBeFocused();
    await search.fill('no-provider-match');
    await expect(page.getByText('No providers match these filters.')).toBeVisible();
    await expect(all).toHaveAccessibleName('All (0)');
    await country.selectOption('');
    await region.selectOption('');
    await search.fill('deci');
    const decisions = cards.filter({ has: page.getByRole('heading', { name: 'DecisionsAPI', exact: true }) });
    await expect(decisions).toHaveCount(1);
    await expect(decisions.getByRole('link', { name: 'Website', exact: true })).toHaveAttribute('href', 'https://decisions-api.dev/');
    await expect(cards.getByRole('heading', { name: 'Decision API', exact: true })).toHaveCount(0);
    await expect(cards.getByRole('heading', { name: 'DecisionNode', exact: true })).toBeVisible();
    await expect(cards.getByRole('heading', { name: 'DecisionModels', exact: true })).toBeVisible();
    await search.fill('Pyrois');
    await expect(cards.getByRole('heading', { name: 'Pyrois', exact: true })).toBeVisible();
    expect(directory.providers.find(provider => provider.id === 'pyrois')?.regions?.length ?? 0).toBe(0);
    await region.selectOption('World');
    const pyrois = cards.filter({ has: page.getByRole('heading', { name: 'Pyrois', exact: true }) });
    await expect(pyrois.locator('.catalog-region-badge')).toHaveText('World');
    await expect(pyrois.locator('.catalog-region-badge svg')).toBeVisible();
    await region.selectOption('Europe');
    await expect(pyrois).toHaveCount(0);
    await region.selectOption('');
    await search.fill('');
    await enabled.click();
    await expect(page.getByRole('tabpanel', { name: 'Enabled (0)', exact: true })).toContainText('No providers have available models.');
    await expect(cards).toHaveCount(0);
    await all.click();
    await expect(cards).toHaveCount(48);
    expect(discovery).toBe(host === 'BYOK' ? 0 : 1);
  });
}

test('provider category tabs count the filtered directory and share icons with both badges', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('streaik.theme', 'html'));
  await page.goto('/providers');
  const tabs = page.getByRole('tablist', { name: 'Provider availability' });
  const categories = [
    ['model_provider', 'Model builder'], ['gateway_router', 'Gateway'], ['inference_compute', 'Compute'],
    ['media_voice', 'Media'], ['search_data', 'Search'], ['app_tools', 'Tools'],
  ];
  const allTabs = tabs.getByRole('tab');
  const count = (value: number) => value.toLocaleString('en-US');
  const expectedTabs = (providers: typeof directory.providers) => [
    `All (${count(providers.length)})`, 'Enabled (0)',
    ...categories.map(([key, label]) => `${label} (${count(providers.filter(provider => provider.category === key).length)})`),
  ];
  await expect(allTabs).toHaveText(expectedTabs(directory.providers));
  const categoryIcons = await allTabs.locator('svg').evaluateAll(icons => icons.slice(2).map(icon => icon.innerHTML));
  expect(new Set(categoryIcons).size).toBe(6);

  await page.getByLabel('Country of origin').selectOption('US');
  await page.getByLabel('AI region', { exact: true }).selectOption('World');
  await expect(allTabs).toHaveText(expectedTabs(directory.providers.filter(provider => provider.country === 'US'
    && (!provider.regions?.length || provider.regions.includes('World')))));
  const search = page.getByRole('searchbox', { name: 'Search providers' });
  await search.fill('valuab artific');
  const builders = tabs.getByRole('tab', { name: 'Model builder (1)', exact: true });
  await builders.click();
  const panel = page.getByRole('tabpanel', { name: 'Model builder (1)', exact: true });
  await expect(panel.getByRole('article')).toHaveCount(1);
  await expect(panel.getByRole('heading', { name: 'OpenAI', exact: true })).toBeVisible();
  const badgeIcon = '.catalog-type-badge svg';
  await expect(panel.locator(badgeIcon)).toHaveJSProperty('innerHTML', categoryIcons[0]);
  await panel.getByRole('button', { name: 'Details: OpenAI' }).click();
  const dialog = page.getByRole('dialog', { name: 'OpenAI' });
  await expect(dialog.locator(badgeIcon)).toHaveJSProperty('innerHTML', categoryIcons[0]);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  await search.fill('no-provider-match');
  await expect(allTabs).toHaveText(expectedTabs([]));
  await expect(tabs.getByRole('tab', { name: 'Model builder (0)', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Model builder (0)', exact: true }).getByRole('status')).toHaveText('No providers match these filters.');
  await tabs.getByRole('tab', { name: 'Search (0)', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Search (0)', exact: true })).toBeVisible();
});

test('localized provider categories are reachable through Fluent overflow on a narrow screen', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('streaik.theme', 'fluent');
    localStorage.setItem('streaik.language', 'nl');
  });
  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto('/providers');
  await page.getByRole('searchbox', { name: 'Providers zoeken' }).fill('valuab artific');
  await expect(page.getByRole('main').locator('.catalog-type-badge')).toHaveText('Modelontwikkelaar');
  const overflow = page.getByRole('button', { name: 'Meer tabbladen', exact: true });
  await overflow.click();
  const tools = page.getByRole('menuitem', { name: 'Tools (0)', exact: true });
  await expect(tools.locator('svg')).toBeVisible();
  await tools.click();
  const tabs = page.getByRole('tablist', { name: 'Beschikbaarheid van providers' });
  const selected = tabs.getByRole('tab', { name: 'Tools (0)', exact: true });
  await expect(selected).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: 'Tools (0)', exact: true })).toBeVisible();
  expect(await page.getByRole('main').evaluate(main => main.scrollWidth <= main.clientWidth)).toBe(true);
});

test('provider details show only that provider’s read-only model cards and keep tabs usable on narrow screens', async ({ page }) => {
  const listing = Promise.withResolvers<void>();
  await page.route('**/gateway/v1/models', async route => {
    await listing.promise;
    await route.fulfill({ json: { data: [
      { id: 'openai/chat', type: 'language' }, { id: 'openai/live', type: 'language', tags: ['realtime'] },
      { id: 'openai/picture', type: 'image' }, { id: 'openai/voice', type: 'speech' },
      { id: 'openai/vector', type: 'embedding' }, { id: 'openai/misc', type: 'new-modality' },
      { id: 'anthropic/unrelated', type: 'transcription' },
    ] } });
  });
  await page.goto('/providers');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await page.getByRole('searchbox', { name: 'Search providers' }).fill('OpenAI');
  const details = page.getByRole('button', { name: 'Details: OpenAI' });
  await details.click();
  const dialog = page.getByRole('dialog', { name: 'OpenAI', exact: true });
  const tabs = dialog.getByRole('tablist', { name: 'Provider details' });
  await expect(dialog.getByRole('status')).toHaveText('Loading models…');
  await expect(tabs.getByRole('tab')).toHaveText(['General']);
  listing.resolve();
  const language = tabs.getByRole('tab', { name: 'Language (2)', exact: true });
  await expect(language).toBeVisible();
  await expect(tabs.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByText(/transcription|unrelated/i)).toHaveCount(0);
  await language.click();
  const models = dialog.getByRole('tabpanel', { name: 'Language (2)', exact: true });
  await expect(models.getByRole('article')).toHaveCount(2);
  await expect(models.getByRole('button')).toHaveCount(0);
  await expect(models.getByRole('link')).toHaveCount(0);
  const realtime = tabs.getByRole('tab', { name: 'Realtime (1)', exact: true });
  await realtime.click();
  await expect(dialog.getByRole('tabpanel', { name: 'Realtime (1)', exact: true }).getByRole('article')).toContainText('openai/live');

  await page.setViewportSize({ width: 390, height: 720 });
  await realtime.press('End');
  const other = dialog.getByRole('tabpanel', { name: 'Other (1)', exact: true });
  await expect(tabs.getByRole('tab', { name: 'Other (1)', exact: true })).toBeFocused();
  await expect(other.getByRole('article')).toContainText('openai/misc');
  expect(await other.evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await details.click();
  await expect(dialog.getByRole('tabpanel', { name: 'General', exact: true })).toBeVisible();
});

test('BYOK Enabled providers follow the model catalog, not just saved keys', async ({ page }) => {
  await page.route('**/gateway/v1/models', async route => {
    const openAI = await route.request().headerValue('x-openai-key');
    const anthropic = await route.request().headerValue('x-anthropic-key');
    expect(anthropic).toBe('anthropic-fixture-key');
    await route.fulfill({ json: { data: openAI === fakeKey ? [
      { id: model, type: 'language' }, { id: 'openai/test-embedding', type: 'embedding' },
    ] : [] } });
  });
  await page.goto('/providers');
  const tabs = page.getByRole('tablist', { name: 'Provider availability' });
  const all = tabs.getByRole('tab', { name: /^All \(/ });
  const enabled = tabs.getByRole('tab', { name: /^Enabled \(/ });
  const panel = page.getByRole('tabpanel', { name: /^Enabled \(/ });
  await enabled.click();
  await showSettings(page); await addKey(page, 'Anthropic', 'anthropic-fixture-key'); await closeSettings(page);
  await expect(panel.getByRole('status')).toHaveText('No providers have available models.');
  await expect(enabled).toHaveAccessibleName('Enabled (0)');

  await all.click();
  await showSettings(page); await addKey(page); await closeSettings(page);
  await expect(enabled).toHaveAccessibleName('Enabled (1)');
  await expect(all).toHaveAttribute('aria-selected', 'true');
  await enabled.click();
  await expect(panel.getByRole('article')).toHaveCount(1);
  await expect(panel.getByRole('heading', { name: 'OpenAI', exact: true })).toBeVisible();
  const country = page.getByLabel('Country of origin');
  await country.selectOption('FR');
  await expect(panel.getByRole('status')).toHaveText('No providers match these filters.');
  await expect(enabled).toHaveAccessibleName('Enabled (0)');
  await country.selectOption('US');
  await page.getByLabel('AI region', { exact: true }).selectOption('World');
  await expect(enabled).toHaveAccessibleName('Enabled (1)');
  const search = page.getByRole('searchbox', { name: 'Search providers' });
  await search.fill('Anthropic');
  await expect(panel.getByRole('status')).toHaveText('No providers match these filters.');
  await expect(enabled).toHaveAccessibleName('Enabled (0)');
  await all.click();
  await expect(search).toHaveValue('Anthropic');
  await expect(page.getByRole('tabpanel', { name: /^All \(/ }).getByRole('heading', { name: 'Anthropic', exact: true })).toBeVisible();
});

test('Entra Enabled providers use models returned by the signed-in gateway', async ({ page }) => {
  const site = 'http://localhost:15174';
  await page.route(`${site}/src/auth.ts`, route => route.fulfill({ contentType: 'application/javascript', body: `
    export const readMcpScopes = () => undefined;
    export async function createEntraAuth() {
      const account = { homeAccountId: 'provider-fixture', environment: 'test', tenantId: 'test', username: 'test@example.test' };
      return { getAccount: () => account, headers: () => ({ Authorization: 'Bearer fixture-entra' }),
        signIn: async () => account, signOut: async () => {} };
    }` }));
  await page.route('**/gateway/v1/models', async route => {
    expect(await route.request().headerValue('authorization')).toBe('Bearer fixture-entra');
    expect(await route.request().headerValue('x-mistral-key')).toBeNull();
    await route.fulfill({ json: { data: [{ id: 'mistral/test-embedding', type: 'embedding' }] } });
  });
  await page.goto(`${site}/providers`);
  await page.getByRole('tablist', { name: 'Provider availability' }).getByRole('tab', { name: 'Enabled (1)', exact: true }).click();
  const panel = page.getByRole('tabpanel', { name: 'Enabled (1)', exact: true });
  await expect(panel.getByRole('heading', { name: 'Mistral', exact: true })).toBeVisible();
  await expect(panel.getByRole('article')).toHaveCount(1);
});

test('the desktop rail stays in place and its avatar opens Settings from the keyboard', async ({ page }) => {
  await page.goto('/');
  const rail = page.getByRole('navigation', { name: 'Chat navigation' });
  const toggle = rail.getByRole('button', { name: 'Toggle navigation' });
  const avatar = rail.getByRole('button', { name: 'Account menu' });
  const panel = page.getByRole('complementary', { name: 'Chat history' });
  await expect(avatar).toHaveText('BY');
  await expect(panel).toBeHidden();
  const railPosition = await rail.boundingBox();
  const avatarPosition = await avatar.boundingBox();
  expect(avatarPosition!.y).toBeGreaterThan(railPosition!.height - 50);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  expect(await rail.boundingBox()).toEqual(railPosition);
  expect(await avatar.boundingBox()).toEqual(avatarPosition);
  expect((await panel.boundingBox())!.x).toBe(railPosition!.x + railPosition!.width);
  await avatar.press('ArrowDown');
  const settings = page.getByRole('menuitem', { name: 'Settings' });
  await expect(settings).toBeFocused();
  await expect(page.getByRole('menuitem', { name: 'Log out' })).toHaveCount(0);
  await settings.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await closeSettings(page);
  await expect(avatar).toBeFocused();
  await toggle.click();
  await expect(panel).toBeHidden();
  await expect(rail).toBeVisible();
});

test('compact badges, logo fallback, copy, pinned history and conversation replay survive reload', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockModels(page);
  const bodies: { model: string; messages: { id: string; role: string; parts: unknown[]; metadata?: unknown }[] }[] = [];
  const timestamp = new Date(Date.now() - 125_000).toISOString();
  const metadata = { model, timestamp, usage: { promptTokens: 12, completionTokens: 6, totalTokens: 18 },
    providerMetadata: { gateway: { cost: 0, ttft: 1.25, tps: 20 } } };
  await page.route('**/gateway/api/chat', async (route) => {
    bodies.push(route.request().postDataJSON());
    const events = [
      { type: 'start', messageId: `persistent-reply-${bodies.length}` },
      { type: 'reasoning-start', id: 'r' },
      { type: 'reasoning-delta', id: 'r', delta: 'Not part of the copied reply' },
      { type: 'reasoning-end', id: 'r' },
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: bodies.length === 1 ? '**Saved answer**' : '**New searchable answer**' },
      { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: 'stop', messageMetadata: { ...metadata, model: bodies.length === 1 ? model : 'unbranded/model' } },
    ];
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto('/');
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  await enableChatMetrics(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Persistent first question'); await composer.press('Enter');
  const reply = page.getByRole('article', { name: 'Assistant' });
  const user = page.getByRole('article', { name: 'You', exact: true });
  const logo = reply.locator('.chat-provider-logo');
  await expect(user).toHaveText('Just nowPersistent first question');
  const sentAt = await user.locator('time').getAttribute('datetime');
  expect(sentAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  await expect(reply.locator('time')).toHaveAttribute('datetime', timestamp);
  await expect(reply.locator('time')).toHaveText('2 minutes ago');
  await expect(logo).toBeVisible();
  await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(reply.locator('.chat-speaker')).toHaveText('gpt-4.1-mini');
  await expect(reply.locator('.chat-ai-badge')).toHaveText('Generated by AI');
  await expect(reply.locator('.chat-ai-badge svg')).toBeVisible();
  await expect(reply.locator('.chat-message-actions .chat-badge')).toHaveCount(4);
  await expect(reply.getByRole('img', { name: /^Total tokens: 18 \(12 input · 6 output\)$/ })).toHaveText('18');
  const timing = reply.getByRole('img', { name: /^Time to first token:/ });
  await expect(timing).toHaveText('1.25 s');
  await timing.hover();
  await expect(page.getByRole('tooltip', { name: 'Time to first token', exact: true })).toBeVisible();
  await expect(reply.getByRole('img', { name: /^Tokens per second:/ })).toHaveText('20 tok/s');
  await expect(reply.getByRole('img', { name: /^Estimated cost:/ })).toHaveText('0.00');
  const copy = reply.getByRole('button', { name: 'Copy assistant message' });
  await expect(copy).toHaveText('');
  await copy.click();
  await expect(reply.getByText('Copied', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('**Saved answer**');

  const toggle = page.getByRole('button', { name: 'Toggle navigation' });
  const title = 'Persistent first question';
  const recent = page.getByRole('list', { name: 'Recent', exact: true });
  const pinned = page.getByRole('list', { name: 'Pinned', exact: true });
  const conversation = page.getByRole('button', { name: title, exact: true });
  const pin = page.getByRole('button', { name: `Pin ${title}`, exact: true });
  const more = page.getByRole('button', { name: `More actions for ${title}`, exact: true });
  await toggle.click();
  await expect(recent.getByRole('button', { name: title, exact: true })).toBeVisible();
  await expect(more.locator('..')).toHaveCSS('opacity', '0');
  await conversation.hover();
  await expect(more.locator('..')).toHaveCSS('opacity', '1');
  await pin.click();
  await expect(pinned.getByRole('button', { name: title, exact: true })).toBeVisible();

  // Wait for the assistant turn and pin to reach the same IndexedDB record before reload.
  const saved = (replyId: string) => page.evaluate((id) => new Promise<boolean | undefined>((resolve, reject) => {
    const request = indexedDB.open('streaik-conversations', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const data = request.result.transaction('conversations').objectStore('conversations').getAll();
      data.onsuccess = () => {
        resolve(data.result.find(item => item.messages.some((message: { id: string }) => message.id === id))?.metadata?.pinned);
        request.result.close();
      };
    };
  }), replyId);
  await expect.poll(() => saved('persistent-reply-1')).toBe(true);
  // Conversations in a different account or gateway must never appear in this transcript or list.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('streaik-conversations', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('conversations', 'readwrite');
      const conversations = tx.objectStore('conversations');
      const keys = conversations.getAllKeys();
      keys.onsuccess = () => {
        const [scope] = keys.result[0] as [string, string];
        const [gateway, profile] = JSON.parse(scope) as [string, string];
        const conversation = { id: 'foreign', metadata: { updatedAt: '9999-01-01T00:00:00Z' }, messages: [
          { id: 'foreign-user', role: 'user', parts: [{ type: 'text', text: 'Foreign conversation' }] },
        ] };
        conversations.put(conversation, [JSON.stringify([gateway, 'another-profile']), conversation.id]);
        conversations.put(conversation, [JSON.stringify(['https://another-gateway.example/api/chat', profile]), conversation.id]);
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
  await page.reload();
  await expect(reply.getByText('Saved answer')).toBeVisible();
  await expect(timing).toHaveText('1.25 s');
  await expect(user.locator('time')).toHaveAttribute('datetime', sentAt!);
  await expect(reply.locator('time')).toHaveAttribute('datetime', timestamp);
  await toggle.click();
  await expect(pinned.getByRole('button', { name: title, exact: true })).toBeVisible();
  const openHistorySearch = page.getByRole('button', { name: 'Search chats', exact: true });
  const historySearch = page.getByRole('dialog', { name: 'Search chats' });
  const historyQuery = historySearch.getByRole('searchbox');
  await openHistorySearch.click();
  await historyQuery.fill('Saved answer');
  await expect(historySearch.getByRole('button', { name: title, exact: true })).toHaveAccessibleDescription(/Saved answer/);
  await historyQuery.press('Escape');
  await expect(openHistorySearch).toBeFocused();
  await showSettings(page); await addKey(page); await closeSettings(page);
  await composer.fill('Follow up after reload'); await composer.press('Enter');
  await expect(page.getByText('unbranded/model', { exact: true })).toBeVisible();
  expect(bodies[1]?.messages.find(({ id }: { id: string }) => id === 'persistent-reply-1')).toMatchObject({ role: 'assistant', metadata,
    parts: expect.arrayContaining([expect.objectContaining({ type: 'reasoning' }), expect.objectContaining({ type: 'text' })]) });
  await expect.poll(() => saved('persistent-reply-2')).toBe(true);
  await openHistorySearch.click();
  await historyQuery.fill('searchable answer');
  await expect(historySearch.getByRole('button', { name: title, exact: true })).toHaveAccessibleDescription(/New searchable answer/);
  await historySearch.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Foreign conversation', exact: true })).toHaveCount(0);
  await conversation.focus();
  await expect(more.locator('..')).toHaveCSS('opacity', '1');
  await more.press('ArrowDown');
  const unpin = page.getByRole('menuitem', { name: 'Unpin' });
  await expect(unpin).toBeFocused();
  await unpin.press('Enter');
  await expect(recent.getByRole('button', { name: title, exact: true })).toBeVisible();
  await expect(pin).toBeFocused();
  await expect.poll(() => saved('persistent-reply-2')).toBe(false);
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(reply).toHaveCount(0);
  await conversation.click();
  await expect(reply).toHaveCount(2);
  await conversation.hover();
  await more.click();
  await expect(page.getByRole('menuitem', { name: 'Pin', exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(reply).toHaveCount(0);
});

test('BYOK can chat through OpenRouter without sending another provider key', async ({ page }) => {
  const routerModel = 'openrouter/vendor/model:free';
  const routerKey = 'test-openrouter-key';
  await page.route('**/gateway/v1/models', async (route) => {
    const heardRouterKey = await route.request().headerValue('x-openrouter-key');
    if (heardRouterKey) expect(heardRouterKey).toBe(routerKey);
    await route.fulfill({ json: { data: [{ id: model }, ...(heardRouterKey ? [{ id: routerModel, type: 'language' }] : [])] } });
  });
  await page.route('**/gateway/api/chat', async (route) => {
    expect(await route.request().headerValue('x-openrouter-key')).toBe(routerKey);
    expect(await route.request().headerValue('x-openai-key')).toBeNull();
    expect(await route.request().headerValue('authorization')).toBeNull();
    expect(route.request().postDataJSON()).toMatchObject({ model: routerModel });
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse('OpenRouter answer', 1, routerModel) });
  });
  await page.goto('/');
  await showSettings(page);
  await addKey(page);
  await addKey(page, 'OpenRouter', routerKey);
  await closeSettings(page);
  await modelPicker(page).click();
  await page.getByRole('option', { name: /vendor\/model:free/ }).click();
  await page.keyboard.press('Escape');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Answer through OpenRouter');
  await composer.press('Enter');
  await expect(page.getByText('OpenRouter answer', { exact: true })).toBeVisible();
});

test('mobile chat: two turns, theme icon switching, draft continuity, and new chat', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockModels(page);
  const bodies: unknown[] = [];
  await page.route('**/gateway/api/chat', async (route) => {
    expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
    expect(await route.request().headerValue('authorization')).toBeNull();
    bodies.push(route.request().postDataJSON());
    await route.fulfill({
      headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse(bodies.length === 1 ? '**First answer**' : 'Second answer', bodies.length),
    });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome', exact: true })).toBeVisible();
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  await modelPicker(page).click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Escape');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeDisabled();
  await expect(send).toHaveText('');
  await expect(send.locator('svg.lucide-arrow-up')).toBeVisible();
  await composer.fill('First question'); await send.click();
  await expect(page.getByText('First answer', { exact: true })).toBeVisible();
  await composer.fill('Second question');
  const sidebar = page.getByRole('button', { name: 'Toggle navigation' });
  const copy = page.getByRole('button', { name: 'Copy assistant message' });
  for (const theme of ['bootstrap', 'html', 'fluent', 'shadcn', 'fluent']) {
    const dialog = await showSettings(page);
    await selectOptionByName(page, dialog.getByRole('combobox', { name: 'Color mode', exact: true }), 'Dark');
    await dialog.getByRole('tab', { name: 'Theme', exact: true }).click();
    await selectTheme(page, dialog.getByRole('combobox', { name: 'Theme', exact: true }), theme);
    await closeSettings(page);
    const root = page.locator('.streaik-theme');
    await expect(root).toHaveAttribute('data-theme', theme);
    await expect(root).toHaveAttribute('data-scheme', 'dark');
    if (theme === 'bootstrap') {
      await expect(root).toHaveAttribute('data-bs-theme', 'dark');
      await expect(composer).toHaveClass(/\bform-control\b/);
      await expect(send).toHaveClass(/\bbtn-primary\b/);
    } else {
      await expect(root).not.toHaveAttribute('data-bs-theme', /./);
      await expect(root).toHaveCSS('--bs-body-bg', '');
      await expect(composer).not.toHaveClass(/\bform-control\b/);
    }
    await expect(composer).toHaveValue('Second question');
    await expect(page.getByText('First answer', { exact: true })).toBeVisible();
    for (const control of [sidebar, send, copy]) {
      const icon = control.locator('svg.chat-icon');
      await expect(icon).toBeVisible();
      await expect(icon).toHaveAttribute('aria-hidden', 'true');
      await expect(icon).toHaveAttribute('focusable', 'false');
      if (theme === 'fluent') await expect(icon).not.toHaveClass(/\blucide\b/);
      else await expect(icon).toHaveClass(/\blucide\b/);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
  await composer.press('Enter');
  await expect(page.getByText('Second answer', { exact: true })).toBeVisible();
  expect(bodies[1]).toMatchObject({ model, messages: [
    { role: 'system', parts: expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('systemInformation') }),
      expect.objectContaining({ text: expect.stringContaining('preferredLanguage') }),
    ]) },
    { role: 'user', parts: [{ text: 'First question' }] },
    { role: 'assistant', parts: [{ text: '**First answer**' }], metadata: { model } },
    { role: 'user', parts: [{ text: 'Second question' }] },
  ] });
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome', exact: true })).toBeVisible();
  await expect(page.getByText('Second answer', { exact: true })).toHaveCount(0);
});

test.describe('touch navigation', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('history overlays chat, and row actions work without hover', async ({ page }) => {
    await mockModels(page);
    await page.route('**/gateway/api/chat', (route) => route.fulfill({
      headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
      body: sse('Touch reply', 1),
    }));
    await page.goto('/');
    await showSettings(page); await addKey(page); await closeSettings(page);
    await chooseChatModel(page);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Touch question');
    await page.getByRole('button', { name: 'Send', exact: true }).tap();
    await expect(page.getByText('Touch reply')).toBeVisible();
    const chatPosition = await page.getByRole('main').boundingBox();
    await page.getByRole('button', { name: 'Toggle navigation' }).tap();
    expect(await page.getByRole('main').boundingBox()).toEqual(chatPosition);
    const more = page.getByRole('button', { name: 'More actions for Touch question' });
    await expect(more.locator('..')).toHaveCSS('opacity', '1');
    await more.tap();
    await page.getByRole('menuitem', { name: 'Pin', exact: true }).tap();
    await expect(page.getByRole('list', { name: 'Pinned' }).getByRole('button', { name: 'Touch question', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Unpin Touch question' }).tap();
    await expect(page.getByRole('list', { name: 'Recent' }).getByRole('button', { name: 'Touch question', exact: true })).toBeVisible();
  });
});

test('errors are recoverable and Stop aborts the in-flight request', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (String(input).endsWith('/gateway/api/chat')) init?.signal?.addEventListener('abort', () => {
        document.documentElement.dataset.chatAborted = 'true';
      }, { once: true });
      return original(input, init);
    };
  });
  await mockModels(page);
  let count = 0;
  await page.route('**/gateway/api/chat', async (route) => {
    if (++count === 1) await route.fulfill({ status: 429, body: 'private-upstream-details' });
    // The retry stays pending until the browser aborts it.
  });
  await page.goto('/'); await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Will retry'); await composer.press('Enter');
  await expect(page.getByRole('alert')).toContainText('rate-limited');
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(() => count).toBe(2);
  const dialog = await showSettings(page, 'Theme');
  await selectTheme(page, dialog.getByRole('combobox', { name: 'Theme', exact: true }), 'html');
  await closeSettings(page);
  await expect.poll(() => count).toBe(2);
  await expect(page.locator('html')).not.toHaveAttribute('data-chat-aborted', 'true');
  const stop = page.getByRole('button', { name: 'Stop', exact: true });
  await expect(stop).toHaveText('');
  await expect(stop).toHaveAttribute('title', 'Stop');
  await expect(stop.locator('svg.lucide-square')).toBeVisible();
  await stop.click();
  await expect(page.locator('html')).toHaveAttribute('data-chat-aborted', 'true');
  await expect(page.getByRole('button', { name: /Send/ })).toBeVisible();
  await expect(page.getByText('private-upstream-details')).toHaveCount(0);
});

test('Stop cancels a gateway rate-limit wait without resending the turn', async ({ page }) => {
  await mockModels(page);
  let calls = 0;
  await page.route('**/gateway/api/chat', async route => {
    calls++;
    await route.fulfill({ status: 429, headers: { 'x-should-retry': 'true', 'retry-after': '30' }, json: { error: { message: 'Rate-limited.' } } });
  });
  await page.goto('/'); await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('A rate-limited turn'); await composer.press('Enter');
  const waiting = page.getByText('Rate limited. Retrying shortly…', { exact: true });
  await expect(waiting).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(waiting).toBeHidden();
  await expect(page.getByRole('button', { name: /Send/ })).toBeVisible();
  expect(calls).toBe(1);
});

test('settings uses an accessible vertical tab rail with an icon-only mobile layout', async ({ page }) => {
  await page.goto('/');
  const dialog = await showSettings(page);
  const tablist = dialog.getByRole('tablist', { name: 'Settings sections' });
  const general = tablist.getByRole('tab', { name: 'General', exact: true });
  const theme = tablist.getByRole('tab', { name: 'Theme', exact: true });
  const apiKeys = tablist.getByRole('tab', { name: 'API keys', exact: true });
  const agents = tablist.getByRole('tab', { name: 'Agents', exact: true });
  const attachments = tablist.getByRole('tab', { name: 'Attachments', exact: true });
  await expect(tablist).toHaveAttribute('aria-orientation', 'vertical');
  await expect(general.locator('span')).toBeVisible();
  await expect(general).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByRole('tabpanel')).toHaveCount(1);
  const generalPanel = dialog.getByRole('tabpanel', { name: 'General' });
  await expect(generalPanel.getByLabel('Language', { exact: true })).toBeVisible();
  await expect(generalPanel.getByLabel('Color mode', { exact: true }).getByRole('option')).toHaveText(['System', 'Light', 'Dark']);
  await expect(generalPanel.getByRole('combobox', { name: 'Theme', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Refresh models', exact: true })).toHaveCount(0);
  await general.focus();
  await page.keyboard.press('ArrowDown');
  await expect(theme).toBeFocused();
  await expect(theme).toHaveAttribute('aria-selected', 'true');
  const themePanel = dialog.getByRole('tabpanel', { name: 'Theme' });
  await expect(themePanel.getByRole('combobox', { name: 'Theme', exact: true })).toBeVisible();
  await expect(themePanel.getByRole('group', { name: 'shadcn settings', exact: true })).toBeVisible();
  await expect(themePanel.getByLabel('Color mode', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Refresh models', exact: true })).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(apiKeys).toBeFocused();
  await expect(apiKeys).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('tabpanel', { name: 'API keys' })).toBeFocused();
  await apiKeys.press('End');
  await expect(attachments).toBeFocused();
  await expect(dialog.getByRole('tabpanel', { name: 'Attachments' }).getByRole('switch', { name: 'Convert to text' })).toHaveCount(0);
  await attachments.press('ArrowUp');
  await expect(agents).toBeFocused();
  await expect(dialog.getByRole('tabpanel', { name: 'Agents' }).getByLabel('Welcome message', { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 360, height: 640 });
  await expect(general.locator('span')).toBeHidden();
  await expect(attachments.locator('svg')).toBeVisible();
  const [first, last] = await Promise.all([general.boundingBox(), attachments.boundingBox()]);
  expect(first?.x).toBe(last?.x);
  expect(first?.y).toBeLessThan(last!.y);
  await page.keyboard.press('Home');
  await expect(general).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(attachments).toBeFocused();
  const attachmentsHint = dialog.getByRole('tooltip', { name: 'Attachments', exact: true });
  await expect(attachmentsHint).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(attachmentsHint).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Account menu', exact: true })).toBeFocused();
  await showSettings(page);
  await expect(generalPanel).toBeVisible();
});

test('BYOK opens API keys directly from the icon-only header action when a key is needed', async ({ page }) => {
  await mockModels(page);
  await page.goto('/');
  const toolbar = page.locator('.chat-toolbar');
  const action = toolbar.getByRole('button', { name: 'Add provider key', exact: true });
  const oldPrompt = page.getByText('Add a provider key in Settings to start chatting.', { exact: true });
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const apiKeys = settings.getByRole('tab', { name: 'API keys', exact: true });
  const panel = settings.getByRole('tabpanel', { name: 'API keys', exact: true });

  async function checkHeaderAction(afterFavorites: boolean) {
    await expect(action).toBeVisible();
    await expect(action).toHaveText('');
    await expect(action.locator('svg')).toBeVisible();
    await expect(oldPrompt).toHaveCount(0);
    if (afterFavorites) {
      await expect(modelPicker(page)).toBeDisabled();
      const favorites = toolbar.getByRole('button', { name: 'Manage model favorites', exact: true });
      await expect(favorites).toBeVisible();
      const bounds = (await favorites.boundingBox())!;
      expect((await action.boundingBox())!.x).toBeGreaterThanOrEqual(bounds.x + bounds.width);
    } else {
      expect((await action.boundingBox())!.x - (await toolbar.boundingBox())!.x).toBeLessThan(16);
    }
  }

  await checkHeaderAction(true);
  await action.hover();
  await expect(page.getByRole('tooltip', { name: 'Add provider key', exact: true })).toBeVisible();
  await action.press('Enter');
  await expect(apiKeys).toHaveAttribute('aria-selected', 'true');
  await expect(panel).toBeVisible();
  await closeSettings(page);
  await expect(action).toBeFocused();

  for (const name of ['Images', 'Videos', 'Speech', 'Transcriptions']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await checkHeaderAction(true);
  }
  await openCatalog(page, 'Models');
  await expect(page.getByRole('heading', { name: 'Models', exact: true })).toBeVisible();
  await checkHeaderAction(false);
  await action.click();
  await expect(panel).toBeVisible();
  await addKey(page);
  await closeSettings(page);
  await expect(action).toHaveCount(0);

  await showSettings(page, 'API keys');
  await panel.getByRole('button', { name: 'Remove OpenAI key', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Provider key removed.');
  await closeSettings(page);
  await checkHeaderAction(false);
});

test('BYOK endpoint fields are required, persisted with the key, and sent on discovery', async ({ page }) => {
  const calls: [string | null, string | null][] = [];
  await page.route('**/gateway/v1/models', async route => {
    calls.push([await route.request().headerValue('x-cloudflare-key'), await route.request().headerValue('x-cloudflare-accountid')]);
    await route.fulfill({ json: { data: [] } });
  });
  await page.goto('/');
  const dialog = await showSettings(page);
  await dialog.getByRole('tab', { name: 'API keys', exact: true }).click();
  const panel = dialog.getByRole('tabpanel', { name: 'API keys', exact: true });
  await panel.getByRole('button', { name: 'Add API key', exact: true }).click();
  await selectKeyProvider(panel, 'Cloudflare');
  const account = panel.getByLabel('Account ID', { exact: true });
  const key = panel.getByLabel('API key', { exact: true });
  await expect(account).toHaveAttribute('required', '');
  await key.fill('fixture-token');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(account).toBeVisible();
  expect(calls).toEqual([]);
  const accountId = '0123456789abcdef0123456789abcdef';
  await account.fill(accountId);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => calls.at(-1)).toEqual(['fixture-token', accountId]);
  await panel.getByRole('button', { name: 'Replace Cloudflare key', exact: true }).click();
  await expect(account).toHaveValue(accountId);
  await expect(panel.getByLabel('Cloudflare API key', { exact: true })).toHaveValue('');
});

test('API keys lists only configured providers and opens one empty editor at a time', async ({ page }) => {
  const requests: (string | null)[] = [];
  await page.route('**/gateway/v1/models', async (route) => {
    requests.push(await route.request().headerValue('x-openai-key'));
    await route.fulfill({ json: { data: [{ id: model }] } });
  });
  await page.goto('/');
  const dialog = await showSettings(page);
  const tab = dialog.getByRole('tab', { name: 'API keys' });
  const panel = dialog.getByRole('tabpanel', { name: 'API keys' });
  const list = panel.getByRole('list', { name: 'Configured providers' });
  const add = panel.getByRole('button', { name: 'Add API key', exact: true });
  const picker = panel.getByRole('button', { name: 'Provider', exact: true });
  const openAiOption = panel.getByRole('option', { name: 'OpenAI', exact: true });
  const input = panel.getByLabel('API key', { exact: true });
  await tab.click();
  const header = panel.locator('header').filter({ has: page.getByRole('heading', { name: 'Provider API keys', exact: true }) });
  await expect(header.getByRole('button', { name: 'Add API key', exact: true })).toHaveText('');
  await expect(add.locator('svg')).toBeVisible();
  await expect(list).toHaveCount(0);
  await expect(panel.getByText(/No API keys added yet/)).toHaveCount(0);
  await expect(panel.locator('input[type="password"]')).toHaveCount(0);
  await add.click();
  await expect(picker).toBeFocused();
  await selectKeyProvider(panel, 'OpenAI');
  await expect(input).toBeFocused();
  await input.fill('discard-this-draft');
  await selectKeyProvider(panel, 'Anthropic');
  await expect(input).toHaveValue('');
  await dialog.getByRole('tab', { name: 'Agents' }).click();
  await tab.click();
  await expect(picker).toHaveCount(0);
  await expect(input).toHaveCount(0);

  await addKey(page);
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list.getByText('OpenAI', { exact: true })).toBeVisible();
  await add.click();
  await picker.click();
  await expect(panel.getByRole('listbox', { name: 'Provider', exact: true })).toBeVisible();
  await expect(openAiOption).toHaveCount(0);
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(add).toBeFocused();
  const replace = list.getByRole('button', { name: 'Replace OpenAI key', exact: true });
  const remove = list.getByRole('button', { name: 'Remove OpenAI key', exact: true });
  for (const action of [replace, remove]) {
    await expect(action).toHaveText('');
    await expect(action.locator('svg')).toBeVisible();
  }
  await replace.click();
  const replacement = panel.getByLabel('OpenAI API key', { exact: true });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await expect(replacement).toBeFocused();
  await expect(replacement).toHaveValue('');
  await expect(remove).toBeDisabled();
  await replacement.fill('not a valid key');
  await save.click();
  await expect(panel.getByRole('status')).toHaveText('Enter a nonempty provider key without spaces.');
  await replacement.fill('test-replacement-key');
  await save.click();
  await expect(replacement).toHaveCount(0);
  await expect.poll(() => requests.at(-1)).toBe('test-replacement-key');
  await remove.click();
  await expect(panel.getByRole('status')).toHaveText('Provider key removed.');
  await expect(list).toHaveCount(0);
  await add.click();
  await picker.click();
  await expect(openAiOption).toBeVisible();
});

test('BYOK searches the alphabetized bundled catalog without a gateway request', async ({ page }) => {
  const gatewayRequests: string[] = [];
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/gateway/')) gatewayRequests.push(pathname);
  });
  const modelKeys: Record<string, string>[] = [];
  await page.route('**/gateway/v1/models', async (route) => {
    modelKeys.push(await route.request().allHeaders());
    await route.fulfill({ json: { data: [] } });
  });
  await page.goto('/');
  const dialog = await showSettings(page);
  await dialog.getByRole('tab', { name: 'API keys', exact: true }).click();
  const panel = dialog.getByRole('tabpanel', { name: 'API keys', exact: true });
  await panel.getByRole('button', { name: 'Add API key', exact: true }).click();
  await panel.getByRole('button', { name: 'Provider', exact: true }).click();
  const options = panel.getByRole('listbox', { name: 'Provider', exact: true }).getByRole('option');
  const search = panel.getByRole('combobox', { name: 'Search providers', exact: true });
  await expect(search).toBeFocused();
  const labels = await options.allTextContents();
  expect(labels.length).toBeGreaterThan(12);
  expect(labels).toEqual([...labels].sort(new Intl.Collator('en-US', { sensitivity: 'base' }).compare));
  expect(labels.filter(label => label === 'SpaceXSI')).toHaveLength(1);
  expect(labels).not.toContain('Echo');
  await search.fill('not-a-provider');
  await expect(panel.getByText('No matching providers.')).toBeVisible();
  await search.fill('misTRAL');
  await expect(options).toHaveText(['Mistral']);
  await search.press('Enter');
  const key = panel.getByLabel('API key', { exact: true });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await expect(key).toBeFocused();
  expect(gatewayRequests).toEqual([]);
  await key.fill('fixture-mistral-key');
  await save.click();
  await expect.poll(() => modelKeys.at(-1)?.['x-mistral-key']).toBe('fixture-mistral-key');

  await panel.getByRole('button', { name: 'Add API key', exact: true }).click();
  await panel.getByRole('button', { name: 'Provider', exact: true }).click();
  await expect(options.filter({ hasText: /^Mistral$/ })).toHaveCount(0);
  await search.fill('spacexsi');
  await options.filter({ hasText: /^SpaceXSI$/ }).click();
  await key.fill('fixture-spacexsi-key');
  await save.click();
  await expect.poll(() => modelKeys.at(-1)?.['x-spacexsi-key']).toBe('fixture-spacexsi-key');
  expect(modelKeys.at(-1)?.['x-xai-key']).toBeUndefined();
  expect(modelKeys.at(-1)?.['x-spacexai-key']).toBeUndefined();
});

test('the BYOK vault protects keys but leaves saved content visible when locked', async ({ page, baseURL }) => {
  await mockModels(page);
  let replies = 0;
  await page.route('**/gateway/api/chat', async route => {
    expect(await route.request().headerValue('x-openai-key')).toBe(fakeKey);
    const reply = ++replies;
    await route.fulfill({ headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }, body: sse(`Vault reply ${reply}`, reply) });
  });
  const endpoint = new URL('/vault-mcp-fixture', baseURL).href;
  await page.route(endpoint, route => route.abort());
  await page.goto('/');
  const unlock = page.getByRole('dialog', { name: 'Unlock', exact: true });
  await expect(unlock).toHaveCount(0);
  await showSettings(page); await addKey(page);
  const storage = () => page.evaluate(() => JSON.stringify(localStorage));
  expect(await storage()).not.toContain(fakeKey);
  expect(await storage()).not.toContain('streaik.byok.vault');
  const vault = page.getByRole('region', { name: 'Vault', exact: true });
  await expect(vault.getByText('Session only', { exact: true })).toHaveCount(0);
  await expect(vault.getByLabel('Password', { exact: true })).toHaveCount(0);
  await vault.getByRole('button', { name: 'Enable', exact: true }).click();
  await vault.getByLabel('Password', { exact: true }).fill(passphrase);
  await vault.getByLabel('Confirm password').fill(passphrase);
  await vault.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(vault.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
  expect(await storage()).toContain('ciphertext');
  expect(await storage()).not.toContain(fakeKey);
  expect(await storage()).not.toContain(passphrase);
  await closeSettings(page);

  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Save this conversation.'); await composer.press('Enter');
  const savedReply = page.getByText('Vault reply 1', { exact: true });
  await expect(savedReply).toBeVisible();
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
  const conversation = page.url();

  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add('vault-notes/SKILL.md', new TextReader('---\nname: vault-notes\ndescription: Organize notes.\n---\n\n# Notes\n'), { useWebWorkers: false });
  const buffer = Buffer.from(await (await zip.close()).arrayBuffer());
  const skillsPage = page.getByRole('button', { name: 'Skills', exact: true });
  await skillsPage.click();
  await page.getByRole('button', { name: 'Add skill', exact: true }).press('Enter');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
  await (await chooser).setFiles({ name: 'vault-notes.zip', mimeType: 'application/zip', buffer });
  const skill = page.getByRole('article', { name: 'vault-notes', exact: true });
  await expect(skill).toBeVisible();

  const contextPage = page.getByRole('button', { name: 'Model Context', exact: true });
  await contextPage.click();
  const addServer = page.getByRole('button', { name: 'Add by URL', exact: true });
  await addServer.click();
  const editor = page.getByRole('dialog', { name: 'Add MCP server', exact: true });
  await editor.getByLabel('Name', { exact: true }).fill('Vault fixture');
  await editor.getByLabel('URL', { exact: true }).fill(endpoint);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  const server = page.getByRole('heading', { name: 'Vault fixture', exact: true });
  await expect(server).toBeVisible();

  // Return through client-side history so the vault is still unlocked before clicking Lock.
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(conversation);
  const apiKeySettings = await showSettings(page, 'API keys');
  const requests: string[] = [];
  const trackRequests = (request: { url(): string }) => {
    const url = request.url();
    if (new URL(url).pathname.startsWith('/gateway/') || url === endpoint) requests.push(url);
  };
  page.on('request', trackRequests);
  const lockVault = vault.getByRole('button', { name: 'Lock vault', exact: true });
  await expect(lockVault).toHaveText('');
  await expect(lockVault.locator('svg')).toBeVisible();
  await lockVault.click();
  const unlockVault = vault.getByRole('button', { name: 'Unlock vault', exact: true });
  await expect(unlockVault).toHaveText('');
  await expect(unlockVault.locator('svg')).toBeVisible();
  await expect(apiKeySettings.getByText('Vault locked.', { exact: true })).toHaveCount(0);
  await closeSettings(page);
  const toolbar = page.locator('.chat-toolbar');
  const unlockAction = toolbar.getByRole('button', { name: 'Unlock vault', exact: true });
  await expect(unlockAction).toBeVisible();
  await expect(unlock).toHaveCount(0);
  await expect(savedReply).toBeVisible();
  await page.reload();
  const unlockInput = unlock.getByLabel('Password', { exact: true });
  await expect(unlock).toBeVisible();
  await expect(unlockInput).toBeFocused();
  await unlockInput.fill('Discard this passphrase');
  await unlock.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(unlock).toHaveCount(0);
  await expect(savedReply).toBeVisible();
  await expect(unlockAction).toBeVisible();
  await expect(modelPicker(page)).toBeDisabled();
  await composer.fill('Do not send while locked');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();

  async function checkHeaderUnlock(afterFavorites: boolean) {
    await expect(unlockAction).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Add provider key', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Unlock vault', exact: true })).toHaveCount(1);
    await expect(unlockAction).toHaveText('');
    await expect(unlockAction.locator('svg')).toBeVisible();
    await expect(page.getByText('Vault locked.', { exact: true })).toBeHidden();
    if (afterFavorites) {
      const favorites = toolbar.getByRole('button', { name: 'Manage model favorites', exact: true });
      await expect(favorites).toBeVisible();
      const bounds = (await favorites.boundingBox())!;
      expect((await unlockAction.boundingBox())!.x).toBeGreaterThanOrEqual(bounds.x + bounds.width);
    } else {
      expect((await unlockAction.boundingBox())!.x - (await toolbar.boundingBox())!.x).toBeLessThan(16);
    }
  }
  await checkHeaderUnlock(true);
  for (const name of ['Images', 'Videos', 'Speech', 'Transcriptions']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await checkHeaderUnlock(true);
    await expect(modelPicker(page)).toBeDisabled();
  }
  await openCatalog(page, 'Models');
  await expect(page.getByRole('heading', { name: 'Models', exact: true })).toBeVisible();
  await checkHeaderUnlock(false);

  await skillsPage.click();
  await expect(skill).toBeVisible();
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(page.getByRole('article', { name: 'ChatAgent', exact: true })).toBeVisible();
  await contextPage.click();
  await expect(server).toBeVisible();
  await checkHeaderUnlock(false);
  // Public MCPs and metadata management are not protected by the credential vault.
  await expect(addServer).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Configure Vault fixture', exact: true })).toBeEnabled();

  await page.goto(conversation);
  await expect(unlockInput).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(unlock).toHaveCount(0);
  const keys = (await showSettings(page, 'API keys')).getByRole('tabpanel', { name: 'API keys', exact: true });
  await expect(keys.getByRole('heading', { name: 'API keys', exact: true })).toBeVisible();
  await expect(keys.getByText('Locked', { exact: true })).toHaveCount(0);
  await expect(keys.getByRole('button', { name: 'Unlock vault', exact: true })).toBeVisible();
  await expect(keys.getByRole('button', { name: 'Add API key', exact: true })).toHaveCount(0);
  await expect(keys.getByRole('list', { name: 'Configured providers' })).toHaveCount(0);
  await closeSettings(page);
  await unlockAction.press('Enter');
  await expect(unlockInput).toHaveValue('');
  await unlockInput.fill('Incorrect passphrase');
  await unlock.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(unlock.getByRole('alert')).toHaveText('Could not unlock the vault. Check your password.');
  await expect(unlockInput).toHaveValue('');
  await expect(unlockInput).toBeFocused();
  page.off('request', trackRequests);
  expect(requests).toEqual([]);
  await unlockInput.fill(passphrase);
  await unlockInput.press('Enter');
  await expect(unlock).toHaveCount(0);
  await expect(unlockAction).toHaveCount(0);
  await chooseChatModel(page);
  await composer.fill('Continue after unlocking.'); await composer.press('Enter');
  await expect(page.getByText('Vault reply 2', { exact: true })).toBeVisible();
  await showSettings(page, 'API keys');
  await expect(keys.getByRole('list', { name: 'Configured providers' })).toContainText('OpenAI');
  const eraseVault = vault.getByRole('button', { name: 'Erase vault', exact: true });
  await expect(eraseVault).toHaveText('');
  await expect(eraseVault.locator('svg')).toBeVisible();
  await eraseVault.click();
  await expect(vault.getByText('This permanently removes all keys saved in this vault.')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm erase vault', exact: true }).click();
  await expect(page.getByText('Encrypted vault erased.')).toBeVisible();
  expect(await storage()).not.toContain('streaik.byok.vault');
  await closeSettings(page);
  await expect(savedReply).toBeVisible();
});

test('Routes preferences require Direct or Gateway even with Agents on, and send through Direct', async ({ page }) => {
  const gatewayRequests: string[] = [];
  let directoryRequests = 0;
  await page.route(url => url.pathname.startsWith('/gateway/') || url.pathname.startsWith('/test-agents/'), route => {
    if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/test-agents/v1/models') {
      directoryRequests++;
      return route.fulfill({ json: { data: [] } });
    }
    gatewayRequests.push(route.request().url());
    return route.abort();
  });
  let directRequests = 0;
  await page.route('https://api.openai.com/v1/**', async route => {
    const request = route.request();
    const headers = { 'access-control-allow-origin': 'http://localhost:15175', 'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.method() === 'GET') return route.fulfill({ headers, json: { data: [{ id: 'gpt-4.1-mini' }] } });
    expect(await request.headerValue('authorization')).toBe(`Bearer ${fakeKey}`);
    expect(request.url()).toBe('https://api.openai.com/v1/chat/completions');
    directRequests++;
    return route.fulfill({ headers: { ...headers, 'content-type': 'text/event-stream' }, body: nativeChatSse('Direct route remained enabled') });
  });
  await page.goto('http://localhost:15175');
  const settings = await showSettings(page, 'Routes');
  const direct = settings.getByRole('switch', { name: 'Direct', exact: true });
  const gateway = settings.getByRole('switch', { name: 'Gateway', exact: true });
  const agents = settings.getByRole('switch', { name: 'Agents', exact: true });
  await expect(direct).toBeChecked();
  await expect(gateway).toBeChecked();
  await expect(agents).toBeChecked();
  await expect(settings.getByRole('textbox', { name: 'Gateway URL' })).toHaveValue('http://localhost:15175/gateway/');
  await expect(settings.getByRole('textbox', { name: 'Agents URL' })).toHaveAttribute('readonly', '');
  await gateway.uncheck();
  await expect(direct).toBeDisabled();
  await expect(agents).toBeChecked();
  await expect(agents).toBeEnabled();
  await agents.uncheck();
  await closeSettings(page);
  await page.reload();
  await showSettings(page, 'Routes');
  await expect(gateway).not.toBeChecked();
  await expect(agents).not.toBeChecked();
  await expect(direct).toBeDisabled();
  await closeSettings(page);
  await openRoute(page);
  await expect(page.getByRole('menuitem', { name: 'Gateway', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitemradio', { name: '/api/chat', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await openRoute(page, 'Direct');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();
  await showSettings(page); await addKey(page); await closeSettings(page);
  await chooseChatModel(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Check the enabled destination'); await composer.press('Enter');
  await expect(page.getByText('Direct route remained enabled', { exact: true })).toBeVisible();
  expect(directRequests).toBe(1);
  await expect.poll(() => directoryRequests).toBeGreaterThan(0);
  expect(gatewayRequests).toEqual([]);
});

test('Entra redirects to Microsoft in the same tab, preserves deep links, and handles cancellation and logout', async ({ page }) => {
  const site = 'http://localhost:15174';
  const target = `${site}/models?source=deep-link#catalog`;
  const tenant = '11111111-1111-1111-1111-111111111111';
  const authority = `https://login.microsoftonline.com/${tenant}`;
  const client = '22222222-2222-2222-2222-222222222222';
  const scope = 'api://33333333-3333-3333-3333-333333333333/access_as_user';
  let redirects = 0;
  let logouts = 0;
  let nonce: string | null = null;
  const requests: string[] = [];
  await page.route('https://login.microsoftonline.com/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/.well-known/openid-configuration')) return route.fulfill({ json: {
      issuer: `${authority}/v2.0`, authorization_endpoint: `${authority}/oauth2/v2.0/authorize`,
      token_endpoint: `${authority}/oauth2/v2.0/token`, end_session_endpoint: `${authority}/oauth2/v2.0/logout`,
    } });
    if (url.pathname.endsWith('/token')) {
      expect(new URLSearchParams(route.request().postData() ?? '').get('code')).toBe('fixture-code');
      const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const claims = base64url({ aud: client, iss: `${authority}/v2.0`, tid: tenant, oid: 'fixture-user', sub: 'fixture-user',
        nonce, name: 'Test User', preferred_username: 'test@example.invalid' });
      return route.fulfill({ json: { token_type: 'Bearer', scope, expires_in: 3600, access_token: 'fixture-access-token',
        id_token: `${base64url({ alg: 'RS256' })}.${claims}.fixture`, client_info: base64url({ uid: 'fixture-user', utid: tenant }) } });
    }
    if (url.pathname.endsWith('/logout')) {
      expect(route.request().frame()).toBe(page.mainFrame());
      expect(url.searchParams.get('post_logout_redirect_uri')).toBe(`${site}/`);
      logouts++;
      return route.fulfill({ status: 302, headers: { location: `${site}/` } });
    }
    expect(url.pathname).toBe(`/${tenant}/oauth2/v2.0/authorize`);
    const callback = new URL('/auth-redirect.html', site);
    const response = (params: Record<string, string>) => {
      callback.hash = new URLSearchParams({ ...params, state: url.searchParams.get('state')! }).toString();
      return callback.href;
    };
    if (url.searchParams.get('prompt') === 'none') {
      // Optional cloud storage has its own scope and may attempt a silent token request.
      expect(route.request().frame()).not.toBe(page.mainFrame());
      return route.fulfill({ status: 302, headers: { location: response({ error: 'interaction_required' }) } });
    }
    expect(route.request().frame()).toBe(page.mainFrame());
    expect(url.searchParams.get('redirect_uri')).toBe(`${site}/auth-redirect.html`);
    expect(url.searchParams.get('scope')?.split(' ')).toContain(scope);
    nonce = url.searchParams.get('nonce');
    redirects++;
    const link = (label: string, params: Record<string, string>) => `<a href="${response(params).replaceAll('&', '&amp;')}">${label}</a>`;
    return route.fulfill({ contentType: 'text/html', body: link('Cancel Microsoft sign-in', { error: 'access_denied' })
      + link('Complete Microsoft sign-in', { code: 'fixture-code' }) });
  });
  await page.route(`${site}/gateway/**`, async route => {
    expect(await route.request().headerValue('authorization')).toBe('Bearer fixture-access-token');
    return route.fulfill({ json: { data: [], servers: [] } });
  });
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/gateway/')) requests.push(path);
  });
  await page.goto(target);
  const cancel = page.getByRole('link', { name: 'Cancel Microsoft sign-in' });
  await expect(cancel).toBeVisible();
  expect(page.context().pages()).toHaveLength(1);
  await cancel.click();
  await expect(page).toHaveURL(target);
  await expect(page.getByRole('alert')).toHaveText('Microsoft sign-in did not complete. Reload the app to try again.');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add provider key', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Account menu' })).toHaveCount(0);
  expect(requests).toEqual([]);
  expect(redirects).toBe(1);
  await page.reload();
  await page.getByRole('link', { name: 'Complete Microsoft sign-in' }).click();
  await expect(page).toHaveURL(target);
  const menu = page.getByRole('button', { name: 'Account menu' });
  await expect(menu).toHaveText('TU');
  await expect.poll(() => requests).toContain('/gateway/v1/models');
  await page.reload();
  await expect(menu).toHaveText('TU');
  expect(redirects).toBe(2);

  await menu.click();
  await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
  await expect(page).toHaveURL(`${site}/`);
  await expect(page.getByRole('status')).toHaveText('You’re signed out. Reload the app to sign in again.');
  expect(logouts).toBe(1);
  expect(redirects).toBe(2);
  await page.reload();
  await expect(cancel).toBeVisible();
  expect(redirects).toBe(3);
});

test('signed-in Entra can chat with Mistral on a gateway route, browse live models, and clear them on logout', async ({ page }) => {
  const mistral = 'mistral/mistral-small-latest';
  // Stub the host auth adapter so this only exercises the UI, without real Microsoft sign-in.
  await page.route((url) => url.port === '15174' && url.pathname === '/src/auth.ts', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `export const readMcpScopes = () => undefined;
    export async function createEntraAuth() {
      const account = { homeAccountId: 'test-account', localAccountId: 'test-local-id', environment: 'test', tenantId: 'test',
        name: 'Taylor Smith', username: 'taylor@login.example.test', idTokenClaims: { email: 'taylor@example.test', oid: 'test-object-id' } };
      return {
        getAccount: () => account,
        headers: () => new Headers({ Authorization: 'Bearer test-entra-token' }),
        signOut: async () => { document.documentElement.dataset.loggedOut = 'true'; },
      };
    }`,
  }));
  await page.route('**/gateway/v1/models', (route) => route.fulfill({ json: { data: [
    { id: model, type: 'language' }, { id: 'openai/gpt-realtime-mini', type: 'audio', tags: ['realtime'] },
    { id: mistral, type: 'language' }, { id: 'mistral/mistral-embed', type: 'embedding' },
  ] } }));
  await page.route('**/gateway/v1/chat/completions', async (route) => {
    expect(await route.request().headerValue('authorization')).toBe('Bearer test-entra-token');
    expect(await route.request().headerValue('x-mistral-key')).toBeNull();
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ model: mistral, stream: true, store: false });
    const userContext = body.messages.find(({ role, content }: { role: string; content: unknown }) =>
      role === 'system' && typeof content === 'string' && content.startsWith('{"preferredLanguage"'));
    expect(JSON.parse(userContext.content)).toEqual({ preferredLanguage: 'en', darkMode: expect.any(Boolean), theme: 'shadcn',
      name: 'Taylor Smith', email: 'taylor@example.test', id: 'test-object-id' });
    await route.fulfill({ contentType: 'text/event-stream', body: nativeChatSse('Entra native reply') });
  });
  await page.goto('http://localhost:15174');
  const settings = await showSettings(page);
  await expect(settings.getByLabel('Storage', { exact: true })).toHaveCount(0);
  await settings.getByRole('tab', { name: 'Account', exact: true }).click();
  await expect(settings.getByText('Provider credentials are managed by the gateway.')).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Sign in again' })).toHaveCount(0);
  await closeSettings(page);
  await chooseModel(page, 'mistral-small-latest');
  await expect(page.getByRole('button', { name: 'Add provider key', exact: true })).toHaveCount(0);
  await modelPicker(page).click();
  await page.getByRole('searchbox', { name: 'Search models', exact: true }).fill('MISTRAL');
  const mistralModels = page.getByRole('group', { name: 'Mistral', exact: true }).getByRole('option');
  await expect(mistralModels).toHaveText(['mistral-small-latest']);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await expect(page.getByRole('menu')).toMatchAriaSnapshot(`
    - menu:
      - /children: equal
      - menuitem "Settings"
      - menuitem "Providers"
      - menuitem "Route"
      - menuitem "Log out"
  `);
  await page.getByRole('menuitem', { name: 'Route', exact: true }).press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'Direct', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitemradio')).toHaveCount(4);
  await expect(page.getByRole('menuitemradio', { name: '/api/chat', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitem', { name: 'Decisions', exact: true }).press('ArrowRight');
  await expect(page.getByRole('menuitemradio', { name: '/v1/decisions', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: '/api/decisions', exact: true }).click();
  await openRoute(page);
  await expect(page.getByRole('menuitemradio', { name: '/api/chat', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: '/v1/chat/completions', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Entra native question'); await composer.press('Enter');
  await expect(page.getByText('Entra native reply', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View context', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Context', exact: true });
  await context.getByRole('tab', { name: 'User', exact: true }).click();
  const user = context.getByRole('tabpanel', { name: 'User', exact: true });
  await expect(user).toContainText('Taylor Smith');
  await expect(user).toContainText('taylor@example.test');
  await expect(user).toContainText('test-object-id');
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
  await openCatalog(page, 'Models');
  await page.getByRole('tab', { name: 'Realtime (1)' }).click();
  await expect(page.getByRole('heading', { name: 'gpt-realtime-mini', exact: true })).toBeVisible();
  const avatar = page.getByRole('button', { name: 'Account menu' });
  await expect(avatar).toHaveText('TS');
  await expect(page.getByRole('button', { name: /sign out|log out/i })).toHaveCount(0);
  await avatar.click();
  await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-logged-out', 'true');
  await expect(page.getByRole('status')).toHaveText('You’re signed out. Reload the app to sign in again.');
  await expect(page.getByRole('heading', { name: 'Models', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);
  await expect(page.getByText('Entra native question', { exact: true })).toHaveCount(0);
});

test('theme settings apply independently, are remembered on reload, and can be reset', async ({ page }) => {
  const fluentModules: string[] = [];
  page.on('request', (request) => {
    if (/\/fluent\.tsx(?:\?|$)|\/deps\/@fluentui/.test(request.url())) fluentModules.push(request.url());
  });
  await page.goto('/');
  const dialog = await showSettings(page, 'Theme');
  const themePanel = dialog.getByRole('tabpanel', { name: 'Theme' });
  const root = page.locator('.streaik-theme');
  const choose = (theme: string) => selectTheme(page, themePanel.getByRole('combobox', { name: 'Theme', exact: true }), theme);
  const palette = themePanel.getByRole('combobox', { name: 'Palette', exact: true });
  const radius = themePanel.getByRole('combobox', { name: 'Corner radius', exact: true });
  const fluentPreset = themePanel.getByLabel('Fluent preset', { exact: true });
  await expect(root).toHaveAttribute('data-theme', 'shadcn');
  await expect(palette).toHaveClass(/ui-dropdown-select/);
  await expect(palette.locator('svg.lucide-chevron-down')).toBeVisible();
  await palette.focus();
  await palette.press('ArrowDown');
  const list = page.getByRole('listbox');
  // Radix mounts the list before it positions the popover and focuses a row.
  await expect(list.getByRole('option', { name: 'Neutral', exact: true })).toBeFocused();
  await expect(list.getByRole('option', { name: 'Neutral', exact: true }).locator('svg.lucide-check')).toBeVisible();
  await page.keyboard.press('End');
  await expect(list.getByRole('option', { name: 'Rose', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(palette).toContainText('Rose');
  await expect(palette).toBeFocused();
  await radius.click();
  await page.getByRole('option', { name: 'Rounded', exact: true }).click();
  await expect(root).toHaveCSS('--radius', '0.9rem');
  await radius.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await expect(radius).toBeFocused();

  await choose('html');
  const textSize = themePanel.getByLabel('Chat text size');
  await textSize.selectOption('larger');
  await expect(root).toHaveCSS('--streaik-chat-text-size', '1.25rem');
  await expect(themePanel.getByRole('group', { name: 'HTML settings' })).toBeVisible();
  expect(fluentModules).toEqual([]);

  await choose('fluent');
  await expect(fluentPreset).toHaveValue('web');
  const webAction = await root.evaluate((node) => getComputedStyle(node).getPropertyValue('--action'));
  await fluentPreset.selectOption('teams');
  await expect(root).not.toHaveCSS('--action', webAction);
  await expect.poll(() => fluentModules.length).toBeGreaterThan(0);

  await choose('shadcn');
  await expect(palette).toContainText('Rose');
  await expect(radius).toContainText('Rounded');
  await themePanel.getByRole('button', { name: 'Reset shadcn settings' }).click();
  await expect(palette).toContainText('Neutral');
  await expect(radius).toContainText('Default');
  await choose('html');
  await expect(textSize).toHaveValue('larger');
  await dialog.getByRole('tab', { name: 'General', exact: true }).click();
  await selectOptionByName(page, dialog.getByRole('combobox', { name: 'Color mode' }), 'Dark');
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'html');
  await expect(root).toHaveAttribute('data-scheme', 'dark');
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCSS('font-size', '20px');
  await showSettings(page, 'Theme');
  await expect(textSize).toHaveValue('larger');
  await choose('fluent');
  await expect(fluentPreset).toHaveValue('teams');
});

test('invalid settings are ignored, retaining any independently valid preference', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('streaik.theme', 'shadcn');
    localStorage.setItem('streaik.color-mode', 'light');
    localStorage.setItem('streaik.theme-settings.v1.shadcn', JSON.stringify({ palette: 'not-a-palette', radius: 'sharp', anotherValue: 'ignored' }));
  });
  await page.goto('/');
  await showSettings(page, 'Theme');
  await expect(page.getByRole('combobox', { name: 'Palette', exact: true })).toContainText('Neutral');
  await expect(page.getByRole('combobox', { name: 'Corner radius', exact: true })).toContainText('Sharp');
});

test('Bootstrap loads on selection and follows explicit and system color modes across reload', async ({ page }) => {
  const bootstrapModules: string[] = [];
  page.on('request', request => {
    if (/\/bootstrap\.(tsx|scss)(?:\?|$)/.test(request.url())) bootstrapModules.push(request.url());
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  const dialog = await showSettings(page, 'Theme');
  const picker = dialog.getByRole('combobox', { name: 'Theme', exact: true });
  const root = page.locator('.streaik-theme');
  const bodyMargin = await page.locator('body').evaluate(body => getComputedStyle(body).margin);
  expect(bootstrapModules).toEqual([]);

  await picker.press('Enter');
  await expect(dialog.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('End');
  await expect(dialog.getByRole('option', { name: 'Bootstrap', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(root).toHaveAttribute('data-bs-theme', 'light');
  await expect(root).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(picker).toBeFocused();
  await expect(dialog.getByRole('group', { name: 'Bootstrap settings' })).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-bs-theme', /./);
  await expect(page.locator('body')).toHaveCSS('margin', bodyMargin);
  await expect(page.locator('body')).toHaveCSS('--bs-body-bg', '');
  expect(bootstrapModules.length).toBeGreaterThan(0);

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-bs-theme', 'dark');
  await expect(root).toHaveCSS('background-color', 'rgb(33, 37, 41)');
  await dialog.getByRole('tab', { name: 'General', exact: true }).click();
  const colorMode = dialog.getByLabel('Color mode', { exact: true });
  await selectOptionByName(page, colorMode, 'Light');
  await expect(root).toHaveAttribute('data-bs-theme', 'light');
  await page.reload();
  await expect(root).toHaveAttribute('data-bs-theme', 'light');
  await showSettings(page, 'General');
  await expect(colorMode).toHaveText('Light');
  await selectOptionByName(page, colorMode, 'Dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveAttribute('data-bs-theme', 'dark');
  await selectOptionByName(page, colorMode, 'System');
  await expect(root).toHaveAttribute('data-bs-theme', 'light');
});
