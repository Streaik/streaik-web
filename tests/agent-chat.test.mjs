import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentBackend, gatewayChatEndpoints, pickChatCatalogModels, readModelCatalog } from '../packages/gateway/src/index.ts';
import { browserAgentModel, browserGatewayAgentModels, resolveAgentChatRoute } from '../packages/chat/src/agentChat.ts';
import { hostedWorkflowSelection, selectAgentDecisionModel } from '../packages/chat/src/agentWorkflows.ts';
import { agentKeyProviderIds, agentProviderHeaders } from '../samples/byok/src/providerKeys.ts';

const base = new URL('https://agent.example.invalid/tenant/');
const modelId = 'openai/gpt-6-luna';
const definition = { name: 'Greeting', description: 'Greets', instructions: 'Say hello', model: { id: modelId } };
const message = { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hi' }] };
const sse = (...events) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n', {
  headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
});
const read = async stream => sseText(await Array.fromAsync(stream));
const sseText = chunks => chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.delta).join('');

test('hosted agent list sends an optional provider-ID filter without sending BYOK keys', async () => {
  const byok = { openai: 'private-openai-value', anthropic: 'private-anthropic-value', google: '', echo: 'not-a-provider-key' };
  const requests = [];
  const fetcher = async (url, init) => {
    requests.push([new URL(url).pathname, Object.fromEntries(init.headers)]);
    return Response.json({ data: [{ id: 'mixed', providers: ['OpenAI', 'anthropic', 'openai', null, 'invalid token'] }], agent: definition });
  };
  const backend = createAgentBackend(base, () => ({}), fetcher);
  assert.deepEqual((await backend.listAgents(undefined, agentKeyProviderIds(byok)))[0].providers, ['openai', 'anthropic']);
  await backend.listAgents(undefined, []);
  await backend.getAgent('mixed');
  const entra = createAgentBackend(base, () => ({ Authorization: 'Bearer agent-scope-token' }), fetcher);
  await entra.listAgents();
  assert.deepEqual(requests, [
    ['/tenant/v1/models', { 'x-provider-filter': 'anthropic,openai' }],
    ['/tenant/v1/models', { 'x-provider-filter': '' }],
    ['/tenant/v1/models/mixed', {}],
    ['/tenant/v1/models', { authorization: 'Bearer agent-scope-token' }],
  ]);
});

test('shared agent management starts the deadline after delegated authentication and does not publish local auth', async t => {
  const name = 'Shared/Review%20agent';
  const collection = new URL('api/agents', base).href;
  const item = `${collection}/Shared%2FReview%2520agent`;
  const draft = { ...definition, name, model: { id: modelId, providerHeaders: { 'X-Api-Key': 'private-key', 'OpenAI-Beta': 'example' } },
    responseFormat: { type: 'json_schema', name: 'audit', schema: { type: 'object', properties: {
      headers: { type: 'object', properties: { authorization: { type: 'string' } } },
    } } },
    tools: [{ type: 'mcp', server_label: 'docs', server_url: 'https://docs.example.invalid/mcp', authorization: 'private-token',
      headers: { 'X-Custom': 'private-header' } }], custom: { keep: true } };
  const requests = [];
  let authenticated = false;
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.ok(authenticated);
    deadlines.push(ms);
    return new AbortController().signal;
  });
  const backend = createAgentBackend(base, async request => {
    assert.deepEqual(request, { kind: 'catalog' });
    await Promise.resolve();
    authenticated = true;
    return { Authorization: 'Bearer agent-scope-token' };
  }, async (url, init) => {
    authenticated = false;
    assert.equal(init.headers.get('authorization'), 'Bearer agent-scope-token');
    if (init.method === 'POST') assert.equal(init.headers.get('content-type'), 'application/json');
    const body = init.body ? JSON.parse(init.body) : undefined;
    requests.push([url, init.method ?? 'GET', body]);
    if (!init.method) return Response.json({ object: 'list', data: [{ name }, { name }] });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json(body, { status: url === collection ? 201 : 200 });
  });
  assert.deepEqual(await backend.listManagedAgentNames(), new Set([name]));
  await backend.createAgent(draft);
  await backend.updateAgent(name, { ...draft, name: 'Local draft', instructions: 'Replacement' });
  await backend.deleteAgent(name);
  await assert.rejects(backend.deleteAgent('..'), /valid hosted agent/);
  const shared = { ...draft, model: { id: modelId, providerHeaders: { 'OpenAI-Beta': 'example' } },
    tools: [{ type: 'mcp', server_label: 'docs', server_url: 'https://docs.example.invalid/mcp' }] };
  assert.deepEqual(requests, [[`${collection}?namesOnly=true`, 'GET', undefined], [collection, 'POST', shared],
    [item, 'POST', { ...shared, instructions: 'Replacement' }], [item, 'DELETE', undefined]]);
  assert.deepEqual(deadlines, [30000, 60000, 60000, 60000]);
  assert.equal(draft.model.providerHeaders['X-Api-Key'], 'private-key');
});

