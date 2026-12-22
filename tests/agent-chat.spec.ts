import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { inlineSkillBundle } from '../packages/chat/src/agentSkills';
import { exportSkillZip } from '../packages/chat/src/skillBundles';
import { faviconEndpoint, iconResponse } from './icon-fixtures';
import { directToolRoutes, nativeToolSse } from './native-tool-fixtures';
import { selectKeyProvider } from './provider-key-picker';

const app = 'http://localhost:15175';
const model = 'openai/gpt-6-luna';
const key = 'test-provider-key';
const endpoints = ['/api/chat', '/v1/responses', '/v1/messages', '/v1/chat/completions'];

function stream(text: string, finishReason?: 'stop' | 'length', messageMetadata?: { providerMetadata: { gateway: { cost: number } } }) {
  const chunks = [{ type: 'start' }, { type: 'text-start', id: 'text' }, { type: 'text-delta', id: 'text', delta: text },
    { type: 'text-end', id: 'text' }, { type: 'finish', finishReason, messageMetadata }];
  return { contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
    body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' };
}

const chatMode = (page: Page, name: 'Model' | 'Agent') => page.getByRole('group', { name: 'Chat mode' })
  .getByRole('button', { name: `${name} chat`, exact: true });
const agentPicker = (page: Page) => page.locator('.chat-picker-bar').getByRole('button', { name: /^Agents?$/ });

async function pickAgents(page: Page, ...names: string[]) {
  const picker = agentPicker(page);
  if (await picker.getAttribute('aria-expanded') !== 'true') await picker.click();
  for (const name of names) await page.getByRole('option', { name, exact: true }).click();
  if (await picker.getAttribute('aria-expanded') === 'true') await page.keyboard.press('Escape');
}

async function openKeySettings(page: Page) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'API keys', exact: true }).click();
  return page.getByRole('tabpanel', { name: 'API keys', exact: true });
}

async function connectAgentFixture(page: Page, provider = 'OpenAI') {
  const panel = await openKeySettings(page);
  await panel.getByRole('button', { name: 'Add API key' }).click();
  await selectKeyProvider(panel, provider);
  await panel.getByLabel('API key', { exact: true }).fill(key);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Provider key saved.');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
}

async function start(page: Page, data: { id: string; type?: string; name?: string }[] = [{ id: model }]) {
  await page.route(faviconEndpoint, route => route.fulfill(iconResponse));
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data } }));
  await page.goto(app);
  await expect(chatMode(page, 'Model')).toHaveAttribute('aria-pressed', 'true');
  await connectAgentFixture(page);
  await chatMode(page, 'Agent').click();
  await expect(agentPicker(page)).toBeEnabled();
  await expect(agentPicker(page)).toHaveText(data.some(row => row.id === model && row.type === 'decision') ? 'Select agents' : 'Select an agent');
}

async function pickChatAgent(page: Page) {
  await pickAgents(page, 'ChatAgent');
  await expect(agentPicker(page)).toHaveText('ChatAgent');
}

async function routeGroup(page: Page, name: string) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Route', exact: true }).press('ArrowRight');
  await page.getByRole('menuitem', { name, exact: true }).press('ArrowRight');
}

async function expectConversationalRoutes(page: Page) {
  await expect(page.getByRole('menuitemradio')).toHaveCount(endpoints.length);
  for (const name of endpoints) await expect(page.getByRole('menuitemradio', { name, exact: true })).toBeVisible();
}

async function openAgentProviders(page: Page) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Providers', exact: true }).press('ArrowRight');
  await page.getByRole('menuitem', { name: /^Agents \(\d+\/\d+\)$/ }).press('ArrowRight');
}

async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

test('saved agent Tests produce a badge for complete Gateway replies, not truncated replies', async ({ page }) => {
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postData() ?? '';
    expect(body).not.toContain('"evaluations"');
    return route.fulfill(body.includes('Send final') ? stream('Reply ready', 'stop', { providerMetadata: { gateway: { cost: 0.01 } } })
      : stream('partial', 'length'));
  });
  await start(page);
  const nav = page.getByRole('navigation', { name: 'Chat navigation' });
  await nav.getByRole('button', { name: 'Agents', exact: true }).click();
  const card = page.getByRole('article', { name: 'ChatAgent', exact: true });
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByRole('tab', { name: 'Tests', exact: true }).click();
  await editor.getByRole('switch', { name: 'Non-empty reply', exact: true }).check();
  await editor.getByRole('switch', { name: 'Tool calls', exact: true }).check();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).not.toBeVisible();
  await nav.getByRole('button', { name: 'New chat', exact: true }).click();
  if (await chatMode(page, 'Agent').getAttribute('aria-pressed') !== 'true') await chatMode(page, 'Agent').click();
  await pickChatAgent(page);
  await send(page, 'Send partial');
  await expect(page.getByText('partial', { exact: true })).toBeVisible();
  await expect(page.getByLabel(/tests passed$/)).toHaveCount(0);
  await send(page, 'Send final');
  const reply = page.getByRole('article', { name: 'Assistant', exact: true }).filter({ hasText: 'Reply ready' });
  const actions = reply.locator('.chat-message-actions');
  const badge = actions.getByRole('img', { name: '1 of 2 tests passed', exact: true });
  await expect(badge).toHaveText('1/2');
  await expect(actions.getByRole('img', { name: /^Estimated cost:/ })).toBeVisible();
  await expect(actions.locator('.chat-badge').last()).toHaveAccessibleName('1 of 2 tests passed');
  const details = 'Non-empty reply: Passed · Tool calls: Failed';
  await expect(badge).toHaveAccessibleDescription(details);
  await badge.hover();
  await expect(page.getByRole('tooltip', { name: details, exact: true })).toBeVisible();
  await badge.click();
  await expect(actions.getByRole('list')).toHaveCount(0);
  await page.reload();
  await expect(badge).toBeVisible();
});

test('disabling Agents execution keeps central agents browsable and runnable through Gateway', async ({ page }) => {
  const name = 'Central Reviewer';
  const instructions = 'Review the notes from the client.';
  let details = 0;
  const hostedPosts: string[] = [];
  await page.route('**/test-agents/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST') hostedPosts.push(path);
    if (path.endsWith('/v1/models')) return route.fulfill({ json: { data: [{ id: 'reviewer', name, providers: ['openai'] }] } });
    if (path.endsWith('/v1/models/reviewer')) {
      details++;
      return route.fulfill({ json: { agent: { name, description: 'Review notes.', instructions, model: { id: model } } } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postData() ?? '';
    if (!body.includes('Check these notes')) return route.fulfill(stream('Welcome'));
    expect(body).toContain(instructions);
    return route.fulfill(stream('Reviewed through Gateway'));
  });
  await start(page);
  const chatSettings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openChatTools = async () => {
    await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    await chatSettings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
    await chatSettings.getByRole('tab', { name: /^Local(?: \(\d+\))?$/ }).click();
  };
  const runtime = chatSettings.getByRole('switch', { name: 'Agent Runtime', exact: true });
  await openChatTools();
  await expect(runtime).toBeEnabled();
  await runtime.check();
  await chatSettings.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Routes', exact: true }).click();
  await page.getByRole('switch', { name: 'Agents', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await openChatTools();
  await expect(runtime).toBeDisabled();
  await expect(chatSettings.getByRole('switch', { name: 'Agent Editor', exact: true })).toBeEnabled();
  await chatSettings.getByRole('button', { name: 'Close', exact: true }).click();

  const nav = page.getByRole('navigation', { name: 'Chat navigation' });
  await nav.getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(page.getByRole('article', { name, exact: true })).toBeVisible();
  expect(details).toBe(0);
  await nav.getByRole('button', { name: 'New chat', exact: true }).click();
  if (await chatMode(page, 'Agent').getAttribute('aria-pressed') !== 'true') await chatMode(page, 'Agent').click();
  await pickAgents(page, name);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Route', exact: true }).press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'Agents', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Check these notes');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await send(page, 'Check these notes');
  await expect(page.getByText('Reviewed through Gateway', { exact: true })).toBeVisible();
  expect(details).toBe(1);
  expect(hostedPosts).toEqual([]);
});

test('Agent tabs separate hosted and local agents, and chat shares their favorites', async ({ page }) => {
  const hosted = 'Hosted Favorite';
  await page.route('**/test-agents/api/agents?namesOnly=true', route => route.fulfill({ status: 404 }));
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [
    { id: 'hosted-favorite', name: hosted, description: 'Helps with tasks in the central catalog.', tags: ['Catalog tag'], providers: ['openai'] },
  ] } }));
  await page.route('**/test-agents/v1/models/hosted-favorite', route => route.fulfill({ json: { agent: {
    name: hosted, description: 'Hosted definition.', instructions: 'Help with tasks.', model: { id: model },
  } } }));
  await start(page, [{ id: model, type: 'language' }, { id: model, type: 'decision' }]);
  const nav = page.getByRole('navigation', { name: 'Chat navigation' });
  await nav.getByRole('button', { name: 'Agents', exact: true }).click();
  const tab = (name: string) => page.getByRole('tablist', { name: 'Agent sources' }).getByRole('tab', { name, exact: true });
  const card = (name: string) => page.getByRole('article', { name, exact: true });
  const star = (name: string) => card(name).locator('footer').getByRole('button', { name: `Favorite ${name}`, exact: true });
  await expect(tab('All')).toHaveAttribute('aria-selected', 'true');
  await expect(card(hosted)).toBeVisible();
  await expect(card('ChatAgent')).toBeVisible();
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByLabel('Name', { exact: true }).fill('My Local Agent');
  await editor.getByLabel('Description', { exact: true }).fill('A user-created local agent.');
  await editor.getByLabel('Instructions', { exact: true }).fill('Help with tasks.');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();

  await tab('Local').click();
  await expect(card(hosted)).toHaveCount(0);
  await expect(card('My Local Agent')).toBeVisible();
  await expect(card('ChatAgent')).toBeVisible();
  await card('My Local Agent').getByRole('button', { name: 'More actions for My Local Agent' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Duplicate', 'Delete']);
  await page.keyboard.press('Escape');
  await star('ChatAgent').click();
  await tab('Central').click();
  await expect(card('ChatAgent')).toHaveCount(0);
  await expect(card('My Local Agent')).toHaveCount(0);
  await expect(card(hosted).getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await star(hosted).click();
  await tab('Favorites').click();
  await expect(page.getByRole('article')).toHaveCount(2);
  await page.getByRole('searchbox', { name: 'Search agents' }).fill('catalog tag');
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(card(hosted)).toBeVisible();

  await nav.getByRole('button', { name: 'New chat', exact: true }).click();
  if (await chatMode(page, 'Agent').getAttribute('aria-pressed') !== 'true') await chatMode(page, 'Agent').click();
  await agentPicker(page).click();
  const group = page.getByRole('listbox').getByRole('group', { name: 'Favorites', exact: true });
  await expect(group.getByRole('option')).toHaveText(['ChatAgent', hosted]);
  await pickAgents(page, 'ChatAgent', hosted);
  const menuButton = page.getByRole('button', { name: 'Manage agent favorites', exact: true });
  await expect(menuButton).toHaveAccessibleDescription('All selected items are favorites');
  await menuButton.press('ArrowDown');
  const menuItem = page.getByRole('menuitemcheckbox', { name: hosted, exact: true });
  await expect(menuItem).toHaveAttribute('aria-checked', 'true');
  await menuItem.press('Enter');
  await expect(menuItem).toHaveAttribute('aria-checked', 'false');
  await expect(menuButton).toHaveAccessibleDescription('Some selected items are favorites');
  await page.keyboard.press('Escape');
  await expect(menuButton).toBeFocused();
  await expect(agentPicker(page)).toHaveText(`ChatAgent, ${hosted}`);

  await nav.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.reload();
  await tab('Favorites').click();
  await expect(card('ChatAgent')).toBeVisible();
  await expect(card(hosted)).toHaveCount(0);
});

test('Agent overview filters combine multiple owners and any selected tag with search and source tabs', async ({ page }) => {
  await page.addInitScript(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const local = [
      { id: 'local-research', definition: { name: 'Local Research Desk', description: 'Local helper.', instructions: 'Help with research.',
        owned_by: '  Workspace  ', tags: [' Research '] } },
      { id: 'local-general', definition: { name: 'Local General Desk', description: 'Local helper.', instructions: 'Help with everyday tasks.',
        owned_by: 'Workspace', tags: ['General'] } },
    ];
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, assignments: {}, overrides: [], local }));
  });
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [
    { id: 'central-support', name: 'Central Support Desk', owned_by: 'Hosted Team', tags: ['Support'], providers: ['openai'] },
    { id: 'central-missing-owner', name: 'Central Help Desk', tags: ['Support'], providers: ['openai'] },
  ] } }));
  await start(page);
  await page.getByRole('navigation', { name: 'Chat navigation' }).getByRole('button', { name: 'Agents', exact: true }).click();

  const owner = page.getByRole('button', { name: 'Owner', exact: true });
  const tags = page.getByRole('button', { name: 'Tags', exact: true });
  const option = (name: string) => page.getByRole('menuitemcheckbox', { name, exact: true });
  const card = (name: string) => page.getByRole('article', { name, exact: true });
  const clear = page.getByRole('menuitem', { name: 'Clear selection', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search agents' });
  const tab = (name: string) => page.getByRole('tablist', { name: 'Agent sources' }).getByRole('tab', { name, exact: true });
  await expect(card('Central Support Desk')).toBeVisible();
  await expect(card('Local Research Desk')).toBeVisible();
  await owner.press('ArrowDown');
  await option('Hosted Team').press('Enter');
  await expect(option('Hosted Team')).toHaveAttribute('aria-checked', 'true');
  await expect(card('Local Research Desk')).toHaveCount(0);
  await option('Workspace').click();
  await expect(owner).toHaveAccessibleDescription('2 selected');
  await page.keyboard.press('Escape');
  await expect(owner).toBeFocused();

  await tags.click();
  await option('Research').click();
  await option('Support').click();
  await page.keyboard.press('Escape');
  await expect(card('Local Research Desk')).toBeVisible();
  await expect(card('Central Support Desk')).toBeVisible();
  await expect(card('Local General Desk')).toHaveCount(0);
  await expect(card('Central Help Desk')).toHaveCount(0);

  await tab('Local').click();
  await expect(card('Central Support Desk')).toHaveCount(0);
  await expect(card('Local Research Desk')).toBeVisible();
  await search.fill('general');
  await expect(page.getByText('No matching agents.', { exact: true })).toBeVisible();
  await tags.click();
  await clear.click();
  await expect(tags).toHaveAccessibleDescription('All tags');
  await expect(card('Local General Desk')).toBeVisible();

  await search.clear();
  await tab('Central').click();
  await owner.click();
  await clear.click();
  await expect(owner).toHaveAccessibleDescription('All owners');
  await expect(card('Central Help Desk')).toBeVisible();

  await page.setViewportSize({ width: 375, height: 800 });
  await expect(tags).toBeInViewport();
  const searchBounds = (await search.boundingBox())!;
  const tagBounds = (await tags.boundingBox())!;
  expect(tagBounds.y).toBeGreaterThan(searchBounds.y);
  expect(tagBounds.x + tagBounds.width).toBeLessThanOrEqual(375);
});

