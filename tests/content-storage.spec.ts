import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { selectDropdown } from './settings-dropdown';

const entra = 'http://localhost:15174';
const chatRecord = (id: string, text: string) => ({ id, metadata: { name: text }, messages: [
  { id: `${id}-message`, role: 'user', parts: [{ type: 'text', text }] },
] });
const shared = chatRecord('shared-chat', 'Cloud conversation from another browser');
const local = chatRecord('local-chat', 'Conversation stored on this browser');
type Record = ReturnType<typeof chatRecord>;

async function storageSettings(page: Page) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  return page.getByRole('dialog', { name: 'Settings' });
}

async function importChat(page: Page, record: Record) {
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat history' });
  const dataTransfer = await page.evaluateHandle(json => {
    const data = new DataTransfer();
    data.items.add(new File([json], 'chat.json', { type: 'application/json' }));
    return data;
  }, JSON.stringify(record));
  try {
    await panel.dispatchEvent('dragenter', { dataTransfer });
    await panel.dispatchEvent('drop', { dataTransfer });
    await expect(panel.getByRole('status')).toHaveText('Conversations imported: 1.');
  } finally { await dataTransfer.dispose(); }
}

function cloudFixture({ repeatPages = false } = {}) {
  const records = new Map<string, Map<string, Record>>();
  let denied = false;
  let requests = 0;
  return {
    records,
    deny: () => { denied = true; },
    requests: () => requests,
    async connect(page: Page, accountId: string) {
      await page.route((url) => url.port === '15174' && url.pathname === '/src/auth.ts', route => route.fulfill({
        contentType: 'application/javascript',
        body: `export const readMcpScopes = () => undefined;
          export async function createEntraAuth(config) {
            const id = ${JSON.stringify(accountId)};
            const account = { homeAccountId: id, environment: 'test', tenantId: 'test', name: id };
            return {
              getAccount: () => account, hasContentScopes: config.contentScopes.length > 0,
              sessionVersion: () => 0,
              contentHeaders: async () => ({ Authorization: 'Bearer content-' + id }),
              headers: async () => ({ Authorization: 'Bearer gateway-' + id }),
            };
          }`,
      }));
      await page.route(url => url.pathname.startsWith('/gateway/'), async route => {
        expect(await route.request().headerValue('authorization')).toBe(`Bearer gateway-${accountId}`);
        await route.fulfill({ json: { data: [] } });
      });
      await page.route(url => /^\/content-fixture\/v1\/conversations(?:\/|$)/.test(url.pathname), async route => {
        requests++;
        const request = route.request();
        expect(await request.headerValue('authorization')).toBe(`Bearer content-${accountId}`);
        const accountRecords = records.get(accountId) ?? new Map<string, Record>();
        records.set(accountId, accountRecords);
        if (denied) { await route.fulfill({ status: 403, json: {} }); return; }
        const id = new URL(request.url()).pathname.split('/')[4];
        const headers = { ETag: '"1"' };
        if (request.method() === 'POST') {
          const doc: Record = request.postDataJSON();
          expect(id).toBeUndefined();
          accountRecords.set(doc.id, doc);
          await route.fulfill({ status: 201, headers, json: doc });
        } else if (id && request.method() === 'PUT') {
          expect(await request.headerValue('if-match')).toBe(headers.ETag);
          const doc: Record = request.postDataJSON();
          expect(doc.id).toBe(id);
          accountRecords.set(id, doc);
          await route.fulfill({ headers, json: doc });
        } else if (id) {
          const doc = accountRecords.get(id);
          await route.fulfill(doc ? { headers, json: doc } : { status: 404, json: {} });
        } else {
          await route.fulfill({ json: {
            items: [...accountRecords.keys()].map(id => ({ id })),
            nextCursor: repeatPages ? `cursor-${requests}` : null,
          } });
        }
      });
    },
  };
}