test('Central upload replaces only after a conflict and keeps the managed name without publishing local auth', async () => {
  const collection = new URL('api/agents', base).href;
  const draft = { ...definition, name: 'review/team', tools: [{ type: 'mcp', server_label: 'docs', authorization: 'local-only' }] };
  const item = `${collection}/review%2Fteam`;
  const requests = [];
  let status = 409;
  const backend = createAgentBackend(base, () => ({}), async (url, init) => {
    requests.push([url, init.method ?? 'GET', init.body && JSON.parse(init.body)]);
    if (url === collection) return new Response(null, { status });
    if (!init.method) return Response.json({ name: 'Review/Team', obsolete: true });
    return Response.json({ name: 'Review/Team' });
  });
  const shared = { ...draft, tools: [{ type: 'mcp', server_label: 'docs' }] };
  await backend.uploadAgent(draft);
  assert.deepEqual(requests.splice(0), [[collection, 'POST', shared], [item, 'GET', undefined],
    [item, 'POST', { ...shared, name: 'Review/Team' }]]);

  status = 403;
  await assert.rejects(backend.uploadAgent(draft), { httpStatus: 403 });
  assert.deepEqual(requests, [[collection, 'POST', shared]]);
});

test('agent routes default to Gateway, then hosted API Chat, then available Direct', () => {
  assert.deepEqual(resolveAgentChatRoute(undefined, true, true, ['/v1/messages']), { mode: 'gateway', endpoint: '/api/chat' });
  assert.deepEqual(resolveAgentChatRoute(undefined, false, true, ['/v1/messages']), { mode: 'gateway', endpoint: '/api/chat' });
  assert.deepEqual(resolveAgentChatRoute(undefined, true, false, ['/v1/messages']), { mode: 'agents', endpoint: '/api/chat' });
  assert.deepEqual(resolveAgentChatRoute(undefined, false, false, ['/v1/messages']), { mode: 'direct', endpoint: '/v1/messages' });
  assert.equal(resolveAgentChatRoute(undefined, false, false, []), undefined);
});

test('selected agent transports select a Gateway path unless an available route was chosen manually', () => {
  for (const endpoint of gatewayChatEndpoints.slice(1)) {
    for (const transport of [endpoint, endpoint.slice(1)]) {
      assert.deepEqual(resolveAgentChatRoute(undefined, true, true, [], transport), { mode: 'gateway', endpoint });
    }
  }
  assert.deepEqual(resolveAgentChatRoute(undefined, true, true, [], 'responses'), { mode: 'gateway', endpoint: '/v1/responses' });
  assert.deepEqual(resolveAgentChatRoute(undefined, true, true, [], '/v2/unknown'), { mode: 'gateway', endpoint: '/api/chat' });
  for (const requested of [{ mode: 'agents', endpoint: '/api/chat' }, { mode: 'gateway', endpoint: '/api/chat' },
    { mode: 'direct', endpoint: '/v1/messages' }]) {
    assert.equal(resolveAgentChatRoute(requested, true, true, ['/v1/messages'], 'v1/chat/completions'), requested);
  }
});

test('browser fallback chooses a compatible agent model without replacing explicit configuration', () => {
  const compatible = [{ id: 'anthropic/example', provider: 'anthropic' }];
  assert.equal(browserAgentModel(definition, compatible), undefined);
  assert.equal(browserAgentModel({ ...definition, models: [definition.model, { id: compatible[0].id }] }, compatible), compatible[0]);
  assert.equal(browserAgentModel({ ...definition, model: undefined }, compatible), compatible[0]);
});

test('browser Gateway agent keeps an inferred decision ID eligible to answer, in agent order', () => {
  const alternate = { id: 'anthropic/claude-example', type: 'language' };
  const answer = { id: modelId, type: 'language', providerMetadata: { service_tier: 'flex' } };
  const configured = { ...definition, models: [answer, { id: 'openai/missing', type: 'language' }, alternate, answer] };
  const data = [alternate, { id: modelId, type: 'decision' }, answer];
  for (const rows of [data, [...data].reverse()]) {
    const catalog = readModelCatalog({ data: rows });
    const { answers, router } = browserGatewayAgentModels(configured, catalog, pickChatCatalogModels(catalog));
    assert.equal(router, answer);
    assert.deepEqual(answers.map(({ model }) => [model.id, model.type]), [[modelId, 'language'], [alternate.id, 'language']]);
    assert.deepEqual(answers.map(({ configuration }) => configuration), [answer, alternate]);
  }
});