test('BYOK agent discovery uses key provider IDs and Agents toggles affect picker choices only', async ({ page }) => {
  const directory = [
    { id: 'mixed', name: 'Mixed Reviewer', providers: ['openai', 'anthropic'] },
    { id: 'anthropic', name: 'Anthropic Reviewer', providers: ['anthropic'] },
    { id: 'openai', name: 'OpenAI Reviewer', providers: ['openai'] },
  ];
  const filters: (string | null)[] = [];
  await page.route('**/test-agents/v1/models', async route => {
    const headers = await route.request().allHeaders();
    const filter = headers['x-provider-filter'] ?? null;
    filters.push(filter);
    expect(headers['x-openai-key']).toBeUndefined();
    expect(headers['x-anthropic-key']).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
    expect(JSON.stringify(headers)).not.toContain(key);
    return route.fulfill({ json: { data: directory.filter(agent => agent.providers.some(id => filter?.split(',').includes(id))) } });
  });
  await page.route('**/test-agents/v1/models/mixed', route => route.fulfill({ json: { agent: {
    name: directory[0].name, description: 'Reviews documents.', instructions: 'Review the input.', model: { id: model },
  } } }));
  await page.route('**/test-agents/api/agents?namesOnly=true', route => route.fulfill({ status: 404 }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  await start(page);
  await agentPicker(page).click();
  const choice = (name: string) => page.getByRole('option', { name, exact: true });
  await expect(choice('Mixed Reviewer')).toBeVisible();
  await expect(choice('Anthropic Reviewer')).toHaveCount(0);
  await choice('Mixed Reviewer').click();
  expect(filters).toEqual(['openai']);

  await openAgentProviders(page);
  const openai = page.getByRole('menuitemcheckbox', { name: 'OpenAI', exact: true });
  await expect(openai).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('menuitemcheckbox', { name: 'Anthropic', exact: true })).toHaveCount(0);
  await openai.press('Enter');
  await expect(openai).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect(agentPicker(page)).toHaveText('Mixed Reviewer');
  expect(filters).toEqual(['openai']);
  const nav = page.getByRole('navigation', { name: 'Chat navigation' });
  await nav.getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(page.getByRole('article', { name: 'OpenAI Reviewer', exact: true })).toBeVisible();
  await nav.getByRole('button', { name: 'New chat', exact: true }).click();
  if (await chatMode(page, 'Agent').getAttribute('aria-pressed') !== 'true') await chatMode(page, 'Agent').click();

  await connectAgentFixture(page, 'Anthropic');
  await expect.poll(() => filters.at(-1)).toBe('anthropic,openai');
  await agentPicker(page).click();
  await expect(choice('Mixed Reviewer')).toBeVisible();
  await expect(choice('Anthropic Reviewer')).toBeVisible();
  await expect(choice('OpenAI Reviewer')).toHaveCount(0);
  await page.keyboard.press('Escape');

  const panel = await openKeySettings(page);
  await panel.getByRole('button', { name: 'Remove OpenAI key', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Provider key removed.');
  await expect.poll(() => filters.at(-1)).toBe('anthropic');
});

test('Entra agent discovery is unfiltered and Agents provider preferences persist', async ({ page }) => {
  const site = 'http://localhost:15174';
  await page.route(`${site}/src/auth.ts`, route => route.fulfill({ contentType: 'application/javascript', body: `
    export const readMcpScopes = () => undefined;
    export async function createEntraAuth() {
      return {
        getAccount: () => ({ homeAccountId: 'agent-account', environment: 'test', tenantId: 'test', name: 'Test User' }),
        headers: async () => ({ Authorization: 'Bearer gateway-fixture' }),
        hasAgentScope: true, agentHeaders: async () => ({ Authorization: 'Bearer agent-fixture' }), sessionVersion: () => 1,
      };
    }`,
  }));
  await page.route(faviconEndpoint, route => route.fulfill(iconResponse));
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model }] } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  let lists = 0;
  await page.route(`${site}/entra-agents-fixture/v1/models`, async route => {
    lists++;
    expect(await route.request().headerValue('authorization')).toBe('Bearer agent-fixture');
    expect(await route.request().headerValue('x-provider-filter')).toBeNull();
    return route.fulfill({ json: { data: [
      { id: 'google', name: 'Google Reviewer', providers: ['google'] },
      { id: 'anthropic', name: 'Anthropic Reviewer', providers: ['anthropic'] },
    ] } });
  });

  await page.goto(site);
  await expect.poll(() => lists).toBe(1);
  await openAgentProviders(page);
  const anthropic = page.getByRole('menuitemcheckbox', { name: 'Anthropic', exact: true });
  await expect(anthropic).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('menuitemcheckbox', { name: 'Google', exact: true })).toHaveAttribute('aria-checked', 'true');
  await anthropic.press('Enter');
  await expect(anthropic).toHaveAttribute('aria-checked', 'false');
  expect(lists).toBe(1);

  await page.reload();
  await expect.poll(() => lists).toBe(2);
  await chatMode(page, 'Agent').click();
  await agentPicker(page).click();
  await expect(page.getByRole('option', { name: 'Google Reviewer', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Anthropic Reviewer', exact: true })).toHaveCount(0);
});

test('agent card chat links clamp descriptions and launch a fresh chat with the selected agent', async ({ page }) => {
  const central = { id: 'notes+review', name: 'Central Reviewer', description: 'Reviews notes and suggests concrete improvements. '.repeat(12).trim() };
  await page.route('**/test-agents/api/agents?namesOnly=true', route => route.fulfill({ status: 404 }));
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [{ ...central, providers: ['openai'] }] } }));
  await page.route(`**/test-agents/v1/models/${encodeURIComponent(central.id)}`, route => route.fulfill({ json: { agent: {
    ...central, instructions: 'Review the notes.', model: { id: model },
  } } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Previous chat reply')));
  const hostedModels: string[] = [];
  await page.route('**/test-agents/api/chat', route => {
    hostedModels.push(route.request().postDataJSON().model);
    return route.fulfill(stream('Central chat reply'));
  });

  await start(page);
  await pickChatAgent(page);
  await send(page, 'Previous conversation');
  await expect(page.getByText('Previous chat reply', { exact: true })).toBeVisible();
  const agents = page.getByRole('navigation', { name: 'Chat navigation' }).getByRole('button', { name: 'Agents', exact: true });
  await agents.click();
  const description = page.getByRole('article', { name: central.name }).getByText(central.description, { exact: true });
  await expect(description).toHaveCSS('-webkit-line-clamp', '3');
  expect(await description.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);

  const sampleLink = page.getByRole('link', { name: 'Chat with ChatAgent', exact: true });
  await expect(sampleLink).toHaveAttribute('href', '/?agent=sample%3Achat');
  await sampleLink.press('Enter');
  await expect(chatMode(page, 'Agent')).toHaveAttribute('aria-pressed', 'true');
  await expect(agentPicker(page)).toHaveText('ChatAgent');
  await expect(page.getByText('Previous chat reply', { exact: true })).toHaveCount(0);

  await agents.click();
  await page.getByRole('link', { name: `Chat with ${central.name}`, exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === '/' && url.searchParams.get('agent') === `remote:${central.id}`);
  await expect(agentPicker(page)).toHaveText(central.name);
  await page.reload();
  await expect(chatMode(page, 'Agent')).toHaveAttribute('aria-pressed', 'true');
  await connectAgentFixture(page);
  await expect(agentPicker(page)).toHaveText(central.name);
  expect(hostedModels).toEqual([]);
  await send(page, 'Review these notes');
  await expect(page.getByText('Central chat reply', { exact: true })).toBeVisible();
  expect(hostedModels).toEqual([central.id]);
});

test('a read-only central agent downloads the embedded definition and duplicates locally', async ({ page }) => {
  const id = 'shared/Reviewer%20';
  const definition = { name: id, description: null, instructions: 'Review the supplied notes.',
    model: { id: model }, tools: [{ type: 'web_search' }], custom: { kept: true } };
  const name = 'Shared Reviewer';
  let detailRequests = 0;
  let managementRequests = 0;
  let detailAvailable = false;
  const writes: string[] = [];
  await page.route('**/test-agents/api/agents?namesOnly=true', route => {
    managementRequests++;
    return route.fulfill({ status: 404 });
  });
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/test-agents/api/agents') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [{ id, name, providers: ['openai'] }] } }));
  await page.route(`**/test-agents/v1/models/${encodeURIComponent(id)}`, route => {
    detailRequests++;
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ json: detailAvailable ? { object: 'model', id, agent: definition } : { object: 'model', id } });
  });

  await start(page);
  await page.getByRole('navigation', { name: 'Chat navigation' }).getByRole('button', { name: 'Agents', exact: true }).click();
  const central = page.getByRole('article', { name, exact: true });
  const more = central.getByRole('button', { name: `More actions for ${name}`, exact: true });
  const downloadButton = central.locator('footer').getByRole('button', { name: 'Download', exact: true });
  const openDuplicate = async () => {
    await more.click();
    await expect(page.getByRole('menuitem')).toHaveText(['Duplicate']);
    await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  };
  await expect(downloadButton).toBeVisible();
  await expect.poll(() => managementRequests).toBe(1);
  expect(detailRequests).toBe(0);
  await downloadButton.click();
  await expect(page.getByRole('alert')).toHaveText('Could not download the agent.');
  await openDuplicate();
  await expect(page.getByRole('alert')).toHaveText('Could not duplicate the agent.');
  await expect(more).toBeFocused();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await expect(editor).toHaveCount(0);

  detailAvailable = true;
  const event = page.waitForEvent('download');
  await downloadButton.click();
  const download = await event;
  expect(download.suggestedFilename()).toBe(`${name}.json`);
  expect(JSON.parse(await readFile(await download.path(), 'utf8'))).toEqual(definition);

  await openDuplicate();
  const copy = `${name} copy`;
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue(copy);
  await expect(editor.getByLabel('Instructions', { exact: true })).toHaveValue(definition.instructions);
  const description = 'Local copy of the shared reviewer.';
  await editor.getByLabel('Description', { exact: true }).fill(description);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  const local = page.getByRole('article', { name: copy, exact: true });
  await expect(local).toContainText('Local agent');
  await expect(central).toContainText('Central agent');
  expect(detailRequests).toBe(4);
  expect(writes).toEqual([]);

  await page.reload();
  await expect(local).toBeVisible();
  const saved = await page.evaluate(name => Object.entries(localStorage).filter(([key]) => key.startsWith('streaik.agents.v1:'))
    .flatMap(([, value]) => JSON.parse(value).local).find(item => item.definition.name === name)?.definition, copy);
  expect(saved).toEqual({ ...definition, name: copy, description });
});