test('Entra defaults to Central, isolates Local, and reads central history from another browser', async ({ page, browser }) => {
  const api = cloudFixture();
  await api.connect(page, 'first');
  await page.goto(`${entra}/models`);
  const settings = await storageSettings(page);
  const storage = settings.getByLabel('Storage', { exact: true });
  await expect(storage).toHaveText('Central');
  await storage.click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['Central', 'Local']);
  await page.keyboard.press('Escape');
  await expect(storage).toBeFocused();
  await settings.getByRole('tab', { name: 'Chat', exact: true }).click();
  await expect(storage).toHaveCount(0);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  await importChat(page, shared);
  expect(api.records.get('first')?.get(shared.id)).toEqual(shared);
  await storageSettings(page);
  await selectDropdown(page, storage, 'Local');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  const requests = api.requests();
  await importChat(page, local);
  await page.goto(`${entra}/c/${local.id}`);
  await expect(page.getByText(local.metadata.name, { exact: true })).toBeVisible();
  await storageSettings(page);
  await expect(storage).toHaveText('Local');
  expect(api.requests()).toBe(requests);

  const second = await browser.newContext({ locale: 'en-US' });
  const different = await browser.newContext({ locale: 'en-US' });
  try {
    const sameAccount = await second.newPage();
    await api.connect(sameAccount, 'first');
    await sameAccount.goto(`${entra}/c/${shared.id}`);
    await expect(sameAccount.getByText(shared.metadata.name, { exact: true })).toBeVisible();
    const differentAccount = await different.newPage();
    await api.connect(differentAccount, 'second');
    await differentAccount.goto(`${entra}/c/${shared.id}`);
    await expect(differentAccount.getByText('This conversation is not available in cloud storage for this account.')).toBeVisible();
  } finally { await Promise.all([second.close(), different.close()]); }

  await selectDropdown(page, storage, 'Central');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  const history = page.getByRole('complementary', { name: 'Chat history' });
  await expect(history.getByRole('button', { name: local.metadata.name, exact: true })).toHaveCount(0);
  await history.getByRole('button', { name: shared.metadata.name, exact: true }).click();
  await expect(page.getByRole('region', { name: 'Conversation', exact: true }).getByText(shared.metadata.name, { exact: true })).toBeVisible();
  await expect(page.getByText(local.metadata.name, { exact: true })).toHaveCount(0);
  api.deny();
  await page.reload();
  await expect(page.getByText('Cloud storage access was denied. Check permissions and sign in again.')).toBeVisible();
  await expect(page.getByText(local.metadata.name, { exact: true })).toHaveCount(0);
  await storageSettings(page);
  await expect(storage).toHaveText('Central');
});

test('a detached conversation saves its final reply to the originating cloud account', async ({ page }) => {
  const api = cloudFixture();
  await api.connect(page, 'first');
  const model = 'echo/background';
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, name: 'Background', type: 'language' }] } }));
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/gateway/api/chat', async route => {
    expect(await route.request().headerValue('authorization')).toBe('Bearer gateway-first');
    await ready;
    const events = [{ type: 'start', messageId: 'reply' }, { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: 'Cloud reply' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: 'stop' }];
    await route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await page.goto(`${entra}/`);
  const picker = page.getByRole('button', { name: 'Model', exact: true });
  await expect(picker).toBeEnabled();
  if (await picker.textContent() !== 'Background') {
    await picker.click();
    await page.getByRole('option', { name: 'Background', exact: true }).click();
    await page.keyboard.press('Escape');
  }
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Cloud question');
  await composer.press('Enter');
  await expect(page).toHaveURL(/\/c\//);
  const id = page.url().split('/').at(-1)!;
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(page).toHaveURL(`${entra}/`);
  release();
  await expect.poll(() => api.records.get('first')?.get(id)?.messages.map(message => message.parts[0].text))
    .toEqual(['Cloud question', 'Cloud reply']);
  await expect(page.locator('.chat-main')).not.toContainText('Cloud reply');
});

test('cloud history leaves the loading screen when pages repeat with fresh cursors', async ({ page }) => {
  const api = cloudFixture({ repeatPages: true });
  api.records.set('first', new Map([[shared.id, shared]]));
  await api.connect(page, 'first');
  await page.goto(`${entra}/c/${shared.id}`);

  await expect(page.getByText('Could not open cloud chat history.', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Loading chat history/)).toHaveCount(0);
  expect(api.requests()).toBeGreaterThan(2);
});

test('BYOK has no Storage selector', async ({ page }) => {
  await page.goto('/');
  const settings = await storageSettings(page);
  await expect(settings.getByLabel('Storage', { exact: true })).toHaveCount(0);
});