test('an explicit browser Gateway router takes precedence and never supplies answer settings', () => {
  const explicit = { id: modelId, type: 'decision', providerMetadata: { service_tier: 'default' } };
  const answer = { id: modelId, type: 'language', providerMetadata: { service_tier: 'flex' } };
  const untyped = { id: 'anthropic/claude-legacy' };
  const decisionOnly = { id: 'google/decision-only', type: 'decision' };
  const catalog = readModelCatalog({ data: [answer, explicit, { ...untyped, type: 'language' }, { ...untyped, type: 'decision' }, decisionOnly] });
  const { answers, router } = browserGatewayAgentModels({ ...definition,
    models: [untyped, explicit, answer, { id: decisionOnly.id }] }, catalog, pickChatCatalogModels(catalog));
  assert.equal(router, explicit);
  assert.deepEqual(answers.map(({ configuration }) => configuration), [untyped, answer]);
});

test('hosted catalog and API Chat scope credentials and send the conversation and browser declarations', async () => {
  const requests = [];
  const tools = [{ name: 'browser_lookup', description: 'Search locally', inputSchema: { type: 'object' } }];
  const backend = createAgentBackend(base, request => request.kind === 'catalog' ? {}
    : agentProviderHeaders({ openai: 'selected-provider-key', anthropic: 'unrelated-provider-key' }, request.modelIds), async (url, init) => {
    requests.push(url);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.headers.get('x-anthropic-key'), null);
    assert.equal(init.headers.get('authorization'), null);
    if (url.endsWith('/v1/models')) {
      assert.equal(init.headers.get('x-openai-key'), null);
      return Response.json({ data: [{ id: 'catalog/greeter', name: 'Greeting', owned_by: 'Team', tags: ['Support', 42] },
        { id: '..' }, { id: 'catalog/greeter' }] });
    }
    if (url.endsWith('/v1/models/catalog%2Fgreeter')) {
      assert.equal(init.headers.get('x-openai-key'), null);
      return Response.json({ agent: definition });
    }
    assert.equal(url, `${base.href}api/chat`);
    assert.equal(init.headers.get('x-openai-key'), 'selected-provider-key');
    assert.deepEqual(JSON.parse(init.body), { agent: definition, id: 'chat', messages: [message], tools });
    return sse({ type: 'start' }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'Hello' }, { type: 'text-end', id: '1' }, { type: 'finish' });
  });
  const agents = await backend.listAgents();
  assert.deepEqual(agents.map(agent => agent.id), ['catalog/greeter']);
  assert.equal(agents[0].owned_by, 'Team');
  assert.deepEqual(agents[0].tags, ['Support']);
  assert.deepEqual(await backend.getAgent(agents[0].id), definition);
  const stream = await backend.chatTransport('/api/chat', { id: definition.name, definition, modelIds: [modelId] }).sendMessages({
    chatId: 'chat', trigger: 'submit-message', messages: [message], headers: { authorization: 'Bearer ignored' }, body: { model: 'ignored', tools },
  });
  assert.equal(await read(stream), 'Hello');
  assert.equal(requests.length, 3);
});

test('hosted native routes send native payloads to the agent backend, without replaying failed endpoints', async () => {
  for (const endpoint of gatewayChatEndpoints.slice(1)) {
    let count = 0;
    const backend = createAgentBackend(base, () => ({}), async (url, init) => {
      count++;
      assert.equal(url, `${base.href}${endpoint.slice(1)}`);
      const body = JSON.parse(init.body);
      assert.deepEqual(body.agent, definition);
      assert.ok(!('model' in body));
      assert.equal(body.stream, true);
      assert.ok(Array.isArray(endpoint === '/v1/responses' ? body.input : body.messages));
      return new Response(null, { status: 404 });
    });
    const stream = await backend.chatTransport(endpoint, { id: definition.name, definition, modelIds: [modelId] }).sendMessages({
      chatId: 'native', trigger: 'submit-message', messages: [message],
    });
    const chunks = await Array.fromAsync(stream);
    assert.equal(count, 1);
    assert.ok(chunks.some(chunk => chunk.type === 'error'));
  }
});

test('SelectAgent eligibility requires a decision model entry in the gateway catalog', () => {
  const catalog = readModelCatalog({ data: [{ id: modelId, type: 'language' }, { id: 'openai/other', type: 'decision' }] });
  assert.equal(selectAgentDecisionModel({ ...definition, model: { id: modelId, type: 'decision' } }, catalog), undefined);
  assert.equal(selectAgentDecisionModel(definition, [...catalog, { id: modelId, type: 'decision' }]), modelId);
});

