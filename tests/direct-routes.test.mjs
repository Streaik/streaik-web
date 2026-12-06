import assert from 'node:assert/strict';
import test from 'node:test';
import { createDirectChat } from '../packages/gateway/src/directChat.ts';
import { directAgentRoutes, directModelRoutes } from '../packages/chat/src/directRoutes.ts';
import { pageRouteMenu } from '../packages/chat/src/routeMenu.ts';

const responses = '/v1/responses', completions = '/v1/chat/completions', messages = '/v1/messages';
const direct = createDirectChat([
  { id: 'openai', apiBaseUrl: 'https://api.openai.example', endpoints: { language: [responses, completions] } },
  { id: 'anthropic', apiBaseUrl: 'https://api.anthropic.example', endpoints: { language: [messages] } },
  { id: 'router', apiBaseUrl: 'https://router.example/api', endpoints: { language: [completions] } },
  { id: 'no-key', apiBaseUrl: 'https://nokey.example', endpoints: { language: [messages] } },
], id => id === 'no-key' ? undefined : 'test-key');
const routes = direct.endpoints();
const openai = { id: 'openai/gpt-6-luna', provider: 'openai' };

test('the Direct submenu only offers routes shared by the selected model candidates', () => {
  const menu = pageRouteMenu('chat', { chat: { selected: { mode: 'direct', endpoint: responses },
    direct: directModelRoutes(routes, [openai], direct.supports), disabled: false, onSelect() {} } });
  const options = menu.groups.find(group => group.id === 'direct');
  assert.equal(options.selected, responses);
  assert.deepEqual(options.options.map(option => option.value), [responses, completions]);
  assert.deepEqual(directModelRoutes(routes, [openai, { provider: 'router' }], direct.supports), [completions]);
  assert.deepEqual(directModelRoutes(routes, [openai, { provider: 'anthropic' }], direct.supports), []);
  assert.deepEqual(directModelRoutes(routes, [], direct.supports), routes);
  assert.deepEqual(directModelRoutes(routes, [{ provider: 'no-key' }], direct.supports), []);
});

test('Direct Agent Chat offers native routes for ordered answer alternatives, not decisions or hosted-only agents', () => {
  assert.deepEqual(directAgentRoutes(routes, { models: [{ id: openai.id }, { id: 'anthropic/claude', type: 'decision' }] }, direct.supports),
    [responses, completions]);
  assert.deepEqual(directAgentRoutes(routes, { models: [{ id: openai.id }, { id: 'anthropic/claude' }] }, direct.supports), routes);
  assert.deepEqual(directAgentRoutes(routes, { name: 'No configured model' }, direct.supports, openai), [responses, completions]);
  assert.deepEqual(directAgentRoutes(routes, undefined, direct.supports, openai), []);
});