test('Usage is pinnable and separates scoped conversation metrics from standalone media', async ({ page }) => {
  const saved = JSON.parse(readFileSync(new URL('./fixtures/usage.json', import.meta.url), 'utf8')) as {
    conversations: Record[]; media: { [key: string]: { id: string }[] };
  };
  const api = cloudFixture();
  api.records.set('first', new Map(saved.conversations.map(record => [record.id, record])));
  await api.connect(page, 'first');
  let denySpeech = true;
  const mediaReads: string[] = [];
  await page.route(url => /^\/content-fixture\/v1\/(images|speech|transcriptions|videos)(?:\/|$)/.test(url.pathname), async route => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    expect(await request.headerValue('authorization')).toBe('Bearer content-first');
    const [, , , kind, id] = new URL(request.url()).pathname.split('/');
    mediaReads.push(kind);
    if (kind === 'speech' && denySpeech) return route.fulfill({ status: 503, json: {} });
    const records = saved.media[kind];
    return route.fulfill({ json: id ? records.find(record => record.id === id) : { items: records.map(({ id }) => ({ id })) } });
  });
  await page.addInitScript(() => { localStorage.setItem('streaik.language', 'en'); });
  await page.goto(`${entra}/models`);
  const more = page.getByRole('button', { name: 'More pages', exact: true });
  const shortcut = page.getByRole('navigation', { name: 'Chat navigation' }).getByRole('button', { name: 'Usage', exact: true });
  await expect(shortcut).toHaveCount(0);
  await more.click();
  const usageItem = page.getByRole('menuitem', { name: 'Usage', exact: true });
  const usageIcon = await usageItem.locator('svg').innerHTML();
  expect(usageIcon).not.toBe(await page.getByRole('menuitem', { name: 'Providers', exact: true }).locator('svg').innerHTML());
  await usageItem.click();
  await expect(page).toHaveURL(/\/usage$/);
  const dashboard = page.getByRole('main').filter({ has: page.getByRole('heading', { name: 'Usage', exact: true }) });
  const agentic = dashboard.locator('dl > div').filter({ hasText: 'Agentic' });
  await expect(agentic).toHaveText('Agentic75%');
  await expect(dashboard.getByRole('figure', { name: 'Activity over time' })).toBeVisible();
  const overview = dashboard.getByRole('tabpanel', { name: 'Overview', exact: true });
  await expect(overview.getByRole('tab', { name: 'Temperature', exact: true })).toHaveCount(0);
  await expect(overview.getByRole('tab', { name: 'Finish', exact: true })).toHaveCount(0);
  for (const list of [dashboard.getByRole('tablist', { name: 'Usage', exact: true }), overview.getByRole('tablist', { name: 'Overview' })]) {
    const icons = await list.getByRole('tab').locator('svg[aria-hidden=true]').evaluateAll(nodes => nodes.map(node => node.innerHTML));
    expect(icons).toHaveLength(await list.getByRole('tab').count());
    expect(new Set(icons).size).toBe(icons.length);
  }
  expect(mediaReads).toHaveLength(0);
  await dashboard.getByRole('tab', { name: 'Summary', exact: true }).press('ArrowDown');
  await expect(dashboard.getByRole('tab', { name: 'Conversations', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(dashboard.getByRole('figure', { name: 'Conversation sizes' })).toBeVisible();
  await dashboard.getByRole('tab', { name: 'Media', exact: true }).click();
  await expect(dashboard.getByRole('alert')).toHaveText(/Some media usage could not be loaded/);
  await expect(dashboard.getByRole('row', { name: /Images/ })).toHaveText('Images40.753 / 4');
  await expect(dashboard.getByRole('row', { name: /Videos/ })).toHaveText('Videos3——');
  denySpeech = false;
  await dashboard.getByRole('button', { name: 'Retry' }).click();
  await expect(dashboard.getByRole('row', { name: /Speech/ })).toHaveText('Speech10—');
  await expect(agentic).toHaveCount(0);
  await more.click();
  await page.getByRole('menuitem', { name: 'Pin Usage', exact: true }).press('Enter');
  await expect(shortcut).toBeVisible();
  await expect(shortcut.locator('svg')).toHaveJSProperty('innerHTML', usageIcon);
  await page.evaluate(() => { localStorage.setItem('streaik.theme', 'material'); localStorage.setItem('streaik.color-mode', 'dark'); });
  await page.reload();
  await expect(shortcut).toHaveAttribute('aria-current', 'page');
  await expect(dashboard.locator('.streaik-material-chart').first()).toBeVisible();
  await expect(agentic).toHaveText('Agentic75%');
  await expect(dashboard.getByRole('tab', { name: 'Artificial Intelligence', exact: true })).toBeVisible();
  await dashboard.getByRole('tab', { name: 'Consumption', exact: true }).click();
  const consumption = dashboard.getByRole('tabpanel', { name: 'Consumption', exact: true });
  await expect(consumption.getByRole('tab', { name: 'Cost', exact: true })).toBeVisible();
  await consumption.getByRole('tab', { name: 'Models', exact: true }).click();
  const table = consumption.getByRole('table', { name: 'Model costs', exact: true });
  await expect(table.getByRole('columnheader')).toHaveText(['Model', 'Total', 'Per request', 'Per 1M tokens', 'Requests', 'Coverage', 'Share']);
  await expect(table.getByRole('row').nth(1).getByRole('cell')).toHaveText(['echo/example', '0.13', '0.13', '6,250', '2', '50%', '100%']);
  await expect(consumption.getByRole('heading', { name: 'Top models by cost' })).toBeVisible();
  const modelTrend = consumption.getByRole('figure', { name: 'Cumulative cost by model' });
  await expect(modelTrend.locator('.streaik-material-chart')).toBeVisible();
  await modelTrend.getByText('Chart data', { exact: true }).click();
  await expect(modelTrend.getByRole('table').getByRole('cell', { name: '0.13', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 610, height: 800 });
  expect(await table.evaluate(node => node.parentElement!.scrollWidth > node.parentElement!.clientWidth)).toBe(true);
  await expect(modelTrend).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await dashboard.getByRole('tab', { name: 'Overview', exact: true }).click();
  await overview.getByRole('tab', { name: 'Summary', exact: true }).click();
  await page.setViewportSize({ width: 610, height: 800 });
  await expect(dashboard.getByRole('figure', { name: 'Activity over time' })).toBeVisible();
  const settings = await storageSettings(page);
  await selectDropdown(page, settings.getByLabel('Storage', { exact: true }), 'Local');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  if (!new URL(page.url()).pathname.endsWith('/usage')) await shortcut.click();
  await expect(agentic).toHaveText('Agentic—');
});