test('all hosted workflows keep participant order, use the route contract, and scope credentials', async () => {
  const remote = { key: 'remote:a', id: 'CatalogA', name: 'Remote A', hosted: true,
    definition: { ...definition, name: 'Remote A', model: { id: 'anthropic/example' } } };
  const local = { key: 'local:b', id: 'b', name: definition.name, definition };
  const tail = { ...remote, key: 'remote:c', id: 'CatalogC', name: 'Remote C', definition: { ...remote.definition, name: 'Remote C' } };
  const decisionModel = 'cohere/router';
  for (const type of ['sequential', 'concurrent', 'groupchat', 'handoff', 'magentic', 'decisions']) {
    const { selection, issue } = hostedWorkflowSelection(type, [remote, local, tail], local.key, decisionModel);
    assert.equal(issue, undefined);
    const leadLocal = type === 'handoff' || type === 'magentic';
    for (const endpoint of gatewayChatEndpoints) {
      const ui = endpoint === '/api/chat';
      let called = false;
      const backend = createAgentBackend(base, ({ modelIds }) => agentProviderHeaders({ openai: 'a', anthropic: 'b', cohere: 'c', google: 'd' }, modelIds),
        async (_url, init) => {
          called = true;
          const body = JSON.parse(init.body);
          assert.equal(init.headers.get('x-openai-key'), 'a');
          assert.equal(init.headers.get('x-anthropic-key'), 'b');
          assert.equal(init.headers.get('x-cohere-key'), type === 'decisions' ? 'c' : null);
          assert.equal(init.headers.get('x-google-key'), null);
          assert.deepEqual(body.agents, leadLocal ? [definition] : [remote.definition, definition]);
          assert.deepEqual(body.models, leadLocal ? ['CatalogA', 'CatalogC'] : ['CatalogC']);
          assert.equal(body[ui ? 'workflowType' : 'workflow_type'], type);
          assert.equal(body[ui ? 'workflow_type' : 'workflowType'], undefined);
          assert.equal(body[ui ? 'workflow_metadata' : 'workflowMetadata'], undefined);
          assert.deepEqual(body[ui ? 'workflowMetadata' : 'workflow_metadata'], type === 'handoff'
            ? { handoff: { handoffs: [['Greeting', ['Remote A']], ['Remote A', ['Remote C']]] } }
            : type === 'decisions' ? { decisions: { model: decisionModel } } : undefined);
          assert.equal(body.model, undefined);
          assert.equal(body.agent, undefined);
          assert.equal(body.tools, undefined);
          return ui ? sse({ type: 'start' }, { type: 'finish' }) : new Response(null, { status: 404 });
        });
      await Array.fromAsync(await backend.chatTransport(endpoint, selection).sendMessages({ chatId: 'workflow', trigger: 'submit-message', messages: [message],
        body: { tools: [{ name: 'browser_lookup', description: 'Search locally', inputSchema: { type: 'object' } }] } }));
      assert.ok(called);
    }
  }
});

test('hosted agent HTTP diagnostics preserve status and actionable details, not secrets or malformed bodies', async () => {
  const send = ({ body, status }) => createAgentBackend(base, () => ({ 'x-openai-key': 'private-fixture-key' }),
    async () => new Response(body, { status, headers: { 'content-type': 'application/json' } }))
    .chatTransport('/api/chat', { id: definition.name, modelIds: [modelId] })
    .sendMessages({ chatId: 'errors', trigger: 'submit-message', messages: [message] });
  await assert.rejects(send({ body: '{"error":{"message":"Unknown provider model."}}', status: 404 }),
    error => error.httpStatus === 404 && error.message === 'Unknown provider model.');
  for (const body of ['{malformed', '{"error":{"message":"Rejected private-fixture-key"}}']) {
    await assert.rejects(send({ body, status: 400 }), error => error.httpStatus === 400 && error.message.endsWith('(HTTP 400).'));
  }
});

test('hosted API Chat keeps partial text and sanitized terminal diagnostics', async () => {
  for (const [errorText, expected] of [
    ['Unsupported provider configuration.', 'Unsupported provider configuration.'],
    ['stack trace: private upstream detail', 'The selected chat route could not complete the request.'],
  ]) {
    const backend = createAgentBackend(base, () => ({}), async () => sse({ type: 'start' }, { type: 'text-start', id: '1' },
      { type: 'text-delta', id: '1', delta: 'Partial reply.' }, { type: 'error', errorText }));
    const stream = await backend.chatTransport('/api/chat', { id: definition.name, modelIds: [modelId] }).sendMessages({
      chatId: 'stream-error', trigger: 'submit-message', messages: [message],
    });
    const chunks = await Array.fromAsync(stream);
    assert.equal(sseText(chunks), 'Partial reply.');
    assert.equal(chunks.at(-1)?.errorText, expected);
  }
});