test('agent cards upload, replace from Local or JSON, and delete only shared agents', async ({ page }) => {
  const name = 'Shared/Review%20agent';
  const local = 'Local Draft';
  const bundled = 'Bundled Agent';
  const collection = '**/test-agents/api/agents';
  let finishFirstList!: () => void;
  const firstList = new Promise<void>(resolve => { finishFirstList = resolve; });
  let lists = 0;
  const stored = new Map<string, { name: string; description?: string; instructions?: string; obsolete?: boolean }>([
    [name, { name, description: 'Original description.' }],
  ]);
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [
    { id: bundled, name: bundled, providers: ['openai'] }, ...Array.from(stored.values(), agent => ({ ...agent, id: agent.name, providers: ['openai'] })),
  ] } }));
  await page.route(`${collection}?namesOnly=true`, async route => {
    if (++lists === 1) {
      await firstList;
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({ json: { object: 'list', data: [...stored.values()].map(({ name }) => ({ name })) } });
  });
  await page.route(collection, route => {
    expect(route.request().method()).toBe('POST');
    const definition = route.request().postDataJSON();
    if (stored.has(definition.name)) return route.fulfill({ status: 409 });
    expect(definition.name).toBe(local);
    stored.set(local, definition);
    return route.fulfill({ status: 201, json: definition });
  });
  await page.route(`${collection}/Local%20Draft`, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: stored.get(local) });
    expect(route.request().method()).toBe('POST');
    const definition = route.request().postDataJSON();
    expect(definition.name).toBe(local);
    stored.set(local, definition);
    return route.fulfill({ json: definition });
  });
  await page.route(`${collection}/Shared%2FReview%2520agent`, route => {
    if (route.request().method() === 'DELETE') {
      stored.delete(name);
      return route.fulfill({ status: 204 });
    }
    expect(route.request().method()).toBe('POST');
    const definition = route.request().postDataJSON();
    expect(definition.name).toBe(name);
    stored.set(name, definition);
    return route.fulfill({ json: definition });
  });

  await start(page);
  const nav = page.getByRole('navigation', { name: 'Chat navigation' });
  await nav.getByRole('button', { name: 'Agents', exact: true }).click();
  const tab = (title: string) => page.getByRole('tablist', { name: 'Agent sources' }).getByRole('tab', { name: title, exact: true });
  const card = (title: string) => page.getByRole('article', { name: title, exact: true });
  async function action(title: string, label: string) {
    await card(title).getByRole('button', { name: `More actions for ${title}` }).click();
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    return page.getByRole('dialog', { name: `${label} agent`, exact: true });
  }
  const submit = (dialog: ReturnType<typeof page.getByRole>, label: string) => dialog.getByRole('button', { name: label, exact: true }).click();

  await tab('Local').click();
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByLabel('Name', { exact: true }).fill(local);
  await editor.getByLabel('Description', { exact: true }).fill('From a local agent.');
  await editor.getByLabel('Instructions', { exact: true }).fill('Local instructions.');
  await submit(editor, 'Save');
  await card(local).getByRole('button', { name: `More actions for ${local}` }).click();
  await expect(page.getByRole('menuitem', { name: 'Upload', exact: true })).toBeVisible();
  const listFailure = page.waitForResponse(response => response.url().includes('namesOnly=true') && response.status() === 503);
  finishFirstList();
  await listFailure;
  await page.keyboard.press('Escape');
  const upload = await action(local, 'Upload');
  await submit(upload, 'Upload');
  await expect(upload).toBeHidden();
  await expect(card(local)).toContainText('Local agent');
  stored.set(local, { name: local, description: 'Old Central description.', obsolete: true });
  const duplicate = await action(local, 'Upload');
  await submit(duplicate, 'Upload');
  await expect(duplicate).toBeHidden();
  expect(stored.get(local)).toMatchObject({ description: 'From a local agent.', instructions: 'Local instructions.' });
  expect(stored.get(local)).not.toHaveProperty('obsolete');

  await tab('Central').click();
  await expect(card(local)).toContainText('Central agent');
  await expect(card(bundled)).toBeVisible();
  await card(bundled).getByRole('button', { name: /More actions/ }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Duplicate']);
  await page.keyboard.press('Escape');
  const update = await action(name, 'Update');
  await update.getByRole('combobox', { name: 'Local agent' }).selectOption({ label: local });
  await submit(update, 'Update');
  await expect(card(name)).toContainText('From a local agent.');

  const replace = await action(name, 'Update');
  const selectFile = (contents: string) => replace.getByLabel('Agent JSON file').setInputFiles({
    name: 'agent.json', mimeType: 'application/json', buffer: Buffer.from(contents),
  });
  await selectFile('{');
  await submit(replace, 'Update');
  await expect(replace.getByRole('alert')).toHaveText('Invalid agent JSON file.');
  await selectFile(JSON.stringify({ name: 'Different file name', description: 'From a file.', model: { id: model } }));
  await submit(replace, 'Update');
  await expect(card(name)).toContainText('From a file.');

  const cancel = await action(name, 'Delete');
  await submit(cancel, 'Cancel');
  await expect(card(name)).toBeVisible();
  const remove = await action(name, 'Delete');
  await submit(remove, 'Delete');
  await expect(card(name)).toHaveCount(0);
  await tab('Local').click();
  await expect(card(local)).toContainText('From a local agent.');

  await nav.getByRole('button', { name: 'New chat', exact: true }).click();
  if (await chatMode(page, 'Agent').getAttribute('aria-pressed') !== 'true') await chatMode(page, 'Agent').click();
  await agentPicker(page).click();
  await expect(page.getByRole('option', { name: bundled, exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name, exact: true })).toHaveCount(0);
});

test('SelectAgent routing runs in the browser and sends only the hosted winner, including tool continuations', async ({ page }) => {
  const sequence: string[] = [];
  const remote = { name: 'Hosted Specialist', description: 'Specializes in the request.', instructions: 'Answer as the specialist.', model: { id: model } };
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [{ id: 'specialist', name: remote.name, providers: ['openai'] }] } }));
  await page.route('**/test-agents/v1/models/specialist', route => route.fulfill({ json: { agent: remote } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  await page.route('**/gateway/v1/decisions', route => {
    sequence.push('browser decision');
    const { model: router, input, questions } = route.request().postDataJSON();
    expect(router).toBe(model);
    expect(JSON.parse(input)).toEqual(expect.arrayContaining([{ role: 'user', text: 'Route to the specialist' }]));
    expect(questions[0].instructions).toContain('Choose one offered agent');
    expect(questions[0].choices).toHaveLength(2);
    return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: 'remote:specialist' }] } });
  });
  const toolName = 'local_conversations_list_all';
  await page.route('**/test-agents/api/chat', route => {
    const body = route.request().postDataJSON();
    expect(body.workflowType).toBeUndefined();
    expect(body.workflowMetadata).toBeUndefined();
    expect(body.models).toBeUndefined();
    expect(body.agents).toBeUndefined();
    if (!JSON.stringify(body.messages).includes('Route to the specialist')) {
      expect(body.agent.name).toBe('ChatAgent');
      sequence.push('single');
      return route.fulfill(stream('Single reply'));
    }
    expect(body.model).toBe('specialist');
    expect(body.agent).toBeUndefined();
    if (sequence.includes('winner')) {
      expect(JSON.stringify(body.messages)).toContain('output-available');
      expect(JSON.stringify(body.messages)).not.toContain('streaik_client_model_decision');
      sequence.push('winner continuation');
      return route.fulfill(stream('Specialist reply'));
    }
    sequence.push('winner');
    expect(body.tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: toolName })]));
    const toolCallId = 'winner-history';
    const chunks = [{ type: 'start' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId, toolName, input: {}, dynamic: true },
      { type: 'tool-approval-request', toolCallId, approvalId: 'winner-approval', signature: 'fixture-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' }];
    return route.fulfill({ ...stream(''), body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await start(page, [{ id: model, type: 'language' }, { id: model, type: 'decision' }]);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Chat History', exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await routeGroup(page, 'Agents');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await pickChatAgent(page);
  await send(page, 'Run one agent');
  await expect(page.getByText('Single reply', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await expect(settings.getByRole('combobox', { name: 'Workflow', exact: true })).toHaveText('None');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await pickAgents(page, remote.name);
  await send(page, 'Route to the specialist');
  await page.getByRole('dialog', { name: 'Approve tool execution' }).getByRole('button', { name: 'Approve and run', exact: true }).click();
  await expect(page.getByText('Specialist reply', { exact: true })).toBeVisible();
  expect(sequence).toEqual(['single', 'browser decision', 'winner', 'winner continuation']);
});

test('Agents API Chat replays successive local approvals once alongside hosted skills', async ({ page }) => {
  const name = 'Planning Specialist';
  const inline = await inlineSkillBundle({ metadata: { name: 'planning', description: 'A planning checklist.' }, instructions: 'Make a plan.', files: [] });
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [{ id: 'planning', name, providers: ['openai'] }] } }));
  await page.route('**/test-agents/v1/models/planning', route => route.fulfill({ json: { agent: {
    name, description: 'Uses an embedded skill.', instructions: 'Read the planning skill.', model: { id: model },
    tools: [{ type: 'skills', skills: [inline] }],
  } } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));

  const replyId = 'msg_planning';
  const skillId = 'call_hosted_planning';
  const calls = [
    { type: 'tool-input-available', toolCallId: 'call_list', toolName: 'local_conversations_list_all', input: {}, providerExecuted: false, dynamic: true },
    { type: 'tool-input-available', toolCallId: 'call_search', toolName: 'local_conversations_search_text', input: { query: 'planning' }, providerExecuted: false, dynamic: true },
  ];
  let round = 0;
  await page.route('**/test-agents/api/chat', route => {
    const body = route.request().postDataJSON();
    expect(body.model).toBe('planning');
    expect(body.tools).toEqual(expect.arrayContaining(calls.map(({ toolName }) => expect.objectContaining({ name: toolName }))));
    const assistants = body.messages.filter((message: { role: string }) => message.role === 'assistant');
    expect(assistants).toHaveLength(round ? 1 : 0);
    if (round) {
      const { id, metadata, parts } = assistants[0];
      expect(id).toBe(replyId);
      expect(parts.map(({ type }: { type: string }) => type)).toEqual(
        [...Array.from({ length: Math.min(round, 2) }, () => ['step-start', 'dynamic-tool']).flat(), ...(round === 3 ? ['step-start', 'text'] : [])]);
      expect(parts.filter((part: { toolCallId?: string }) => part.toolCallId)).toEqual(calls.slice(0, round).map(({ toolCallId, toolName, input }) =>
        expect.objectContaining({ toolCallId, toolName, input, providerExecuted: false, state: 'output-available',
          output: expect.objectContaining({ structuredContent: expect.any(Object) }),
          approval: { id: `approval_${toolCallId}`, approved: true, signature: `signature_${toolCallId}` } })));
      expect(metadata.providerMetadata.gateway.cost).toBeCloseTo([0, 0.001, 0.003, 0.007][round], 8);
      expect(metadata.usage.totalTokens).toBe([0, 11, 22, 33][round]);
    }
    if (round === 3) expect(body.messages.at(-1)).toMatchObject({ role: 'user', parts: [{ type: 'text', text: 'One follow-up' }] });

    const call = calls[round];
    const text = round === 2 ? 'Finished using both local results.' : 'A fresh reply.';
    const chunks = [{ type: 'start', messageId: round === 3 ? 'msg_followup' : replyId }, { type: 'start-step' },
      ...(round === 0 ? [
        { type: 'tool-input-available', toolCallId: skillId, toolName: 'activate_skill', input: { skill_id: 'planning' },
          providerExecuted: true, dynamic: true, toolMetadata: { streaikHosted: true } },
        { type: 'tool-output-available', toolCallId: skillId, output: 'Planning checklist', providerExecuted: true, dynamic: true },
      ] : []), ...(call ? [call,
        { type: 'tool-approval-request', toolCallId: call.toolCallId, approvalId: `approval_${call.toolCallId}`, signature: `signature_${call.toolCallId}` },
      ] : [{ type: 'text-start', id: 'text' }, { type: 'text-delta', id: 'text', delta: text }, { type: 'text-end', id: 'text' }]),
      { type: 'finish-step' }, { type: 'finish', finishReason: call ? 'tool-calls' : 'stop', messageMetadata: {
        model: 'planning', usage: { totalTokens: (round + 1) * 11 }, providerMetadata: { gateway: { cost: [0.001, 0.002, 0.004, 0.001][round] } },
      } }];
    round++;
    return route.fulfill({ ...stream(''), body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });

  await start(page);
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Chat History', exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await routeGroup(page, 'Agents');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await pickAgents(page, name);
  await send(page, 'Use the planning skill and check two things in local history.');
  const review = page.getByRole('dialog', { name: 'Approve tool execution' });
  await review.getByRole('button', { name: 'Approve and run', exact: true }).click();
  await expect(review.getByRole('tabpanel', { name: 'Input' })).toContainText('planning');
  await review.getByRole('button', { name: 'Approve and run', exact: true }).click();
  const reply = page.getByRole('article', { name: 'Assistant', exact: true });
  await expect(reply.getByText('Finished using both local results.', { exact: true })).toBeVisible();
  await expect(reply).toHaveCount(1);
  const activity = reply.getByRole('region', { name: 'Assistant activity' });
  await expect(activity.getByText('3 of 3', { exact: true })).toBeVisible();
  const previous = activity.getByRole('button', { name: 'Previous activity' });
  await previous.click();
  await previous.click();
  await expect(activity.getByText('activate_skill', { exact: true })).toBeVisible();
  await send(page, 'One follow-up');
  await expect(page.getByText('A fresh reply.', { exact: true })).toBeVisible();
  expect(round).toBe(4);
});

for (const endpoint of ['/api/chat', ...directToolRoutes] as const) test(`single-agent local tools round-trip on ${endpoint}`, async ({ page }) => {
  const toolName = 'local_chart_instructions';
  const toolCallId = 'call_agent_chart';
  let calls = 0;
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  await page.route(`**/test-agents${endpoint}`, route => {
    const body = route.request().postDataJSON();
    expect(body.agent.name).toBe('ChatAgent');
    expect(body.model).toBeUndefined();
    expect(body.tool_choice).toEqual(endpoint === '/v1/messages' ? { type: 'auto' } : endpoint === '/v1/chat/completions' ? 'auto' : undefined);
    const definition = { name: toolName };
    expect(body.tools).toContainEqual(expect.objectContaining(endpoint === '/v1/chat/completions'
      ? { type: 'function', function: expect.objectContaining(definition) }
      : endpoint === '/v1/responses' ? { ...definition, type: 'function', strict: false } : definition));
    const continuation = ++calls > 1;
    if (continuation) {
      if (endpoint === '/api/chat') {
        const part = body.messages.at(-1).parts.find((part: { toolCallId?: string }) => part.toolCallId === toolCallId);
        expect(part).toMatchObject({ state: 'output-available', approval: { id: 'chart-approval', approved: true, signature: 'fixture-signature' } });
        expect(part.output.structuredContent).toBeDefined();
      } else {
        expect(JSON.stringify(body)).not.toContain('approval');
        const result = endpoint === '/v1/responses'
          ? body.input.find((item: { type: string }) => item.type === 'function_call_output')
          : endpoint === '/v1/chat/completions'
          ? body.messages.find((message: { role: string }) => message.role === 'tool')
          : body.messages.flatMap((message: { content: unknown[] }) => message.content).find((item: { type: string }) => item.type === 'tool_result');
        expect(result).toMatchObject(endpoint === '/v1/responses' ? { call_id: toolCallId }
          : endpoint === '/v1/chat/completions' ? { tool_call_id: toolCallId } : { tool_use_id: toolCallId });
        expect(JSON.stringify(body)).toContain(toolName);
        expect(JSON.stringify(result)).toContain('structuredContent');
        expect(JSON.stringify(body)).not.toContain('call_unregistered_tool');
      }
    }
    if (endpoint !== '/api/chat') return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse(endpoint, model,
      continuation ? [] : [{ id: toolCallId, name: toolName, input: {} }, { id: 'call_unregistered_tool', name: 'unregistered_tool', input: {} }],
      'Hosted tool round complete.') });
    if (continuation) return route.fulfill(stream('Hosted tool round complete.'));
    const chunks = [{ type: 'start' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId, toolName, input: {}, dynamic: true },
      { type: 'tool-approval-request', toolCallId, approvalId: 'chart-approval', signature: 'fixture-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' }];
    return route.fulfill({ ...stream(''), body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await start(page);
  await pickChatAgent(page);
  await routeGroup(page, 'Agents');
  await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await expect(settings.getByRole('switch', { name: 'Resource search', exact: true })).toBeDisabled();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Charts', exact: true }).check();
  await expect(settings.getByRole('tab', { name: 'Configuration', exact: true })).toBeEnabled();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await send(page, 'Use the chart tool.');
  const review = page.getByRole('dialog', { name: 'Approve tool execution' });
  if (endpoint === '/api/chat') {
    await expect(review).toBeVisible();
    expect(calls).toBe(1);
    await review.getByRole('button', { name: 'Approve and run', exact: true }).click();
  }
  await expect(page.getByText('Hosted tool round complete.', { exact: true })).toBeVisible();
  await expect(review).toHaveCount(0);
  expect(calls).toBe(2);

  if (endpoint === '/v1/responses') {
    const next = '/v1/chat/completions';
    await page.route(`**/test-agents${next}`, route => {
      const body = route.request().postDataJSON();
      expect(JSON.stringify(body.messages)).not.toContain(toolCallId);
      expect(JSON.stringify(body.messages)).toContain('Use the chart tool.');
      return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse(next, model, [], 'Switched route.') });
    });
    await routeGroup(page, 'Agents');
    await page.getByRole('menuitemradio', { name: next, exact: true }).click();
    await send(page, 'Follow up on a different route.');
    await expect(page.getByText('Switched route.', { exact: true })).toBeVisible();
  }
});

test('Agents API Chat does not run a local tool without a backend approval', async ({ page }) => {
  let calls = 0;
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  await page.route('**/test-agents/api/chat', route => {
    expect(++calls).toBe(1);
    expect(route.request().postDataJSON().tools).toContainEqual(expect.objectContaining({ name: 'local_chart_instructions' }));
    const chunks = [{ type: 'start' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId: 'call_missing_approval', toolName: 'local_chart_instructions', input: {}, dynamic: true },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' }];
    return route.fulfill({ ...stream(''), body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await start(page);
  await pickChatAgent(page);
  await routeGroup(page, 'Agents');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Charts', exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await send(page, 'Use the chart tool.');
  await expect(page.getByText('The gateway did not return an approval for this client tool.', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Approve tool execution' })).toHaveCount(0);
  expect(calls).toBe(1);
});

for (const approve of [true, false]) test(`Agents Responses submits the backend MCP decision once (approve: ${approve})`, async ({ page }) => {
  const endpoint = '/v1/responses';
  const item = { type: 'mcp_approval_request', id: 'mcpr_agent_inventory', name: 'lookup', server_label: 'inventory', arguments: '{"sku":"A1"}' };
  const decision = { type: 'mcp_approval_response', approval_request_id: item.id, approve };
  let calls = 0;
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  await page.route(`**/test-agents${endpoint}`, route => {
    const body = route.request().postDataJSON();
    expect(body.agent.name).toBe('ChatAgent');
    expect(body.streaik_mcp_approvals).toBeUndefined();
    const mcpItems = body.input.filter((entry: { type?: string }) => entry.type?.startsWith('mcp_'));
    if (++calls === 1) {
      expect(mcpItems).toEqual([]);
      const response = { id: 'resp_agent_approval', created_at: 1, model, status: 'completed', output: [item],
        usage: { input_tokens: 5, output_tokens: 0, total_tokens: 5 } };
      // Agents emits the finished approval item without an output-item-added event.
      const frames = [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }];
      return route.fulfill({ contentType: 'text/event-stream', body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
    }
    expect(mcpItems).toEqual(calls === 2 ? [decision] : []);
    return route.fulfill({ contentType: 'text/event-stream', body: nativeToolSse(endpoint, model, [],
      calls === 2 ? 'MCP decision received.' : 'MCP follow-up.') });
  });
  await start(page);
  await pickChatAgent(page);
  await routeGroup(page, 'Agents');
  await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
  await send(page, 'Look up A1.');
  const review = page.getByRole('dialog', { name: 'Approve tool execution' });
  await expect(review.getByRole('tabpanel', { name: 'Input' })).toContainText('A1');
  await expect(review).toHaveCount(1);
  expect(calls).toBe(1);
  await review.getByRole('button', { name: approve ? 'Approve and run' : 'Decline', exact: true }).click();
  await expect(page.getByText('MCP decision received.', { exact: true })).toBeVisible();
  await expect(review).toHaveCount(0);
  await send(page, 'Follow up on the lookup.');
  await expect(page.getByText('MCP follow-up.', { exact: true })).toBeVisible();
  expect(calls).toBe(3);
});

test('hosted workflows are opt-in; explicit Decisions skips browser routing', async ({ page }) => {
  let hostedTurns = 0;
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  await page.route('**/gateway/v1/decisions', () => { throw new Error('Unexpected browser decision'); });
  await page.route('**/test-agents/api/chat', route => {
    hostedTurns++;
    const body = route.request().postDataJSON();
    expect(body.workflowType).toBe('decisions');
    expect(body.workflowMetadata).toEqual({ decisions: { model } });
    expect(body.agents.map(({ name }: { name: string }) => name)).toEqual(['ChatAgent', 'WelcomeMessageAgent']);
    return route.fulfill(stream('Hosted workflow reply'));
  });
  await start(page, [{ id: model, type: 'language' }, { id: model, type: 'decision' }]);
  const openSettings = () => page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const workflow = () => settings.getByRole('combobox', { name: 'Workflow', exact: true });
  const close = () => settings.getByRole('button', { name: 'Close', exact: true }).click();
  await openSettings();
  await expect(workflow()).toHaveCount(0);
  await close();
  await routeGroup(page, 'Agents');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await pickAgents(page, 'ChatAgent', 'WelcomeMessageAgent');
  await expect(agentPicker(page)).toHaveText('ChatAgent, WelcomeMessageAgent');
  await page.getByRole('button', { name: 'Clear agent selection', exact: true }).click();
  await expect(agentPicker(page)).toHaveText('Select agents');
  await pickAgents(page, 'ChatAgent', 'WelcomeMessageAgent');
  await openSettings();
  const orchestration = settings.locator('section').filter({ has: page.getByRole('heading', { name: 'Orchestration', exact: true }) });
  await expect(orchestration).toBeVisible();
  await expect(orchestration.locator('p:not([role="status"])')).toHaveCount(0);
  await expect(workflow()).toHaveText('None');
  await workflow().click();
  for (const name of ['None', 'Sequential', 'Concurrent', 'Handoff', 'Group Chat', 'Magentic', 'Decisions'])
    await expect(page.getByRole('option', { name, exact: true })).toBeVisible();
  await page.getByRole('option', { name: 'Handoff', exact: true }).click();
  await expect(orchestration.getByRole('combobox', { name: 'Starting agent', exact: true })).toBeVisible();
  await expect(orchestration.locator('p:not([role="status"])')).toHaveCount(0);
  await workflow().click();
  await page.getByRole('option', { name: 'Magentic', exact: true }).click();
  await expect(orchestration.getByRole('combobox', { name: 'Manager agent', exact: true })).toBeVisible();
  await workflow().click();
  await page.getByRole('option', { name: 'Decisions', exact: true }).click();
  await close();
  await send(page, 'Run explicit Decisions');
  await expect(page.getByText('Hosted workflow reply', { exact: true })).toBeVisible();
  await routeGroup(page, 'Gateway');
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await openSettings();
  await expect(workflow()).toHaveCount(0);
  expect(hostedTurns).toBe(1);
});

test('browser Gateway chat runs the winning agent only after a valid, uncancelled decision', async ({ page }) => {
  let decisions = 0;
  let chatRequests = 0;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/api/chat', route => {
    const body = JSON.stringify(route.request().postDataJSON());
    if (!body.includes('Route these agents')) return route.fulfill(stream('Welcome'));
    chatRequests++;
    expect(body).toContain('Write a very short, friendly');
    expect(body).not.toContain('streaik_client_model_decision');
    return route.fulfill(stream('Gateway winner reply'));
  });
  await page.route('**/gateway/v1/decisions', async route => {
    decisions++;
    if (decisions === 1) return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: 'not-offered' }] } });
    const key = route.request().postDataJSON().questions[0].choices[1].value;
    if (decisions === 2) await wait;
    await route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: key }] } }).catch(() => {});
  });
  await start(page, [{ id: model, type: 'language' }, { id: model, type: 'decision' }]);
  await pickAgents(page, 'ChatAgent', 'WelcomeMessageAgent');
  await send(page, 'Route these agents');
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  expect(chatRequests).toBe(0);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(() => decisions).toBe(2);
  const stop = page.getByRole('button', { name: 'Stop', exact: true });
  await stop.click();
  release();
  await expect(stop).toBeHidden();
  await expect(agentPicker(page)).toBeEnabled();
  expect(chatRequests).toBe(0);
  await send(page, 'Route these agents now');
  await expect(page.getByText('Gateway winner reply', { exact: true })).toBeVisible();
  expect(decisions).toBe(3);
  expect(chatRequests).toBe(1);
});

test('agent picker groups by owner, then each tag, then Central or Local', async ({ page }) => {
  await page.addInitScript(() => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik.agents.v1:${scope}`;
    const local = [
      { id: 'alpha', definition: { name: 'alpha Desk', owned_by: ' Workspace ', tags: ['Ignored'] } },
      { id: 'shared', definition: { name: 'Shared Agent', tags: [' Ops ', 'Ops', '', 'Support'] } },
    ].map(({ id, definition }) => ({ id, definition: { description: 'Test agent', instructions: 'Answer briefly.', ...definition } }));
    localStorage.setItem(key, JSON.stringify({ version: 1, assignments: {}, overrides: [], local }));
  });
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [
    { id: 'zulu-desk', name: 'Zulu Desk', owned_by: 'Workspace', tags: ['Ignored'], providers: ['openai'] },
    { id: 'beta-ops', name: 'beta Ops', owned_by: ' ', tags: ['Ops', 42], providers: ['openai'] },
    { id: 'zulu-central', name: 'Zulu Central', providers: ['openai'] },
    { id: 'alpha-central', name: 'alpha Central', tags: [' '], providers: ['openai'] },
  ] } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  await start(page);
  await agentPicker(page).click();
  const popup = page.getByRole('dialog', { name: 'Agent', exact: true });
  const list = popup.getByRole('listbox');
  const group = (name: string) => list.getByRole('group', { name, exact: true });
  await expect(group('Workspace').getByRole('option')).toHaveText(['alpha Desk', 'Zulu Desk']);
  await expect(group('Ops').getByRole('option')).toHaveText(['beta Ops', 'Shared Agent']);
  await expect(group('Support').getByRole('option')).toHaveText('Shared Agent');
  await expect(group('Central').getByRole('option')).toHaveText(['alpha Central', 'Zulu Central']);
  await expect(group('Local').getByRole('option', { name: 'ChatAgent', exact: true })).toBeVisible();
  await expect(group('Ignored')).toHaveCount(0);
  await expect(list.getByRole('group')).toHaveCount(5);

  const search = popup.getByRole('combobox', { name: 'Search agents', exact: true });
  await search.fill('Shared Agent');
  const opsId = await group('Ops').getByRole('option').getAttribute('id');
  const supportId = await group('Support').getByRole('option').getAttribute('id');
  expect(opsId).not.toBe(supportId);
  await expect(search).toHaveAttribute('aria-activedescendant', opsId!);
  await search.press('ArrowDown');
  await expect(search).toHaveAttribute('aria-activedescendant', supportId!);
  await search.press('Enter');
  await expect(agentPicker(page)).toHaveText('Shared Agent');
  const clear = page.getByRole('button', { name: 'Clear agent selection', exact: true });
  await agentPicker(page).press('Tab');
  await expect(clear).toBeFocused();
  await page.keyboard.press('Space');
  await expect(agentPicker(page)).toHaveText('Select an agent');
  await expect(agentPicker(page)).toBeFocused();
  await expect(clear).toHaveCount(0);
});

test('agent mode defaults to Gateway API Chat and still offers four hosted routes', async ({ page }) => {
  await page.route('**/test-agents/v1/models', async route => {
    expect(await route.request().headerValue('x-provider-filter')).toBe('openai');
    expect(await route.request().headerValue('x-openai-key')).toBeNull();
    await route.fulfill({ json: { data: [] } });
  });
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  await page.route('**/test-agents/api/chat', async route => {
    expect(await route.request().headerValue('x-openai-key')).toBe(key);
    const body = route.request().postDataJSON();
    expect(body.agent).toMatchObject({ name: 'ChatAgent', instructions: 'Chat' });
    expect(body.tools).toBeUndefined();
    await route.fulfill(stream('Hosted reply'));
  });
  await start(page);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Run the hosted agent');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await pickChatAgent(page);
  await routeGroup(page, 'Gateway');
  await expect(page.getByRole('menuitemradio', { name: '/api/chat', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: 'Route', exact: true })).toBeHidden();
  await routeGroup(page, 'Agents');
  await expect(page.getByRole('menuitemradio', { name: '/api/chat', exact: true })).toHaveAttribute('aria-checked', 'false');
  await expectConversationalRoutes(page);
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await send(page, 'Run the hosted agent');
  await expect(page.getByText('Hosted reply', { exact: true })).toBeVisible();
  await chatMode(page, 'Model').click();
  await expect(page.getByRole('button', { name: 'Model', exact: true })).toBeVisible();
  await chatMode(page, 'Agent').click();
  await expect(agentPicker(page)).toHaveText('ChatAgent');
});

test('the default OpenAIAgent discovers Luna Decisions on Gateway API Chat', async ({ page }) => {
  const name = 'OpenAIAgent';
  const sol = 'openai/gpt-6.1-sol';
  const terra = 'openai/gpt-6.1-terra';
  const configured = [sol, terra, 'openai/gpt-5.6-luna', 'openai/chat-latest', model];
  // The web checkout can run independently. A combined checkout can also exercise the shipped definition verbatim.
  const definitionPath = process.env.STREAIK_OPENAI_AGENT_DEFINITION;
  const agent = definitionPath ? JSON.parse(readFileSync(definitionPath, 'utf8')) : {
    name, description: 'Has access to all OpenAI capabilities.', instructions: 'You are OpenAIAgent.',
    models: configured.map(id => ({ id })),
  };
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [{ id: name, name, providers: ['openai'] }] } }));
  await page.route(`**/test-agents/v1/models/${name}`, route => route.fulfill({ json: { id: name, agent } }));
  await page.route('**/test-agents/api/chat', route => route.abort());
  const sequence: string[] = [];
  await page.route('**/gateway/api/decisions', route => {
    sequence.push('decisions');
    const body = route.request().postDataJSON();
    expect(body.model).toBe(model);
    expect(Object.keys(body.questions.chat_model.criteria)).toEqual(configured);
    expect(JSON.parse(body.state).conversation.at(-1).text).toBe('bro');
    return route.fulfill({ json: { answers: { chat_model: { type: 'choice', choice: terra } } } });
  });
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    if (!body.messages.some(({ role, parts }: { role: string; parts: { text?: string }[] }) =>
      role === 'user' && parts.some(part => part.text === 'bro'))) return route.fulfill(stream('Welcome'));
    sequence.push('chat');
    expect(body.model).toBe(terra);
    expect(body.agent).toBeUndefined();
    return route.fulfill(stream('OpenAI routed reply'));
  });
  await start(page, [...configured.map(id => ({ id, type: 'language' })), { id: model, type: 'decision' }]);
  await agentPicker(page).click();
  await page.getByRole('option', { name, exact: true }).click();
  await routeGroup(page, 'Decisions');
  await page.getByRole('menuitemradio', { name: '/api/decisions', exact: true }).click();
  await send(page, 'bro');
  await expect(page.getByText('OpenAI routed reply', { exact: true })).toBeVisible();
  expect(sequence).toEqual(['decisions', 'chat']);
});

test('agent mode falls back to browser-run Gateway when the configured agent backend is offline', async ({ page }) => {
  let decisions = 0;
  await page.route('**/test-agents/v1/models', route => route.abort());
  await page.route('**/gateway/*/decisions', route => { decisions++; return route.abort(); });
  await page.route('**/gateway/api/chat', async route => {
    const body = route.request().postDataJSON();
    if (!JSON.stringify(body.messages).includes('Run the browser agent')) return route.fulfill(stream('Welcome'));
    expect(body.agent).toBeUndefined();
    expect(body.model).toBe(model);
    expect(body.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'system' })]));
    await route.fulfill(stream('Browser reply'));
  });
  await start(page, [{ id: model, type: 'language' }, { id: model, type: 'decision' }]);
  await expect(page.getByText('Agent backend unavailable. Using a browser route.')).toBeVisible();
  await pickChatAgent(page);
  await routeGroup(page, 'Gateway');
  await expect(page.getByRole('menuitemradio', { name: '/api/chat', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expectConversationalRoutes(page);
  await page.getByRole('menuitemradio', { name: '/api/chat', exact: true }).click();
  await send(page, 'Run the browser agent');
  await expect(page.getByText('Browser reply', { exact: true })).toBeVisible();
  expect(decisions).toBe(0);
});

test('browser agents send Hosted MCP without browser discovery and keep Client MCP in the same turn', async ({ page }) => {
  const publicUrl = `${app}/agent-public-mcp`;
  const manualUrl = `${app}/agent-manual-mcp`;
  const clientUrl = `${app}/agent-client-mcp`;
  const publicMcp = { server_label: 'Public MCP', server_url: publicUrl, server_description: 'Look up inventory',
    allowed_tools: { tool_names: ['lookup'], read_only: true }, require_approval: { never: { read_only: true } },
    allowed_callers: ['direct'], defer_loading: true };
  const agent = { name: 'Mixed MCP Agent', description: 'Finds inventory.', instructions: 'Answer briefly.', model: { id: model }, tools: [
    { type: 'mcp', execution: 'server', namespace: true, ...publicMcp },
    { type: 'mcp', execution: 'server', server_label: 'Manual MCP', server_url: manualUrl, headers: { Authorization: 'agent-placeholder' } },
    { type: 'mcp', execution: 'client', server_label: 'Client MCP', server_url: clientUrl },
  ] };
  await page.addInitScript(({ agent }) => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, assignments: {}, overrides: [],
      local: [{ id: 'mixed', definition: agent }] }));
  }, { agent });
  const browserMethods: string[] = [];
  await page.route(clientUrl, route => {
    const { id, method } = route.request().postDataJSON();
    browserMethods.push(method);
    const result = method === 'server/discover' ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
      : { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [{ name: 'client_lookup', inputSchema: { type: 'object' } }] };
    return route.fulfill({ json: { jsonrpc: '2.0', id, result } });
  });
  const hostedBrowserRequests: string[] = [];
  for (const endpoint of [publicUrl, manualUrl]) await page.route(endpoint, route => {
    hostedBrowserRequests.push(endpoint);
    return route.abort();
  });
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  let sent = 0;
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    if (!JSON.stringify(body.messages).includes('Check inventory')) return route.fulfill(stream('Welcome'));
    sent++;
    expect(body.agent).toBeUndefined();
    expect(body.agentMcpCredentials).toBeUndefined();
    expect(body.tools.filter((tool: { name: string }) => tool.name === 'mcp')).toEqual([
      { name: 'mcp', inputSchema: { type: 'object', mcp: publicMcp } },
      { name: 'mcp', inputSchema: { type: 'object', mcp: {
        server_label: 'Manual MCP', server_url: manualUrl, headers: { authorization: 'Bearer manual-fixture' },
      } } },
    ]);
    expect(body.tools.some((tool: { name: string }) => tool.name.endsWith('_client_lookup'))).toBe(true);
    expect(JSON.stringify(body.messages)).not.toContain('manual-fixture');
    return route.fulfill(stream('Mixed MCP reply'));
  });

  await start(page);
  await agentPicker(page).click();
  await page.getByRole('option', { name: agent.name, exact: true }).click();
  await send(page, 'Missing credentials');
  await expect(page.getByText(/Credentials for MCP server “Manual MCP” are unavailable/)).toBeVisible();
  expect(sent).toBe(0);

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'API keys', exact: true }).click();
  const vault = settings.getByRole('region', { name: 'Vault', exact: true });
  await vault.getByRole('button', { name: 'Enable', exact: true }).click();
  await vault.getByLabel('Password', { exact: true }).fill('agent-mcp-fixture-password');
  await vault.getByLabel('Confirm password', { exact: true }).fill('agent-mcp-fixture-password');
  await vault.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(vault.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'Add to message', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Model Context', exact: true }).press('ArrowRight');
  await page.getByRole('menuitem', { name: 'More…', exact: true }).click();
  const context = page.getByRole('dialog', { name: 'Model Context', exact: true });
  await context.getByRole('tab', { name: 'Installed', exact: true }).click();
  async function install(name: string, url: string, authorization?: string) {
    await context.getByRole('button', { name: 'Add by URL' }).click();
    const editor = page.getByRole('dialog', { name: 'Add MCP server' });
    await editor.getByLabel('Name', { exact: true }).fill(name);
    await editor.getByLabel('URL', { exact: true }).fill(url);
    if (authorization) {
      await editor.getByRole('button', { name: 'Add header' }).click();
      await editor.getByLabel('Header name').fill('Authorization');
      await editor.getByLabel('Header value').fill(authorization);
    }
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor).toHaveCount(0);
  }
  await install('Client MCP', clientUrl);
  await install('Manual MCP', manualUrl, 'Bearer manual-fixture');
  await context.getByRole('switch', { name: 'Manual MCP', exact: true }).check();
  await context.getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(() => browserMethods).toEqual(['server/discover', 'tools/list']);
  await send(page, 'Check inventory');
  await expect(page.getByText('Mixed MCP reply', { exact: true })).toBeVisible();
  expect(sent).toBe(1);
  expect(hostedBrowserRequests).toEqual([]);
});

test('agent auto-connect uses catalog MCPs without installing and prompts only for manual credentials', async ({ page }) => {
  const site = 'http://localhost:15174';
  const catalog = `${site}/entra-mcp-registry-fixture`;
  const publicUrl = `${site}/catalog-public`;
  const entraUrl = `${site}/gateway/ai-images`;
  const manualUrl = `${site}/catalog-manual`;
  const agent = { name: 'Catalog MCP Agent', description: 'Uses catalog tools.', instructions: 'Use these tools.', model: { id: model }, tools: [
    { type: 'mcp', server_label: 'Public catalog MCP', server_url: publicUrl, allowed_tools: ['public_lookup'], required: true },
    { type: 'mcp', execution: 'client', server_label: 'Entra catalog MCP', server_url: entraUrl, required: true },
    { type: 'mcp', server_label: 'Manual catalog MCP', server_url: manualUrl },
    { type: 'mcp', server_label: 'Duplicate public MCP', server_url: publicUrl },
  ] };
  await page.route(url => url.origin === site && url.pathname === '/src/auth.ts', route => route.fulfill({
    contentType: 'application/javascript', body: `export const readMcpScopes = () => undefined;
    export async function createEntraAuth() {
      return {
        getAccount: () => ({ homeAccountId: 'catalog-account', environment: 'test', tenantId: 'test', name: 'Test User' }),
        headers: async () => ({ Authorization: 'Bearer gateway-catalog-fixture' }), sessionVersion: () => 1,
      };
    }`,
  }));
  await page.addInitScript(({ agent }) => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'entra:test:test:catalog-account']);
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, assignments: {}, overrides: [],
      local: [{ id: 'catalog-agent', definition: agent }] }));
  }, { agent });
  await page.route(faviconEndpoint, route => route.fulfill(iconResponse));
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: model, type: 'language' }] } }));
  // Keep the connection retry isolated from host catalog failures; this fixture pages the standalone registry.
  for (const base of ['/gateway', '/entra-agents-fixture']) {
    await page.route(`${site}${base}/v0.1/servers`, route => route.fulfill({ json: { servers: [] } }));
  }
  const catalogPages: string[] = [];
  const entry = (name: string, url: string, requiresEntra = false, headers?: object[]) => ({ server: { name: `fixture.test/${name}`,
    remotes: [{ type: 'streamable-http', url, headers }], ...(requiresEntra && { _meta: { 'net.streaik/entra-protected-remotes': [url] } }) } });
  await page.route(`${catalog}**`, route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor') ?? 'first';
    catalogPages.push(cursor);
    return route.fulfill({ json: cursor === 'first' ? { servers: [entry('managed', entraUrl, true), entry('manual', manualUrl, false,
      [{ name: 'x-api-key', isRequired: true, isSecret: true }])], metadata: { nextCursor: 'second' } }
      : { servers: [entry('public', publicUrl), entry('unrequested', `${site}/not-on-agent`)] } });
  });
  const unexpected: string[] = [];
  for (const url of [manualUrl, `${site}/not-on-agent`]) await page.route(url, route => {
    unexpected.push(url);
    return route.abort();
  });
  const entraRequests: (string | null)[] = [];
  let publicDiscoveries = 0;
  let toolCalls = 0;
  for (const url of [publicUrl, entraUrl]) await page.route(url, async route => {
    const { id, method, params } = route.request().postDataJSON();
    const auth = await route.request().headerValue('authorization');
    if (url === entraUrl) {
      entraRequests.push(auth);
      if (!auth) return route.fulfill({ status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
      expect(auth).toBe('Bearer gateway-catalog-fixture');
    } else {
      expect(auth).toBeNull();
      if (method === 'server/discover' && ++publicDiscoveries === 1) return route.fulfill({ status: 503 });
    }
    const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    if (method === 'server/discover') return reply({ supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
    if (method === 'tools/list') return reply({ resultType: 'complete', ttlMs: 0, cacheScope: 'private',
      tools: (url === entraUrl ? ['entra_lookup'] : ['public_lookup', 'hidden_lookup']).map(name => ({ name, inputSchema: { type: 'object' } })) });
    expect(method).toBe('tools/call');
    expect(params.name).toBe('public_lookup');
    toolCalls++;
    return reply({ resultType: 'complete', content: [{ type: 'text', text: 'Catalog tool result' }] });
  });

  const toolCallId = 'catalog-tool';
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    const names: string[] = body.tools?.map((tool: { name: string }) => tool.name) ?? [];
    expect(body.agent).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('gateway-catalog-fixture');
    const transcript = JSON.stringify(body.messages);
    if (transcript.includes('After switching agents')) {
      expect(names.some(name => name.endsWith('_public_lookup') || name.endsWith('_entra_lookup'))).toBe(false);
      return route.fulfill(stream('Switched agent reply'));
    }
    if (!transcript.includes('Use catalog tools')) return route.fulfill(stream('Welcome'));
    expect(names.filter(name => name.endsWith('_public_lookup'))).toHaveLength(1);
    expect(names.filter(name => name.endsWith('_entra_lookup'))).toHaveLength(1);
    expect(names.some(name => name === 'mcp' || name.endsWith('_hidden_lookup'))).toBe(false);
    if (transcript.includes(toolCallId)) {
      expect(transcript).toContain('Catalog tool result');
      const reply = stream('Catalog reply');
      return route.fulfill({ ...reply, body: reply.body.replace(/^data: [^\n]+\n\n/, '') });
    }
    const chunks = [{ type: 'start', messageId: 'catalog-answer' }, { type: 'start-step' },
      { type: 'tool-input-available', toolCallId, toolName: names.find(name => name.endsWith('_public_lookup')), input: {}, dynamic: true },
      { type: 'tool-approval-request', toolCallId, approvalId: 'catalog-approval', signature: 'fixture-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' }];
    return route.fulfill({ ...stream(''), body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });

  await page.goto(site);
  await chatMode(page, 'Agent').click();
  await pickAgents(page, agent.name);
  const manualNotice = page.getByText('Configure credentials in Model Context for: Manual catalog MCP', { exact: true });
  await expect(manualNotice).toBeVisible();
  await expect(page.getByText(/Could not connect to the agent’s MCP servers: Public catalog MCP/)).toBeVisible();
  const retry = page.getByRole('button', { name: 'Retry connection', exact: true });
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Use catalog tools');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(manualNotice).toBeVisible();
  await send(page, 'Use catalog tools');
  await page.getByRole('dialog', { name: 'Approve tool execution' }).getByRole('button', { name: 'Approve and run' }).click();
  await expect(page.getByText('Catalog reply', { exact: true })).toBeVisible();
  expect(toolCalls).toBe(1);
  expect(entraRequests).toEqual([null, 'Bearer gateway-catalog-fixture', 'Bearer gateway-catalog-fixture']);
  expect(catalogPages).toEqual(['first', 'second']);
  expect(unexpected).toEqual([]);
  const saved = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('streaik.mcp.servers:')));
  expect(saved).toEqual([]);

  await pickChatAgent(page);
  await expect(manualNotice).toBeHidden();
  await send(page, 'After switching agents');
  await expect(page.getByText('Switched agent reply', { exact: true })).toBeVisible();
});

test('browser Gateway agents route dual-use IDs once per turn and keep the winning model settings', async ({ page }) => {
  const alternate = 'openai/gpt-5-mini';
  const agent = { name: 'Routing agent', description: 'Selects an answer model.', instructions: 'Answer concisely.', models: [
    { id: model, type: 'language', providerMetadata: { service_tier: 'flex' } },
    { id: alternate, type: 'language', providerMetadata: { service_tier: 'priority' } },
  ] };
  await page.addInitScript(definition => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    const key = `streaik.agents.v1:${scope}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, assignments: {}, overrides: [],
      local: [{ id: 'routing', definition }] }));
  }, agent);
  await page.route('**/test-agents/v1/models', route => route.abort());
  const sequence: string[] = [];
  await page.route('**/gateway/v1/decisions', route => {
    sequence.push('v1 decision');
    const body = route.request().postDataJSON();
    expect(body.model).toBe(model);
    expect(JSON.parse(body.input)).toEqual({ agent: { name: agent.name, description: agent.description, instructions: agent.instructions },
      conversation: [{ role: 'user', text: 'Route this agent turn' }] });
    expect(body.questions[0].choices.map(({ value }: { value: string }) => value)).toEqual([model, alternate]);
    return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: alternate }] } });
  });
  await page.route('**/gateway/api/decisions', route => {
    sequence.push('api decision');
    const body = route.request().postDataJSON();
    expect(Object.keys(body.questions.chat_model.criteria)).toEqual([model, alternate]);
    return route.fulfill({ json: { answers: { chat_model: { type: 'choice', choice: 'openai/not-offered' } } } });
  });
  const toolName = 'local_conversations_list_all';
  await page.route('**/gateway/api/chat', route => {
    const body = route.request().postDataJSON();
    const lastUser = body.messages.findLast(({ role }: { role: string }) => role === 'user');
    const text = lastUser?.parts[0]?.text;
    if (!['Route this agent turn', 'Use fallback', 'Skip routing'].includes(text)) return route.fulfill(stream('Welcome'));
    expect(body.agent).toBeUndefined();
    expect(body.decision).toBeUndefined();
    expect(JSON.stringify(body.messages)).not.toContain('streaik_client_model_decision');
    if (text !== 'Route this agent turn') {
      sequence.push(text);
      expect(body).toMatchObject({ model, providerMetadata: { openai: { service_tier: 'flex' } } });
      return route.fulfill(stream(text === 'Use fallback' ? 'Fallback reply' : 'Unrouted reply'));
    }
    expect(body).toMatchObject({ model: alternate, providerMetadata: { openai: { service_tier: 'priority' } } });
    if (sequence.includes('chat')) {
      sequence.push('continuation');
      expect(JSON.stringify(body.messages)).toContain('output-available');
      return route.fulfill(stream('Routed reply'));
    }
    sequence.push('chat');
    expect(body.tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: toolName })]));
    const toolCallId = 'history-call';
    const chunks = [{ type: 'start' }, { type: 'start-step' },
      { type: 'reasoning-start', id: 'history-reasoning' },
      { type: 'reasoning-delta', id: 'history-reasoning', delta: 'Check chat history.' },
      { type: 'reasoning-end', id: 'history-reasoning' },
      { type: 'tool-input-available', toolCallId, toolName, input: {}, dynamic: true },
      { type: 'tool-approval-request', toolCallId, approvalId: 'review-history', signature: 'fixture-signature' },
      { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' }];
    return route.fulfill({ ...stream(''), body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await start(page, [{ id: model, name: 'Luna router', type: 'decision' }, { id: model, name: 'Luna answer', type: 'language' },
    { id: alternate, name: 'Mini answer', type: 'language' }]);
  await pickAgents(page, agent.name);
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: /^Tools(?: \(\d+\))?$/ }).click();
  await settings.getByRole('tab', { name: 'Local', exact: true }).click();
  await settings.getByRole('switch', { name: 'Chat History', exact: true }).check();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await send(page, 'Route this agent turn');
  await page.getByRole('dialog', { name: 'Approve tool execution' }).getByRole('button', { name: 'Approve and run', exact: true }).click();
  await expect(page.getByText('Routed reply', { exact: true })).toBeVisible();
  const activity = page.getByRole('article').filter({ hasText: 'Routed reply' }).getByRole('region', { name: 'Assistant activity' });
  await expect(activity).toHaveCount(1);
  await expect(activity).toContainText('2 of 2');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const outputSettings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await outputSettings.getByRole('tab', { name: 'Chat', exact: true }).click();
  await outputSettings.getByRole('switch', { name: 'Show decisions', exact: true }).check();
  await outputSettings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(activity).toHaveCount(1);
  await expect(activity).toContainText('3 of 3');
  await expect(activity.getByText(toolName, { exact: true })).toBeVisible();
  const previous = activity.getByRole('button', { name: 'Previous activity' });
  await previous.click();
  await expect(activity).toContainText('Check chat history.');
  await previous.click();
  await expect(activity).toContainText('1 of 3');
  await expect(activity.getByText('Decision', { exact: true })).toBeVisible();
  await expect(activity.getByRole('tabpanel', { name: 'Input', exact: true })).toContainText('/v1/decisions');
  expect(sequence).toEqual(['v1 decision', 'chat', 'continuation']);

  await routeGroup(page, 'Decisions');
  await page.getByRole('menuitemradio', { name: '/api/decisions', exact: true }).click();
  await send(page, 'Use fallback');
  await expect(page.getByText('Fallback reply', { exact: true })).toBeVisible();
  const fallback = page.getByRole('article').filter({ hasText: 'Fallback reply' }).getByRole('region', { name: 'Assistant activity' });
  await expect(fallback.getByText('Fallback used', { exact: true })).toBeVisible();
  await expect(fallback.getByRole('button', { name: 'Previous activity' })).toHaveCount(0);
  await fallback.getByRole('tab', { name: 'Output', exact: true }).click();
  await expect(fallback.getByRole('tabpanel', { name: 'Output', exact: true })).toContainText(model);
  await routeGroup(page, 'Decisions');
  await page.getByRole('menuitemradio', { name: 'Off', exact: true }).click();
  await send(page, 'Skip routing');
  await expect(page.getByText('Unrouted reply', { exact: true })).toBeVisible();
  expect(sequence).toEqual(['v1 decision', 'chat', 'continuation', 'api decision', 'Use fallback', 'Skip routing']);

  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('article', { name: agent.name, exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByRole('tab', { name: 'Models', exact: true }).click();
  await editor.getByRole('button', { name: 'Add model', exact: true }).click();
  await editor.getByRole('option', { name: `Luna router (${model})`, exact: true }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  const { origins } = await page.context().storageState();
  const saved = origins.flatMap(({ localStorage }) => localStorage).find(({ name }) => name.startsWith('streaik.agents.v1:'));
  expect(saved && JSON.parse(saved.value).local[0].definition).toEqual({ ...agent, models: [...agent.models, { id: model, type: 'decision' }] });
});

test('an agent with a saved Responses route defaults to Gateway Responses and sends the Decisions winner', async ({ page }) => {
  const alternate = 'openai/gpt-5-mini';
  const name = 'Responses routing agent';
  await page.addInitScript(({ name, model, alternate }) => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, assignments: {}, overrides: [], local: [{
      id: 'responses-router', definition: { name, description: 'Routes Responses turns.', instructions: 'Answer concisely.', transport: 'v1/responses', models: [
        { id: model, type: 'language', providerMetadata: { service_tier: 'flex' } },
        { id: alternate, type: 'language', providerMetadata: { service_tier: 'priority' } },
      ] },
    }] }));
  }, { name, model, alternate });
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  const sequence: string[] = [];
  for (const endpoint of ['/v1/decisions', '/api/decisions']) {
    await page.route(`**/gateway${endpoint}`, async route => {
      sequence.push(endpoint);
      const body = route.request().postDataJSON();
      expect(body.model).toBe(model);
      expect(await route.request().headerValue('x-openai-key')).toBe(key);
      if (endpoint === '/v1/decisions') {
        expect(body.questions[0].choices.map(({ value }: { value: string }) => value)).toEqual([model, alternate]);
        expect(JSON.parse(body.input).conversation.at(-1).text).toBe('First Responses turn');
        return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: alternate }] } });
      }
      expect(Object.keys(body.questions.chat_model.criteria)).toEqual([model, alternate]);
      expect(JSON.parse(body.state).conversation.at(-1).text).toBe('Second Responses turn');
      return route.fulfill({ json: { answers: { chat_model: { type: 'choice', choice: alternate } } } });
    });
  }
  let replies = 0;
  await page.route('**/gateway/v1/responses', route => {
    const body = route.request().postDataJSON();
    const turn = ++replies;
    const answerModel = turn === 3 ? model : alternate;
    sequence.push(`/v1/responses:${answerModel}`);
    expect(body).toMatchObject({ model: answerModel, service_tier: turn === 3 ? 'flex' : 'priority' });
    expect(body.agent).toBeUndefined();
    expect(JSON.stringify(body.input)).not.toContain('streaik_client_model_decision');
    const response = { id: `resp_${turn}`, created_at: 1, model: answerModel, usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } };
    const item = { type: 'message', id: `msg_${turn}`, role: 'assistant', status: 'in_progress', content: [] };
    const text = `Responses reply ${turn}`;
    const frames = [{ type: 'response.created', response },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: text },
      { type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] } },
      { type: 'response.completed', response }];
    return route.fulfill({ contentType: 'text/event-stream', body: frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join('') });
  });
  await start(page, [{ id: model, type: 'decision' }, { id: alternate, type: 'language' }, { id: model, type: 'language' }]);
  await agentPicker(page).click();
  await page.getByRole('option', { name, exact: true }).click();
  for (const [index, [endpoint, prompt]] of [
    ['/v1/decisions', 'First Responses turn'], ['/api/decisions', 'Second Responses turn'], ['Off', 'Third Responses turn'],
  ].entries()) {
    await routeGroup(page, 'Decisions');
    await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
    await send(page, prompt);
    await expect(page.getByText(`Responses reply ${index + 1}`, { exact: true })).toBeVisible();
  }
  expect(sequence).toEqual(['/v1/decisions', `/v1/responses:${alternate}`, '/api/decisions', `/v1/responses:${alternate}`, `/v1/responses:${model}`]);
});

for (const mode of ['Default', 'Explicit', 'Direct', 'Agents'] as const) test(`Route decision respects an agent chat's ${mode} route`, async ({ page }) => {
  const name = 'Route test agent';
  const endpoint = '/v1/chat/completions';
  const transport = mode === 'Explicit' ? 'v1/chat/completions' : undefined;
  await page.addInitScript(({ name, model, transport }) => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik-chat-preferences:${scope}`, JSON.stringify({ routeDecision: true }));
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, overrides: [],
      assignments: { 'welcome-message': null, 'conversation-name': null }, local: [{ id: 'route-test',
        definition: { name, description: 'Checks routing.', instructions: 'Respond briefly.', model: { id: model }, transport } }] }));
  }, { name, model, transport });
  const calls: string[] = [];
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/v1/decisions', route => {
    calls.push('decision');
    expect(JSON.parse(route.request().postDataJSON().input).model).toBe(model);
    return route.fulfill({ json: { answers: [{ name: 'chat_model', type: 'choice', choice: endpoint }] } });
  });
  await page.route('**/test-agents/api/chat', route => {
    calls.push('agents');
    return route.fulfill(stream('Route test reply'));
  });
  const headers = { 'access-control-allow-origin': app, 'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS' };
  await page.route('https://api.openai.com/v1/models', route => route.fulfill({ headers, json: { data: [{ id: model.split('/')[1] }] } }));
  for (const [url, source] of [[`**/gateway${endpoint}`, 'gateway'], [`https://api.openai.com${endpoint}`, 'direct']]) {
    await page.route(url, route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ headers });
      calls.push(source);
      const frame = { id: 'route-fixture', object: 'chat.completion.chunk', created: 1, model,
        choices: [{ index: 0, delta: { role: 'assistant', content: 'Route test reply' }, finish_reason: 'stop' }] };
      return route.fulfill({ headers, contentType: 'text/event-stream', body: `data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n` });
    });
  }
  await start(page);
  await pickAgents(page, name);
  if (mode === 'Direct' || mode === 'Agents') {
    await routeGroup(page, mode);
    await page.getByRole('menuitemradio', { name: mode === 'Direct' ? endpoint : '/api/chat', exact: true }).click();
  }
  await send(page, 'Send a route test');
  await expect(page.getByText('Route test reply', { exact: true })).toBeVisible();
  expect(calls).toEqual({ Default: ['decision', 'gateway'], Explicit: ['gateway'], Direct: ['direct'], Agents: ['agents'] }[mode]);
});

for (const mode of ['Gateway', 'Direct', 'Agents'] as const) test(`saved agent skills use browser tools only on browser routes: ${mode}`, async ({ page }) => {
  const endpoint = '/v1/chat/completions';
  const skill = { id: 'openai/skill_agenda', name: 'agenda-check', description: 'Review an agenda.', default_version: '1', latest_version: '2' };
  const instructions = 'Open the agenda template.';
  const zip = await exportSkillZip({ metadata: { name: skill.name, description: skill.description }, instructions,
    files: [{ path: 'references/template.md', data: new Blob(['The agenda template']) }] });
  let downloads = 0;
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [skill], has_more: false } }));
  await page.route('**/gateway/v1/skills/openai/skill_agenda/versions/2/content', async route => {
    downloads++;
    await route.fulfill({ contentType: 'application/zip', body: Buffer.from(await zip.arrayBuffer()) });
  });
  const headers = { 'access-control-allow-origin': app, 'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS' };
  await page.route('https://api.openai.com/v1/models', route => route.fulfill({ headers, json: { data: [{ id: 'gpt-6-luna' }] } }));
  await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  await page.route('**/test-agents/api/chat', route => {
    const body = route.request().postDataJSON();
    expect(body.agent.tools.find((tool: { type: string }) => tool.type === 'skills')).toEqual({ type: 'skills',
      skills: [{ type: 'skill_reference', skill_id: skill.id, version: 'latest' }] });
    expect(body.agent).not.toHaveProperty('skills');
    expect(body.tools).toBeUndefined();
    expect(JSON.stringify(body.messages)).not.toMatch(/activate_skill|read_skill_resource|agenda-check/);
    return route.fulfill(stream('Hosted agenda reply'));
  });
  let requests = 0;
  const browserUrl = mode === 'Direct' ? `https://api.openai.com${endpoint}` : `**/gateway${endpoint}`;
  await page.route(browserUrl, route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ headers });
    requests++;
    const body = route.request().postDataJSON();
    expect(body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(['activate_skill', 'read_skill_resource']);
    const serialized = JSON.stringify(body.messages);
    const context = body.messages.flatMap(({ content }: { content?: string }) => {
      if (typeof content !== 'string' || !content.startsWith('{"skills":')) return [];
      return JSON.parse(content).skills;
    });
    expect(context).toMatchObject([{ name: skill.name, description: skill.description }]);
    const base = { id: `agenda-${requests}`, object: 'chat.completion.chunk', created: 1, model: 'gpt-6-luna' };
    const call = (name: string, input: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: `call-${requests}`,
      type: 'function', function: { name, arguments: JSON.stringify(input) } }] });
    let delta;
    if (requests === 1) {
      expect(serialized).not.toContain(instructions);
      expect(downloads).toBe(0);
      delta = call('activate_skill', { skill_id: context[0].skill_id });
    } else if (requests === 2) {
      expect(serialized).toContain(instructions);
      delta = call('read_skill_resource', { skill_id: context[0].skill_id, path: 'references/template.md' });
    } else {
      expect(serialized).toContain('The agenda template');
      delta = { role: 'assistant', content: 'Browser agenda reply' };
    }
    return route.fulfill({ headers, contentType: 'text/event-stream', body: [
      { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: requests < 3 ? 'tool_calls' : 'stop' }] },
    ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });

  await start(page);
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('article', { name: 'ChatAgent', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByRole('tab', { name: 'Skills', exact: true }).click();
  await editor.getByRole('switch', { name: skill.name, exact: true }).check();
  if (mode === 'Agents') {
    const execution = editor.getByRole('combobox', { name: 'Execution', exact: true });
    await expect(execution).toHaveText('Default');
    for (const name of ['Hosted', 'Client', 'Default']) {
      await execution.click();
      await page.getByRole('option', { name, exact: true }).click();
      await expect(execution).toHaveText(name);
    }
  }
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  if (await chatMode(page, 'Agent').getAttribute('aria-pressed') !== 'true') await chatMode(page, 'Agent').click();
  await pickChatAgent(page);
  await routeGroup(page, mode);
  await page.getByRole('menuitemradio', { name: mode === 'Agents' ? '/api/chat' : endpoint, exact: true }).click();
  await send(page, 'Check the agenda');
  await expect(page.getByText(`${mode === 'Agents' ? 'Hosted' : 'Browser'} agenda reply`, { exact: true })).toBeVisible();
  expect(downloads).toBe(mode === 'Agents' ? 0 : 1);
  expect(requests).toBe(mode === 'Agents' ? 0 : 3);
});

for (const { mode, endpoint, missingApproval } of [
  { mode: 'Gateway', endpoint: '/api/chat', missingApproval: false },
  { mode: 'Gateway', endpoint: '/v1/responses', missingApproval: false },
  { mode: 'Direct', endpoint: '/v1/responses', missingApproval: false },
  { mode: 'Gateway', endpoint: '/api/chat', missingApproval: true },
] as const) test(`embedded skill replay after switching agents in one chat: ${mode} ${endpoint}${missingApproval ? ' (unreplayable result)' : ''}`, async ({ page }) => {
  const name = 'Embedded Skill Agent';
  const instructions = 'Follow the special embedded agenda instructions.';
  const resource = 'Private embedded agenda template';
  const path = 'references/agenda.md';
  const inline = await inlineSkillBundle({ metadata: { name: 'embedded-agenda', description: 'Reviews an agenda.' }, instructions,
    files: [{ path, data: new Blob([resource]) }] });
  await page.route('**/test-agents/v1/models', route => route.fulfill({ json: { data: [{ id: 'embedded-skill', name, providers: ['openai'] }] } }));
  await page.route('**/test-agents/v1/models/embedded-skill', route => route.fulfill({ json: { agent: { name, description: 'Test embedded skills.', model: { id: model },
    instructions: 'Answer using the embedded skill.', tools: [{ type: 'skills', execution: 'client', skills: [inline] }] } } }));
  const headers = { 'access-control-allow-origin': app, 'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS' };
  await page.route('https://api.openai.com/v1/models', route => route.fulfill({ headers, json: { data: [{ id: model.split('/')[1] }] } }));
  const api = endpoint === '/api/chat';
  if (!api) await page.route('**/gateway/api/chat', route => route.fulfill(stream('Welcome')));
  const warmup = 'Previous reply without a skill.';
  const prompt = 'Read the embedded skill and reference.';
  const nextPrompt = 'Continue without the embedded skill.';
  const done = 'Embedded agenda complete.';
  const followup = 'Reply after switching away.';
  const activate = 'call_embedded_activate';
  const read = 'call_embedded_read';
  const hostedCall = 'call_hosted_clock';
  let requests = 0;
  let skillId: string;
  const url = mode === 'Direct' ? `https://api.openai.com${endpoint}` : `**/gateway${endpoint}`;
  await page.route(url, route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ headers });
    const body = route.request().postDataJSON();
    const history = api ? body.messages.flatMap((message: { parts: unknown[] }) => message.parts) : body.input;
    expect(body).not.toHaveProperty('skillContinuation');
    if (!api) {
      expect(body.store).toBe(false);
      expect(body).not.toHaveProperty('previous_response_id');
    }
    const completed = (id: string, toolName: string, arguments_: object, result: string) => {
      if (api) {
        const [part] = history.filter((part: { toolCallId?: string }) => part.toolCallId === id);
        expect(part).toMatchObject({ type: 'dynamic-tool', toolCallId: id, toolName, input: arguments_, state: 'output-available',
          approval: { id: `approval_${id}`, signature: `signature_${id}`, approved: true } });
        expect(JSON.stringify(part.output)).toContain(result);
      } else {
        const pair = history.filter((item: { call_id?: string }) => item.call_id === id);
        expect(pair).toEqual([expect.objectContaining({ type: 'function_call', name: toolName }),
          expect.objectContaining({ type: 'function_call_output', output: expect.stringContaining(result) })]);
        expect(JSON.parse(pair[0].arguments)).toEqual(arguments_);
      }
    };
    const text = (reply: string) => api ? stream(reply) : { headers, contentType: 'text/event-stream',
      body: nativeToolSse('/v1/responses', model, [], reply) };
    const call = (id: string, toolName: string, input: object) => api ? { ...stream(''),
      body: [{ type: 'start' }, { type: 'start-step' }, ...(id === activate && !missingApproval ? [
        { type: 'tool-input-available', toolCallId: hostedCall, toolName: 'streaik_date_time', input: {},
          providerExecuted: true, dynamic: true, toolMetadata: { streaikHosted: true } },
        { type: 'tool-output-available', toolCallId: hostedCall, output: 'Hosted clock result', providerExecuted: true, dynamic: true },
      ] : []), { type: 'tool-input-available', toolCallId: id, toolName, input, dynamic: true },
        { type: 'tool-approval-request', toolCallId: id, approvalId: missingApproval ? ' ' : `approval_${id}`, signature: `signature_${id}` },
        { type: 'finish-step' }, { type: 'finish', finishReason: 'tool-calls' }].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
    } : { headers, contentType: 'text/event-stream', body: nativeToolSse('/v1/responses', model, [{ id, name: toolName, input }], '') };
    const serialize = JSON.stringify(history);
    expect(serialize).not.toContain(hostedCall);
    if (!serialize.includes(prompt)) {
      expect(serialize).not.toContain(inline.name);
      return route.fulfill(text(warmup));
    }
    if (serialize.includes(nextPrompt)) {
      expect(serialize).toContain(done);
      expect(serialize).not.toContain(activate);
      expect(serialize).not.toContain(read);
      expect(serialize).not.toContain(instructions);
      expect(serialize).not.toContain(resource);
      return route.fulfill(text(followup));
    }
    requests++;
    expect(missingApproval && requests > 1).toBe(false);
    expect(serialize).toContain(warmup);
    const catalogText = history.map((item: { text?: string; content?: string }) => api ? item.text : item.content)
      .find((value: unknown) => typeof value === 'string' && value.startsWith('{"skills":'));
    const [skill] = JSON.parse(catalogText).skills;
    expect(skill).toMatchObject({ name: inline.name, skill_id: expect.stringMatching(/^agent-skill:/) });
    if (requests === 1) {
      skillId = skill.skill_id;
      expect(serialize).not.toContain(instructions);
      expect(serialize).not.toContain(resource);
      return route.fulfill(call(activate, 'activate_skill', { skill_id: skillId }));
    }
    expect(skill.skill_id).toBe(skillId);
    completed(activate, 'activate_skill', { skill_id: skillId }, instructions);
    if (requests === 2) {
      expect(serialize).not.toContain(resource);
      return route.fulfill(call(read, 'read_skill_resource', { skill_id: skillId, path }));
    }
    expect(requests).toBe(3);
    completed(read, 'read_skill_resource', { skill_id: skillId, path }, resource);
    return route.fulfill(text(done));
  });

  await start(page);
  await pickChatAgent(page);
  await routeGroup(page, mode);
  await page.getByRole('menuitemradio', { name: endpoint, exact: true }).click();
  await send(page, 'Start without the embedded skill.');
  await expect(page.getByText(warmup, { exact: true })).toBeVisible();
  await pickAgents(page, name);
  await send(page, prompt);
  const approve = page.getByRole('button', { name: 'Approve and run', exact: true });
  if (api) await approve.click();
  if (missingApproval) {
    await expect(page.getByRole('alert')).toContainText('Could not continue: a browser skill result could not be replayed.');
    expect(requests).toBe(1);
    return;
  }
  if (api) {
    await expect.poll(() => requests).toBe(2);
    await approve.click();
  }
  await expect(page.getByText(done, { exact: true })).toBeVisible();
  expect(requests).toBe(3);
  await pickChatAgent(page);
  await send(page, nextPrompt);
  await expect(page.getByText(followup, { exact: true })).toBeVisible();
});
