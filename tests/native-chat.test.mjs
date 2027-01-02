import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readUIMessageStream } from 'ai';
import { parseConversation } from '../packages/chat/src/conversationTransfer.ts';
import { createDirectChat, createGateway, gatewayChatEndpoints, isOpenAICompaction, modelCatalogRows, nativeChatEndpoints, openAIProgramContinuation } from '../packages/gateway/src/index.ts';
import { isClientToolSearch, searchClientTools, searchLocalToolCatalog } from '../packages/chat/src/clientToolSearch.ts';
import { activeChatTools, runLocalTool } from '../packages/chat/src/localPlugins.ts';
import { chatRequestTools, configureChatTools } from '../packages/chat/src/chatToolRequest.ts';
import { continueToolPolicy } from '../packages/chat/src/chatToolPolicy.ts';
import { chatProviderRequest, persistentProviderChatSettings } from '../packages/chat/src/providerChat/settings.ts';
import { agentProviderRequest, withAgentProviderOptions } from '../packages/chat/src/agentProviderSettings.ts';
import { prepareOpenAIResponsesHistory } from '../packages/gateway/src/openAIResponsesHistory.ts';
import { setOpenAIReasoningChoice } from '../packages/chat/src/providerChat/openai/options.ts';

const { providers } = JSON.parse(readFileSync(new URL('../packages/chat/src/provider-directory.json', import.meta.url)));
const root = new URL('https://gateway.example.test/prefix/');
const keys = { openai: 'openai-key', anthropic: 'anthropic-key', openrouter: 'openrouter-key' };
const messages = [
  { id: 'user1', role: 'user', parts: [{ type: 'text', text: 'Hello' }] },
  { id: 'assistant1', role: 'assistant', parts: [{ type: 'text', text: 'Earlier reply' }] },
  { id: 'user2', role: 'user', parts: [{ type: 'text', text: 'Follow-up' }] },
];
const chat = '/v1/chat/completions', responses = '/v1/responses', messagesApi = '/v1/messages';
const metrics = { gateway: { ttft: 0.2, tps: 9, cost: 0 } };

test('Ditfa and Speko keep scoped options on API Chat and native gateway routes', async () => {
  const settings = { ditfa: { allow_paid: false }, speko: { intent: { language: 'nl-NL', optimizeFor: 'latency' },
    constraints: { allowedProviders: { llm: ['openai'] } } } };
  for (const [provider, model] of [['ditfa', 'ditfa/openai/gpt-4o-mini'], ['speko', 'speko/complete']]) {
    for (const endpoint of ['/api/chat', chat, responses, messagesApi]) {
      const request = chatProviderRequest(settings, model);
      assert.deepEqual(request.providerMetadata, { [provider]: settings[provider] });
      const gateway = createGateway(root, () => ({}), async (url, init) => {
        if (endpoint === '/api/chat') assert.equal(JSON.parse(init.body).id, 'native-router');
        else assert.equal(new Headers(init.headers).get('X-Streaik-Conversation-Id'), 'native-router');
        assert.equal(url, new URL(endpoint.slice(1), root).href);
        const payload = JSON.parse(init.body);
        assert.equal(payload.model, model);
        if (endpoint === '/api/chat') {
          assert.deepEqual(payload.providerMetadata, request.providerMetadata);
          assert.equal(payload[provider], undefined);
          return sse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']);
        }
        assert.deepEqual(payload[provider], settings[provider]);
        assert.equal(payload[provider === 'ditfa' ? 'speko' : 'ditfa'], undefined);
        assert.equal(payload.providerMetadata, undefined);
        return response(endpoint, model);
      });
      const stream = await gateway.chatTransport(endpoint).sendMessages({ chatId: 'native-router', messages: [messages[0]],
        body: { model, ...request, ...(endpoint !== '/api/chat' && { providerMetadata: settings }) }, trigger: 'submit-message' });
      await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }));
    }
  }
  assert.equal(chatProviderRequest(undefined, 'ditfa/openai/gpt-4o-mini'), undefined);
});

test('Direct Chat uses only the selected provider wire options and does not add a Speko Direct route', async () => {
  const model = 'ditfa/openai/gpt-4o-mini';
  const providerMetadata = { ditfa: { allow_paid: false }, speko: { intent: { language: 'nl-NL' } } };
  const direct = createDirectChat(providers, () => 'fixture-key', async (url, init) => {
    assert.equal(url, 'https://gateway.ditfa.com/v1/chat/completions');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'openai/gpt-4o-mini');
    assert.deepEqual(body.ditfa, { allow_paid: false });
    assert.equal(body.speko, undefined);
    assert.equal(body.providerMetadata, undefined);
    return response(chat, body.model);
  });
  assert.equal(direct.supports('speko', chat), false);
  await send(direct.chatTransport(chat), model, { body: { model, providerMetadata } });
});

test('native gateway scoped options do not follow a different provider or a hosted selector', async () => {
  const model = 'ditfa/openai/gpt-4o-mini';
  const winner = 'openai/gpt-test';
  const providerMetadata = { ditfa: { allow_paid: false }, speko: { intent: { language: 'nl-NL' } } };
  const posted = [];
  const gateway = createGateway(root, () => ({}), async (_url, init) => {
    posted.push(JSON.parse(init.body));
    return response(responses, winner);
  }).chatTransport(responses);
  await send(gateway, winner, { body: { model: winner, providerMetadata } });
  await send(gateway, model, { body: { model, providerMetadata, hostedModelSelection: { model, models: [model, winner] } } });
  assert.deepEqual(posted.map(body => body.model), [winner, model]);
  assert.ok(posted[1].tools.some(tool => tool.type === 'select_model'));
  for (const body of posted) {
    assert.equal(body.ditfa, undefined);
    assert.equal(body.speko, undefined);
  }
});

test('Google Responses preserves opaque reasoning in the client tool continuation', async () => {
  const model = 'google/gemini-3.8-flash';
  const name = 'get_current_date_time';
  const call = { type: 'function_call', id: 'fc_date', call_id: 'fn_date', name, arguments: '{}', status: 'completed' };
  const encrypted = 'streaik-google-replay-v1:' + JSON.stringify({ model: 'gemini-3.8-flash', steps: [
    { type: 'thought', signature: 'opaque+google/signature==' },
    { type: 'function_call', id: call.call_id, name, arguments: {} },
  ] });
  const reasoning = { type: 'reasoning', id: 'rs_google', encrypted_content: encrypted, summary: [] };
  const requests = [];
  const makeTransport = () => createGateway(root, () => ({ 'X-Google-Key': 'fixture-key' }), async (_url, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length > 1) return response(responses, model);
    const envelope = { id: 'resp_google', created_at: 1, model };
    return sse([{ type: 'response.created', response: envelope },
      { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '', status: 'in_progress' } },
      { type: 'response.function_call_arguments.delta', output_index: 0, item_id: call.id, delta: '{}' },
      { type: 'response.output_item.done', output_index: 0, item: call },
      { type: 'response.output_item.added', output_index: 1, item: reasoning },
      { type: 'response.output_item.done', output_index: 1, item: reasoning },
      { type: 'response.completed', response: { ...envelope, output: [call, reasoning], usage: { input_tokens: 5, output_tokens: 2 } } }]);
  }).chatTransport(responses);
  const body = { model, tools: [{ name, inputSchema: { type: 'object' } }] };
  const user = messages[0];
  const stream = await makeTransport().sendMessages({ chatId: 'google', messages: [user], body, trigger: 'submit-message' });
  const saved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1)));
  assert.equal(saved.parts.find(part => part.type === 'reasoning').providerMetadata.openai.reasoningEncryptedContent, encrypted);
  const tool = saved.parts.find(part => part.toolCallId === call.call_id);
  assert.equal(tool.state, 'input-available');
  tool.state = 'output-available';
  tool.output = '2026-12-17';
  delete saved.metadata; // Replay is scoped by the snapshot's model, not by finish metadata.
  const next = await makeTransport().sendMessages({ chatId: 'google', messages: [user, saved], body, trigger: 'submit-message' });
  await Array.fromAsync(readUIMessageStream({ stream: next, terminateOnError: true }));
  const { input, store } = requests[1];
  assert.equal(store, false);
  assert.deepEqual(input.filter(item => ['reasoning', 'function_call', 'function_call_output'].includes(item.type)).map(item => item.type),
    ['function_call', 'reasoning', 'function_call_output']);
  assert.deepEqual(input.find(item => item.type === 'reasoning'), reasoning);
  assert.equal(input.find(item => item.type === 'function_call_output').call_id, call.call_id);

  // An API Chat conversation can also be continued using Responses.
  const snapshot = JSON.parse(encrypted.slice(encrypted.indexOf(':') + 1));
  saved.parts.find(part => part.type === 'reasoning').providerMetadata = { google: { googleInteractionsReplay: snapshot } };
  const switched = await makeTransport().sendMessages({ chatId: 'google', messages: [user, saved], body, trigger: 'submit-message' });
  await Array.fromAsync(readUIMessageStream({ stream: switched, terminateOnError: true }));
  assert.equal(requests[2].input.find(item => item.type === 'reasoning').encrypted_content, encrypted);
  assert.equal(requests[2].input.find(item => item.type === 'function_call_output').call_id, call.call_id);
});

test('Responses runs completed Apply Patch calls and replays each patch with its native result and distinct IDs', async () => {
  const { runApplyPatch } = await import('../packages/chat/src/fileEditor.ts');
  const { testEditorFiles } = await import('./fixtures/editor-files.mjs');
  const model = 'openai/gpt-test';
  const patch = { type: 'apply_patch' };
  const operations = [{ type: 'create_file', path: 'notes.md', diff: '+hello' },
    { type: 'update_file', path: 'notes.md', diff: '@@\n-hello\n+world' },
    { type: 'update_file', path: 'notes.md', diff: '@@\n-missing\n+not applied' }];
  const calls = operations.map((operation, index) => ({ type: 'apply_patch_call', id: `apc_${index}`, call_id: `call_${index}`, status: 'completed', operation }));
  const requests = [];
  const transport = createGateway(root, id => keys[id], async (_url, init) => {
    const index = requests.push(JSON.parse(init.body)) - 1;
    const item = calls[index];
    if (!item) return response(responses, model);
    const envelope = { id: `resp_${index}`, created_at: 1, model };
    return sse([{ type: 'response.created', response: envelope },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', operation: { ...item.operation, diff: '' } } },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { ...envelope, output: [item], usage: { input_tokens: 5, output_tokens: 2 } } }]);
  }).chatTransport(responses);
  const files = testEditorFiles();
  const user = messages.slice(0, 1);
  let reply;
  const body = { model, providerMetadata: { openai: { tools: [patch] } } };
  const exchange = async () => (await Array.fromAsync(readUIMessageStream({
    message: reply, stream: await transport.sendMessages({ chatId: 'editor', messages: reply ? [...user, reply] : user, body, trigger: 'submit-message' }),
  }))).at(-1);
  for (const item of calls) {
    reply = await exchange();
    const part = reply.parts.find(part => part.toolCallId === item.call_id);
    assert.equal(part.state, 'input-available');
    assert.equal(part.callProviderMetadata.openai.itemId, item.id);
    assert.deepEqual(part.input, { callId: item.call_id, operation: item.operation });
    part.state = 'output-available';
    part.output = await runApplyPatch(files, part.input);
  }
  await exchange();
  assert.deepEqual(requests[0].tools, [patch]);
  assert.deepEqual(requests[3].input.filter(item => item.type === 'apply_patch_call'), calls);
  assert.deepEqual(requests[3].input.filter(item => item.type === 'apply_patch_call_output').map(item => [item.call_id, item.status]),
    [['call_0', 'completed'], ['call_1', 'completed'], ['call_2', 'failed']]);
  assert.equal(await (await files.list())[0].blob.text(), 'world');
});

for (const [type, name] of [['text_editor_20250124', 'str_replace_editor'], ['text_editor_20250728', 'str_replace_based_edit_tool']]) {
  test(`Messages replays ${type} as native tool_use and text/error tool_result`, async () => {
    const model = 'anthropic/claude-test';
    const tool = { type, name };
    const calls = [{ command: 'create', path: '/notes.md', file_text: 'hello' }, { command: 'view', path: 'missing.md' }];
    const requests = [];
    const transport = createGateway(root, id => keys[id], async (_url, init) => {
      const index = requests.push(JSON.parse(init.body)) - 1;
      if (index >= calls.length) return response(messagesApi, model);
      return sse([
        { type: 'message_start', message: { type: 'message', id: `msg_${index}`, model, role: 'assistant', content: [], usage: { input_tokens: 5, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${index}`, name, input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(calls[index]) } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 2 } },
        { type: 'message_stop' },
      ]);
    }).chatTransport(messagesApi);
    const { runAnthropicEditor } = await import('../packages/chat/src/fileEditor.ts');
    const { testEditorFiles } = await import('./fixtures/editor-files.mjs');
    const files = testEditorFiles();
    const user = messages.slice(0, 1);
    let reply;
    const body = { model, providerMetadata: { anthropic: { tools: [tool] } } };
    const exchange = async () => (await Array.fromAsync(readUIMessageStream({
      message: reply, stream: await transport.sendMessages({ chatId: 'editor', messages: reply ? [...user, reply] : user, body, trigger: 'submit-message' }),
    }))).at(-1);
    for (const [index, input] of calls.entries()) {
      reply = await exchange();
      const part = reply.parts.find(part => part.toolCallId === `toolu_${index}`);
      assert.equal(part.state, 'input-available');
      assert.deepEqual(part.input, input);
      const result = await runAnthropicEditor(files, input);
      Object.assign(part, result.isError ? { state: 'output-error', errorText: result.text } : { state: 'output-available', output: result.text });
    }
    await exchange();
    assert.deepEqual(requests[0].tools, [tool]);
    const blocks = requests[2].messages.flatMap(message => message.content);
    assert.deepEqual(blocks.filter(block => block.type === 'tool_use').map(block => [block.name, block.input]), calls.map(input => [name, input]));
    assert.deepEqual(blocks.filter(block => block.type === 'tool_result').map(block => [block.tool_use_id, !!block.is_error]), [['toolu_0', false], ['toolu_1', true]]);
    assert.equal((await files.list())[0].mediaType, 'text/markdown');
  });
}

function sse(frames) {
  const data = frames.map(value => `${value.type ? `event: ${value.type}\n` : ''}data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`).join('');
  return new Response(data, { headers: { 'content-type': 'text/event-stream' } });
}

function response(endpoint, model, bridged = false) {
  if (endpoint === chat) return sse([
    { id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { role: 'assistant', content: 'native reply' }, finish_reason: 'stop' }] },
    { id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }, metadata: metrics },
    '[DONE]',
  ]);
  if (endpoint === messagesApi) return sse([
    { type: 'message_start', message: { type: 'message', id: 'm1', model, role: 'assistant', content: [], usage: { input_tokens: bridged ? 0 : 5, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'native reasoning' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'fixture-signature' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'native reply' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2, ...(bridged && { input_tokens: 5 }) } },
    { type: 'message_stop', metadata: metrics },
  ]);
  const envelope = { id: 'r1', created_at: 1, model, usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } };
  const item = { id: 'm1', type: 'message', role: 'assistant', status: 'in_progress', content: [] };
  return sse([
    { type: 'response.created', response: envelope },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: 'm1', delta: 'native reply' },
    { type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed', content: [{ type: 'output_text', text: 'native reply', annotations: [] }] } },
    { type: 'response.completed', response: { ...envelope, metadata: metrics } },
  ]);
}

async function send(transport, model, extras = {}) {
  return Array.fromAsync(await transport.sendMessages({ chatId: 'conversation', messages, body: { model }, trigger: 'submit-message', ...extras }));
}

test('API Chat source parts retain their IDs and metadata without becoming native prompt text', async () => {
  const source = { type: 'source-url', sourceId: 'provided-id', title: 'Evidence', url: 'https://example.test/a',
    providerMetadata: { google: { raw: { type: 'place_citation', name: 'Museum', start_index: 4 } } } };
  let posted;
  const model = 'openai/gpt-5';
  const client = createGateway(root, () => ({}), async (url, init) => {
    posted = JSON.parse(init.body);
    return String(url).endsWith('/api/chat') ? sse([
      { type: 'start', messageId: 'assistant-id' }, { type: 'text-start', id: 'a' },
      { type: 'text-delta', id: 'a', delta: 'original' }, { type: 'text-end', id: 'a' }, source,
      { type: 'finish', finishReason: 'stop' }, '[DONE]',
    ]) : response(chat, model);
  });
  const stream = await client.chatTransport('/api/chat').sendMessages({ chatId: 'conversation', messages, body: { model }, trigger: 'submit-message' });
  const reply = (await Array.fromAsync(readUIMessageStream({ stream, onError(error) { throw error; } }))).at(-1);
  const history = parseConversation(JSON.stringify({ id: 'conversation', messages: [...messages, reply] })).messages;
  assert.deepEqual(history.at(-1).parts.find(part => part.type === 'source-url'), source);
  await send(client.chatTransport(chat), model, { messages: [...history, messages[0]] });
  assert.equal(posted.messages.at(-2).content, 'original');
  assert.doesNotMatch(JSON.stringify(posted.messages), /provided-id|Museum|example\.test\/a/);
});

for (const direct of [false, true]) for (const endpoint of [responses, chat, messagesApi]) {
  test(`citation parts survive ${direct ? 'Direct' : 'Gateway'} ${endpoint} streaming and reload`, async () => {
    const model = endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-5';
    const text = '🌍 [inline](https://example.test/a)';
    const a = { url: 'https://example.test/a', title: 'First', start_index: 2, end_index: 8 };
    const b = { ...a, url: 'https://example.test/b', title: 'Second' };
    const document = { type: 'char_location', document_index: 0, document_title: 'Source document', start_char_index: 3, end_char_index: 9, cited_text: 'sample' };
    const citation = value => ({ type: 'url_citation', ...value });
    const location = ({ title, url }) => ({ type: 'web_search_result_location', url, title, cited_text: 'quote', encrypted_index: 'opaque' });
    const fetcher = async () => {
      const frames = (await response(endpoint, model).text()).split('\n').filter(line => line.startsWith('data: '))
        .map(line => line.endsWith('[DONE]') ? '[DONE]' : JSON.parse(line.slice(6).replace('native reply', text)));
      if (endpoint === chat) {
        frames[0].choices[0].delta.annotations = [a, a, b].map(url_citation => ({ type: 'url_citation', url_citation }));
      } else if (endpoint === messagesApi) {
        frames[5].content_block.citations = [location(a), document];
        frames.splice(7, 0, { type: 'content_block_delta', index: 1, delta: { type: 'citations_delta', citation: location(b) } });
      } else {
        frames.at(-1).response.output = [{ ...frames[3].item, content: [{ type: 'output_text', text, annotations: [citation(a), citation(b)] }] }];
        frames.splice(3, 0, { type: 'response.output_text.annotation.added', item_id: 'm1', output_index: 0,
          content_index: 0, annotation_index: 0, annotation: citation(a) });
      }
      return sse(frames);
    };
    const client = direct ? createDirectChat(providers, id => keys[id], fetcher) : createGateway(root, () => ({}), fetcher);
    const stream = await client.chatTransport(endpoint).sendMessages({ chatId: 'conversation', messages, body: { model }, trigger: 'submit-message' });
    const reply = (await Array.fromAsync(readUIMessageStream({ stream, onError(error) { throw error; } }))).at(-1);
    const { parts } = parseConversation(JSON.stringify({ id: 'conversation', messages: [...messages, { ...reply, id: 'reply' }] })).messages.at(-1);
    assert.equal(parts.filter(p => p.type === 'text').map(p => p.text).join(''), text);
    const links = parts.filter(p => p.type === 'source-url');
    assert.deepEqual(links.map(p => [p.url, p.title]), [[a.url, a.title], [b.url, b.title]]);
    assert.ok(links.every(p => p.sourceId && p.providerMetadata));
    if (endpoint === messagesApi) assert.deepEqual(reply.metadata.providerMetadata.native.citations, [document]);
  });
}

test('OpenAI include is native and independent of the generic reasoning effort', async () => {
  const model = 'openai/gpt-test';
  const encrypted = 'reasoning.encrypted_content';
  const requests = [];
  const gateway = createGateway(root, id => keys[id], async (url, init) => {
    requests.push(JSON.parse(init.body));
    return String(url).endsWith('/api/chat') ? sse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']) : response(responses, model);
  });
  const migrated = persistentProviderChatSettings({ openai: { includeEncryptedReasoning: false,
    include: [encrypted, 'file_search_call.results', 'future.output'] } });
  assert.deepEqual(migrated, { openai: { include: ['file_search_call.results', 'future.output'] } });
  for (const [settings, include, nativeReasoning] of [
    [undefined, [encrypted], undefined],
    [migrated, ['file_search_call.results', 'future.output'], undefined],
    [{ openai: { include: [encrypted, 'message.output_text.logprobs'], reasoning: { summary: 'auto', effort: 'xhigh' } } },
      [encrypted, 'message.output_text.logprobs'], { summary: 'auto', effort: 'xhigh' }],
  ]) {
    const body = { model, reasoning: 'low', ...chatProviderRequest(settings, model) };
    await send(gateway.chatTransport('/api/chat'), model, { body });
    await send(gateway.chatTransport(responses), model, { body });
    assert.deepEqual(requests.at(-2).providerMetadata.openai, { include, ...(nativeReasoning && { reasoning: nativeReasoning }) });
    assert.equal(requests.at(-2).reasoning, 'low');
    assert.deepEqual(requests.at(-1).include, include);
    assert.deepEqual(requests.at(-1).reasoning, nativeReasoning ?? { effort: 'low' });
  }
});

test('Persistent is native on the wire and replays a saved tool-only turn in order', async () => {
  const model = 'openai/gpt-test';
  const output = [
    { type: 'reasoning_deadline', id: 'rd_1', deadline: '2026-12-08T14:00:00Z', reason: 'activated' },
    { type: 'current_time_reminder', id: 'ctr_1', current_time: '2026-12-07T14:00:00Z' },
    { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque-state' },
    { type: 'clock_call', id: 'cc_1', call_id: 'clk_1' },
    { type: 'clock_call_output', id: 'cco_1', call_id: 'clk_1', output: '2026-12-07T14:20:00Z' },
    { type: 'function_call', id: 'fc_1', call_id: 'call_lookup', name: 'lookup', arguments: '{}', status: 'completed' },
  ];
  const original = { reasoning: { effort: 'high' }, include: ['file_search_call.results'] };
  const selected = setOpenAIReasoningChoice(original, 'persistent');
  assert.deepEqual(original.reasoning, { effort: 'high' });
  assert.deepEqual(setOpenAIReasoningChoice(selected, 'medium').reasoning, { effort: 'medium' });
  const config = chatProviderRequest({ openai: selected }, model);
  const requests = [];
  const makeGateway = () => createGateway(root, id => keys[id], async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (String(url).endsWith('/api/chat')) return sse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']);
    const envelope = { id: 'resp_persistent', created_at: 1, model: body.model, usage: { input_tokens: 5, output_tokens: 2 } };
    return sse([{ type: 'response.created', response: { ...envelope, output: [] } },
      { type: 'response.completed', response: { ...envelope, output: requests.length === 1 ? output : [] } }]);
  });
  const read = async history => (await Array.fromAsync(readUIMessageStream({
    stream: await makeGateway().chatTransport(responses).sendMessages({ chatId: 'persistent', messages: history,
      body: { model, ...config, reasoning: 'high' }, trigger: 'submit-message' }),
  }))).at(-1);
  const user = messages[0];
  const saved = JSON.parse(JSON.stringify(await read([user])));
  const replay = saved.parts.find(part => part.providerMetadata?.openai?.responsesReplay).providerMetadata.openai.responsesReplay;
  assert.deepEqual(replay.items, output);
  const call = saved.parts.find(part => part.toolCallId === 'call_lookup');
  assert.equal(saved.parts.filter(part => part.toolCallId).length, 1);
  Object.assign(call, { state: 'output-available', output: 'Found it' });
  await read([user, saved]);
  for (const body of requests) {
    assert.equal(body.background, false);
    assert.equal(body.store, false);
    assert.deepEqual(body.reasoning, { experimental: { persistent: { deadline: '24h' } } });
    assert.deepEqual(body.include, ['file_search_call.results', 'reasoning.encrypted_content']);
    assert.equal(body.tools.filter(tool => tool.type === 'clock').length, 1);
  }
  const input = requests[1].input.slice(1);
  assert.deepEqual(input.slice(0, -1), output);
  assert.equal(input.at(-1).type, 'function_call_output');
  assert.equal(input.at(-1).call_id, 'call_lookup');
  await send(makeGateway().chatTransport('/api/chat'), model, { ...config, messages: [user, saved] });
  assert.deepEqual(requests.at(-1).messages[1], saved);
});

test('ordinary Responses replay keeps opaque reasoning and assistant phases across saved UI history and routes', async () => {
  const model = 'openai/gpt-test';
  const thought = { type: 'reasoning', id: 'rs_history', summary: [], encrypted_content: 'opaque-history-token' };
  const assistantItem = (phase, text) => ({ type: 'message', id: `msg_${phase}`, status: 'completed', role: 'assistant', phase,
    content: [{ type: 'output_text', text, annotations: [] }] });
  const first = assistantItem('commentary', 'An intermediate update');
  const last = assistantItem('final_answer', 'The final reply');
  const output = [first, thought, last];
  const requests = [];
  const makeGateway = () => createGateway(root, id => keys[id], async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (String(url).endsWith('/api/chat')) return sse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']);
    const envelope = { id: 'resp_history', created_at: 1, model: body.model, usage: { input_tokens: 5, output_tokens: 2 } };
    return sse([{ type: 'response.created', response: { ...envelope, output: [] } },
      ...output.map((item, output_index) => ({ type: 'response.output_item.done', item, output_index })),
      { type: 'response.completed', response: { ...envelope, output } }]);
  });
  const user = messages[0], followUp = messages[2];
  const config = chatProviderRequest({ openai: { reasoning: { context: 'all_turns' } } }, model);
  const read = async (history, body) => (await Array.fromAsync(readUIMessageStream({
    stream: await makeGateway().chatTransport(responses).sendMessages({ chatId: 'stateless', messages: history, body, trigger: 'submit-message' }),
  }))).at(-1);
  const saved = JSON.parse(JSON.stringify(await read([user], { model, ...config })));
  const replay = saved.parts.find(part => part.providerMetadata?.openai?.responsesReplay).providerMetadata.openai.responsesReplay;
  assert.deepEqual(replay, { model, items: output });
  await send(makeGateway().chatTransport('/api/chat'), model, { messages: [user, saved, followUp] });
  assert.deepEqual(requests.at(-1).messages[1], saved);

  // Old API Chat conversations store their native item on each Vercel part.
  const legacy = { id: saved.id, role: 'assistant', metadata: { model }, parts: output.map(item => ({
    type: item.type === 'message' ? 'text' : 'reasoning', text: item.content?.[0]?.text ?? '',
    providerMetadata: { openai: { nativeItem: item } },
  })) };
  for (const history of [saved, legacy]) {
    await read([user, history, followUp], { model, ...config });
    const body = requests.at(-1);
    assert.equal(body.store, false);
    assert.equal(body.previous_response_id, undefined);
    assert.equal(body.conversation, undefined);
    assert.deepEqual(body.input.slice(1, -1), output);
  }
  const off = chatProviderRequest({ openai: { include: [] } }, model);
  const optedOut = await read([user, saved, followUp], { model, ...off });
  assert.deepEqual(requests.at(-1).input.slice(1, -1), [first, last]);
  assert.doesNotMatch(JSON.stringify(optedOut), /opaque-history-token/);

  const other = 'openai/another-family';
  await read([user, saved, followUp], { model: other });
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /opaque-history-token/);
  assert.match(JSON.stringify(requests.at(-1)), /The final reply/);
  await send(makeGateway().chatTransport('/api/chat'), other, { messages: [user, legacy, followUp] });
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /opaque-history-token/);
});

test('OpenAI compaction saves the same non-executable activity across both routes and replays only the latest window', async () => {
  const model = 'openai/gpt-test';
  const older = { type: 'compaction', id: 'cmp_old', encrypted_content: 'old-token' };
  const latest = { type: 'compaction', id: 'cmp_latest', encrypted_content: 'last-token', future_field: { version: 1 } };
  const config = { type: 'configuration_update', reasoning: { effort: 'high' }, text: { format: { type: 'text' } }, future_field: true };
  const output = [older, latest, config];
  const requests = [];
  const makeGateway = () => createGateway(root, id => keys[id], async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (String(url).endsWith('/api/chat')) return sse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']);
    if (String(url).endsWith(chat)) return response(chat, body.model);
    if (requests.length !== 1) return response(responses, body.model);
    const envelope = { id: 'resp_compaction', created_at: 1, model: body.model, usage: { input_tokens: 1200, output_tokens: 20 } };
    return sse([{ type: 'response.created', response: { ...envelope, output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...older, encrypted_content: '' } },
      { type: 'response.output_item.done', output_index: 0, item: older },
      { type: 'response.completed', response: { ...envelope, output } }]);
  });
  const history = [messages[0]];
  const settings = { model, providerMetadata: { openai: { context_management: [{ type: 'compaction', compact_threshold: 1000 }], include: [] } } };
  const chunks = await send(makeGateway().chatTransport(responses), model, { messages: history, body: settings });
  const saved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream: ReadableStream.from(chunks) }))).at(-1)));
  const cards = saved.parts.filter(isOpenAICompaction);
  assert.deepEqual(cards.map(part => [part.toolCallId, part.state, part.providerExecuted, part.output]), [older, latest].map(item =>
    [`openai-compaction:${item.id}`, 'output-available', true, { status: 'completed' }]));
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'tool-input-available').map(chunk => chunk.toolName), ['openai_compaction', 'openai_compaction']);
  assert.equal(chunks.filter(chunk => chunk.type === 'tool-output-available').length, 2);
  assert.equal(chunks.some(chunk => chunk.type === 'tool-approval-request'), false);
  assert.equal(openAIProgramContinuation(saved.parts, model), false);
  assert.equal(continueToolPolicy({ toolChoice: 'auto', maxToolCalls: 1, stopTools: [] }, saved.parts, { seen: new Set(), completed: 0 }), 'auto');
  assert.deepEqual(cards[0].resultProviderMetadata.openai.responsesReplay, { model, automaticCompaction: true, items: output });

  const continuation = [history[0], saved, messages[2]];
  await send(makeGateway().chatTransport('/api/chat'), model, { messages: continuation });
  const persistedByCompatibilityRoute = requests.at(-1).messages[1];
  assert.deepEqual(persistedByCompatibilityRoute, saved);
  await send(makeGateway().chatTransport(responses), model, { messages: [history[0], persistedByCompatibilityRoute, messages[2]],
    body: { model, instructions: ['Current developer instructions'] } });
  const wire = requests.at(-1);
  assert.deepEqual(wire.input.slice(1, -1), [latest, config]);
  assert.match(JSON.stringify(wire.input[0]), /Current developer instructions/);
  assert.match(JSON.stringify(wire.input.at(-1)), /Follow-up/);
  assert.doesNotMatch(JSON.stringify(wire), /old-token|Hello|openai_compaction|function_call/);
  assert.equal(wire.store, false);

  for (const [endpoint, nextModel] of [[responses, 'openai/another-model'], [chat, model], ['/api/chat', 'openai/another-model']]) {
    await send(makeGateway().chatTransport(endpoint), nextModel, { messages: continuation });
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /last-token|openai_compaction/);
    assert.match(JSON.stringify(requests.at(-1)), /Hello/);
  }
});

test('a later tool result, unverified checkpoint or stateful request keeps the original Responses prefix', () => {
  const model = 'openai/gpt-test';
  const latest = { type: 'compaction', id: 'cmp_latest', encrypted_content: 'opaque' };
  const turn = { id: 'assistant', role: 'assistant', parts: [{ type: 'reasoning', text: '',
    providerMetadata: { openai: { responsesReplay: { model, automaticCompaction: true, items: [latest] } } } }] };
  const call = { type: 'function_call', call_id: 'call_inflight', name: 'lookup', arguments: '{}' };
  const reply = { type: 'function_call_output', call_id: call.call_id, output: 'finished' };
  const user = { role: 'user', content: 'original' };
  for (const [suffix, options] of [[[reply], {}], [[{ ...latest, id: 'cmp_unknown' }], {}], [[], { previous_response_id: 'resp_stored' }],
    [[{ type: 'compaction_trigger' }], {}]]) {
    const history = prepareOpenAIResponsesHistory([turn], model, true, false);
    const original = JSON.stringify({ ...options, input: [user, call, { role: 'assistant', content: history.messages[0].parts[0].text }, ...suffix] });
    const assembled = history.body(original);
    assert.deepEqual(JSON.parse(assembled).input, [user, call, latest, ...suffix]);
    assert.equal(history.prune(assembled), assembled);
  }
});

test('stateless Responses replays native program IDs, hosted search and calls, and parallel client results', async () => {
  const model = 'openai/gpt-test';
  const program = { type: 'program', id: 'cm_native', call_id: 'call_program', code: 'text(await tools.lookup({}));', fingerprint: 'opaque' };
  const reasoning = { type: 'reasoning', id: 'rs_program', summary: [], encrypted_content: 'encrypted' };
  const caller = { type: 'program', caller_id: program.call_id };
  const outputSchema = { type: 'object', properties: { found: { type: 'boolean' } }, required: ['found'], additionalProperties: false };
  const loaded = { type: 'function', name: 'lookup', parameters: { type: 'object' }, output_schema: outputSchema,
    allowed_callers: ['programmatic'], defer_loading: true };
  const search = [{ type: 'tool_search_call', id: 'tsc_inventory', execution: 'server', status: 'completed', call_id: null, arguments: { paths: ['lookup'] } },
    { type: 'tool_search_output', id: 'tso_inventory', execution: 'server', status: 'completed', call_id: null, tools: [loaded] }];
  const connector = { type: 'mcp', server_label: 'inventory', server_url: 'https://inventory.example.test/mcp', allowed_callers: ['programmatic'], require_approval: 'never' };
  const hosted = { type: 'mcp_call', id: 'mcp_inventory', server_label: 'inventory', name: 'lookup', arguments: '{}', output: '{}', caller };
  const calls = ['one', 'two'].map(key => ({ type: 'function_call', id: `fc_${key}`, call_id: `call_${key}`,
    name: 'lookup', status: 'completed', arguments: '{}', caller }));
  const result = { type: 'program_output', id: 'cmo_native', call_id: program.call_id, result: 'done', status: 'completed' };
  const requests = [];
  const transport = createGateway(root, id => keys[id], async (_url, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length > 2) return response(responses, model);
    const output = requests.length === 1 ? [reasoning, ...search, program, hosted, ...calls] : [result];
    const envelope = { id: `resp_${requests.length}`, created_at: 1, model, usage: { input_tokens: 5, output_tokens: 2 }, output };
    return sse([{ type: 'response.created', response: { ...envelope, output: [] } },
      ...output.flatMap((item, output_index) => [
        ...(item.type === 'function_call' ? [{ type: 'response.output_item.added', item: { ...item, arguments: '', status: 'in_progress' }, output_index }] : []),
        { type: 'response.output_item.done', item, output_index },
      ]),
      { type: 'response.completed', response: envelope }]);
  }).chatTransport(responses);
  const body = { model, tools: [{ name: 'lookup', inputSchema: { type: 'object' }, outputSchema, allowed_callers: ['programmatic'], defer_loading: true }],
    providerMetadata: { openai: { tools: [{ type: 'programmatic_tool_calling' }, { type: 'tool_search' }, connector] } } };
  const user = messages.slice(0, 1);
  const read = async (messages, message) => (await Array.fromAsync(readUIMessageStream({ message,
    stream: await transport.sendMessages({ chatId: 'conversation', messages, body, trigger: 'submit-message' }) }))).at(-1);
  const first = JSON.parse(JSON.stringify(await read(user)));
  assert.ok(first.parts.some(part => part.toolName === 'programmatic_tool_calling' && part.providerExecuted));
  assert.deepEqual(requests[0].tools.find(tool => tool.name === 'lookup').output_schema, outputSchema);
  const client = first.parts.filter(part => !part.providerExecuted && (part.type === 'tool-lookup' || part.toolName === 'lookup'));
  assert.equal(client.length, 2);
  for (const part of client) { part.state = 'output-available'; part.output = { found: true }; }
  const second = JSON.parse(JSON.stringify(await read([...user, first], first)));
  assert.equal(requests[1].store, false);
  assert.equal(requests[1].previous_response_id, undefined);
  assert.deepEqual(requests[1].input.slice(1, 8), [reasoning, ...search, program, hosted, ...calls]);
  assert.deepEqual(requests[1].input.filter(item => item.type === 'function_call_output').map(item => [item.call_id, item.caller]),
    calls.map(call => [call.call_id, caller]));
  assert.ok(second.parts.some(part => part.providerExecuted && part.output?.result === 'done'));
  assert.ok(openAIProgramContinuation(second.parts.slice(second.parts.findLastIndex(part => part.type === 'step-start') + 1), model));
  await read([...user, second], second);
  assert.deepEqual(requests[2].input.filter(item => item.type === 'program' || item.type === 'program_output'), [program, result]);
});

test('a legacy program call ID cannot be submitted as an OpenAI item ID', async () => {
  const model = 'openai/gpt-test';
  let requested = false;
  const transport = createGateway(root, id => keys[id], async () => {
    requested = true;
    return response(responses, model);
  }).chatTransport(responses);
  const chunks = await send(transport, model, { messages: [messages[0], { id: 'old', role: 'assistant', metadata: { model }, parts: [
    { type: 'dynamic-tool', toolName: 'programmatic_tool_calling', toolCallId: 'call_lost', providerExecuted: true,
      state: 'output-available', input: { code: 'text(1);', fingerprint: 'opaque' }, output: { result: '1', status: 'incomplete' } },
  ] }], body: { model, providerMetadata: { openai: { tools: [{ type: 'programmatic_tool_calling' }] } } } });
  assert.equal(requested, false);
  assert.ok(chunks.some(chunk => chunk.type === 'error' && chunk.errorText.includes('original OpenAI program item ID')));
});

test('a failed program followed by a direct call replays in order without attaching a caller to the direct result', () => {
  const model = 'openai/gpt-test';
  const program = { type: 'program', id: 'cm_failed', call_id: 'call_program', code: 'text(await tools.lookup({}));', fingerprint: 'opaque' };
  const failure = { type: 'program_output', id: 'cmo_failed', call_id: 'call_program', result: 'Tool is unavailable', status: 'incomplete' };
  const fallback = { type: 'function_call', id: 'fc_fallback', call_id: 'call_direct', name: 'lookup', arguments: '{}' };
  const result = { type: 'function_call_output', call_id: fallback.call_id, output: '{"found":true}' };
  const prepared = prepareOpenAIResponsesHistory([{ role: 'assistant', id: 'assistant', parts: [
    { type: 'dynamic-tool', toolName: 'programmatic_tool_calling', toolCallId: 'program-card', providerExecuted: true,
      state: 'output-available', input: { code: program.code }, output: { status: 'incomplete' },
      callProviderMetadata: { openai: { responsesHosted: true, responsesReplay: { model, items: [program, failure, fallback] } } } },
  ] }], model, true, false);
  const marker = prepared.messages[0].parts[0].text;
  const body = JSON.parse(prepared.body(JSON.stringify({ input: [{ role: 'assistant', content: marker }, { ...fallback, id: undefined }, result] })));
  assert.deepEqual(body.input, [program, failure, fallback, result]);
});

test('GPT Audio Responses replay retains the provider receipt without requiring an MCP server', () => {
  const model = 'openai/gpt-audio-1.5';
  const receipt = { type: 'mcp_call', id: 'mcp_openai_audio_fixture', server_label: 'openai', name: 'audio_generation',
    arguments: '{}', status: 'completed', output: { content: [], _meta: { openai: { audio: { id: 'audio_1', expires_at: 4102444800 } } } } };
  const prepared = prepareOpenAIResponsesHistory([{ role: 'assistant', id: 'assistant', parts: [
    { type: 'dynamic-tool', toolName: receipt.name, toolCallId: receipt.id, providerExecuted: true, state: 'output-available',
      input: {}, output: receipt, callProviderMetadata: { openai: { responsesHosted: true, responsesReplay: { model, items: [receipt] } } } },
  ] }], model, true, false, undefined, true);
  const marker = prepared.messages[0].parts[0].text;
  const body = JSON.parse(prepared.body(JSON.stringify({ input: [{ role: 'assistant', content: marker }, { role: 'user', content: 'again' }] })));
  assert.deepEqual(body.input[0], receipt);
  assert.equal(body.input[1].role, 'user');
});

test('native hosted search and MCP replay from the same saved UI history on Responses and API chat', async () => {
  const model = 'openai/gpt-6.1-terra';
  const connector = { type: 'mcp', server_label: 'countries', server_url: 'https://countries.example.test/mcp', defer_loading: true,
    allowed_tools: { read_only: true }, require_approval: 'never' };
  const body = { model, providerMetadata: { openai: { tools: [{ type: 'tool_search' }, connector] } } };
  const items = [
    { type: 'reasoning', id: 'rs_countries', summary: [], encrypted_content: 'opaque-reasoning' },
    { type: 'tool_search_call', id: 'tsc_countries', execution: 'server', status: 'completed', call_id: null, arguments: { paths: ['countries'] } },
    { type: 'tool_search_output', id: 'tso_countries', execution: 'server', status: 'completed', call_id: null, tools: [connector] },
    { type: 'mcp_list_tools', id: 'mcpl_countries', server_label: 'countries', tools: [{ name: 'lookup', input_schema: { type: 'object' } }] },
    { type: 'mcp_call', id: 'mcp_countries', status: 'completed', server_label: 'countries', name: 'lookup', arguments: '{}', output: 'NL' },
    { type: 'message', id: 'msg_countries', role: 'assistant', status: 'completed', phase: 'final_answer',
      content: [{ type: 'output_text', text: 'I found the country tools.', annotations: [] }] },
  ];
  const gateway = createGateway(root, request => ({ [`X-${request.provider}-Key`]: keys[request.provider] }), async (url, init) => {
    const request = JSON.parse(init.body);
    if (String(url).endsWith('/api/chat')) {
      // Mirrors the gateway's provider-keyed UI frames; the gateway regression exercises the real producer.
      const call = items[1];
      const searchOutput = items[2];
      const part = { toolCallId: call.id, dynamic: true, providerExecuted: true };
      const nativeMeta = item => ({ openai: { model, itemId: item.id, responsesHosted: true, nativeItem: item } });
      return sse([{ type: 'start' }, { type: 'start-step' },
        { type: 'tool-input-available', ...part, toolName: 'tool_search', input: { arguments: call.arguments, call_id: null }, providerMetadata: nativeMeta(call) },
        { type: 'tool-output-available', ...part, output: { tools: searchOutput.tools },
          providerMetadata: { openai: { ...nativeMeta(searchOutput).openai, responsesReplay: { model, items } } } },
        { type: 'text-start', id: items[5].id }, { type: 'text-delta', id: items[5].id, delta: items[5].content[0].text },
        { type: 'text-end', id: items[5].id }, { type: 'finish', finishReason: 'stop' }, '[DONE]']);
    }
    assert.deepEqual(request.tools, body.providerMetadata.openai.tools);
    const envelope = { id: 'resp_countries', created_at: 1, model, usage: { input_tokens: 5, output_tokens: 10, total_tokens: 15 } };
    return sse([{ type: 'response.created', response: envelope },
      { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: items[0].id, summary: [] } },
      ...items.map((item, output_index) => ({ type: 'response.output_item.done', output_index, item })),
      { type: 'response.completed', response: { ...envelope, status: 'completed', output: items } }]);
  });
  const first = await gateway.chatTransport(responses).sendMessages({ chatId: 'countries', messages: [messages[0]], body, trigger: 'submit-message' });
  const saved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream: first, terminateOnError: true }))).at(-1)));
  const cards = saved.parts.filter(part => part.type === 'dynamic-tool');
  assert.equal(cards.filter(part => part.toolName === 'tool_search').length, 1);
  assert.deepEqual(cards.find(part => part.toolName === 'tool_search').resultProviderMetadata.openai.nativeItem, items[2]);
  assert.equal(cards.find(part => part.toolCallId === 'mcp_countries').state, 'output-available');
  assert.ok(cards.every(part => part.providerExecuted));
  const poland = { id: 'poland', role: 'user', parts: [{ type: 'text', text: 'poland' }] };
  const history = [messages[0], saved, poland];
  const fresh = createGateway(root, request => ({ [`X-${request.provider}-Key`]: keys[request.provider] }), async (url, init) => {
    const request = JSON.parse(init.body);
    if (String(url).endsWith('/api/chat')) {
      assert.deepEqual(request.messages[1].parts, saved.parts);
      return sse([{ type: 'start' }, { type: 'finish', finishReason: 'stop' }, '[DONE]']);
    }
    if (request.model === model) assert.deepEqual(request.input.slice(1, -1), items);
    else assert.doesNotMatch(JSON.stringify(request), /tsc_countries|mcp_countries|opaque-reasoning/);
    assert.equal(request.store, false);
    assert.equal(request.previous_response_id, undefined);
    return response(responses, request.model);
  });
  for (const [endpoint, options] of [[responses, body], ['/api/chat', body], [responses, { model: 'openai/gpt-4.1-mini' }], [responses, body]]) {
    const parts = await send(fresh.chatTransport(endpoint), options.model, { body: options, messages: history });
    assert.deepEqual(parts.filter(part => part.type === 'error'), []);
  }
  const apiStream = await gateway.chatTransport('/api/chat').sendMessages({ chatId: 'countries', messages: [messages[0]], body, trigger: 'submit-message' });
  const apiSaved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream: apiStream, terminateOnError: true }))).at(-1)));
  const continued = await send(fresh.chatTransport(responses), model, { body, messages: [messages[0], apiSaved, poland] });
  assert.deepEqual(continued.filter(part => part.type === 'error'), []);
});

test('Anthropic hosted search keeps native blocks in UI metadata across Messages and API chat', async () => {
  const model = 'anthropic/claude-sonnet';
  const native = [{ type: 'tool_search_tool_bm25_20251119', name: 'tool_search_tool_bm25' },
    { name: 'lookup', input_schema: { type: 'object' }, defer_loading: true }];
  const body = { model, providerMetadata: { anthropic: { tools: native, max_tokens: 64 } } };
  const call = { type: 'server_tool_use', name: 'tool_search_tool_bm25', id: 'srvtoolu_countries', input: { query: 'countries' } };
  const result = { type: 'tool_search_tool_result', tool_use_id: call.id,
    content: { type: 'tool_search_tool_search_result', tool_references: [{ type: 'tool_reference', tool_name: 'lookup' }] } };
  const makeGateway = fetcher => createGateway(root, () => ({ 'X-Anthropic-Key': keys.anthropic }), fetcher);
  const gateway = makeGateway(async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body).tools, native);
    return sse([
      { type: 'message_start', message: { type: 'message', id: 'message-search', model, role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Looking for tools.' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { ...call, input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"query":"countries"}' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: result },
      { type: 'content_block_stop', index: 2 },
      { type: 'content_block_start', index: 3, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 3, delta: { type: 'text_delta', text: 'Found a tool.' } },
      { type: 'content_block_stop', index: 3 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ]);
  });
  const stream = await gateway.chatTransport(messagesApi).sendMessages({ chatId: 'anthropic-search', messages: [messages[0]], body, trigger: 'submit-message' });
  const saved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1)));
  const tool = saved.parts.find(part => part.toolCallId === call.id);
  assert.equal(tool.providerExecuted, true);
  assert.deepEqual(tool.callProviderMetadata.anthropic.nativeBlock, call);
  assert.deepEqual(tool.resultProviderMetadata.anthropic.nativeBlock, result);
  const fresh = makeGateway(async (url, init) => {
    const request = JSON.parse(init.body);
    if (String(url).endsWith('/api/chat')) {
      assert.deepEqual(request.messages[1].parts.find(part => part.toolCallId === call.id), tool);
      return sse([{ type: 'start' }, { type: 'finish', finishReason: 'stop' }, '[DONE]']);
    }
    assert.equal(request.messages[1].content[0].text, 'Looking for tools.');
    assert.deepEqual(request.messages[1].content.slice(1, 3), [call, result]);
    assert.deepEqual(request.tools, native);
    return response(messagesApi, model);
  });
  for (const route of [messagesApi, '/api/chat']) {
    const frames = await send(fresh.chatTransport(route), model, { body, messages: [messages[0], saved, messages[2]] });
    assert.deepEqual(frames.filter(part => part.type === 'error'), []);
  }
});

test('Anthropic Messages resumes a saved program with its container and a single client result batch', async () => {
  const model = 'anthropic/claude-sonnet';
  const lookup = { name: 'lookup', inputSchema: { type: 'object' }, allowed_callers: ['programmatic'] };
  const code = { name: 'code_execution', type: 'code_execution_20260521' };
  const body = { model, tools: [lookup], providerMetadata: { anthropic: { tools: [code], max_tokens: 64 } } };
  const container = { id: 'container_saved', expires_at: '2026-12-08T09:15:00Z' };
  const parent = { type: 'server_tool_use', name: 'code_execution', id: 'srvtoolu_parent', input: { code: '# fixture' } };
  const caller = { type: 'code_execution_20260120', tool_id: parent.id };
  const calls = ['toolu_one', 'toolu_two'].map(id => ({ type: 'tool_use', id, name: lookup.name, input: {}, caller }));
  const content = [{ type: 'text', text: 'Looking up rows.' }, parent, ...calls];
  const makeGateway = fetcher => createGateway(root, () => ({ 'X-Anthropic-Key': keys.anthropic }), fetcher);
  let initialTools;
  const gateway = makeGateway(async (_url, init) => {
    initialTools = JSON.parse(init.body).tools;
    assert.deepEqual(initialTools.find(tool => tool.name === lookup.name).allowed_callers, ['programmatic']);
    return sse([
      { type: 'message_start', message: { type: 'message', id: 'msg_pause', model, role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 0 } } },
      ...content.flatMap((block, index) => [
        { type: 'content_block_start', index, content_block: block.type === 'text' ? { type: 'text', text: '' } : block },
        ...(block.type === 'text' ? [{ type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } }] : []),
        { type: 'content_block_stop', index },
      ]),
      { type: 'message_delta', delta: { stop_reason: 'tool_use', container }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ]);
  });
  const stream = await gateway.chatTransport(messagesApi).sendMessages({ chatId: 'anthropic-program', messages: [messages[0]], body,
    trigger: 'submit-message' });
  const saved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1)));
  assert.deepEqual(saved.parts.find(part => part.type === 'reasoning').providerMetadata.anthropic.nativeMessagesStep.content, content);
  assert.equal(saved.parts.find(part => part.toolCallId === parent.id).providerExecuted, true);
  for (const call of calls) {
    const part = saved.parts.find(part => part.toolCallId === call.id);
    assert.equal(part.providerExecuted, false);
    assert.deepEqual(part.callProviderMetadata.anthropic.nativeBlock.caller, caller);
    Object.assign(part, { state: 'output-available', output: `result:${call.id}` });
  }

  const fresh = makeGateway(async (_url, init) => {
    const request = JSON.parse(init.body);
    assert.deepEqual(request.tools, initialTools);
    assert.equal(request.container, container.id);
    assert.deepEqual(request.messages[1].content, content);
    assert.equal(request.messages[2].role, 'user');
    assert.deepEqual(request.messages[2].content.map(part => [part.type, part.tool_use_id]), calls.map(call => ['tool_result', call.id]));
    assert.deepEqual(request.messages[2].content.map(part => part.content), calls.map(call => `result:${call.id}`));
    return response(messagesApi, model);
  });
  const chunks = await send(fresh.chatTransport(messagesApi), model, { body, messages: [messages[0], saved] });
  assert.deepEqual(chunks.filter(part => part.type === 'error'), []);
});

for (const failed of [false, true]) test(`Anthropic Messages resumes deferred sandbox calls after ${failed ? 'failed' : 'successful'} native memory`, async () => {
  const model = 'anthropic/claude-sonnet';
  const tools = [{ name: 'code_execution', type: 'code_execution_20250825' }, { name: 'memory', type: 'memory_20250818' }];
  const body = { model, providerMetadata: { anthropic: { tools, max_tokens: 64 } } };
  const container = { id: 'container_document', expires_at: '2099-01-01T00:00:00Z' };
  const memory = { type: 'tool_use', name: 'memory', id: 'toolu_memory', input: { command: 'create', path: '/memories/report.txt', file_text: 'Fixture' } };
  const bash = { type: 'server_tool_use', name: 'bash_code_execution', id: 'srvtoolu_bash', input: { command: 'python /tmp/report.py' } };
  const editor = { type: 'server_tool_use', name: 'text_editor_code_execution', id: 'srvtoolu_editor', input: { command: 'view', path: '/tmp/report.py' } };
  const editorResult = { type: 'text_editor_code_execution_tool_result', tool_use_id: editor.id,
    content: { type: 'text_editor_code_execution_tool_result_error', error_code: 'file_not_found' } };
  const bashResult = { type: 'bash_code_execution_tool_result', tool_use_id: bash.id,
    content: { type: 'bash_code_execution_result', stdout: 'report.docx', stderr: '', return_code: 0,
      content: [{ type: 'bash_code_execution_output', file_id: 'file_document' }] } };
  const first = [editor, editorResult, memory, bash];
  const reply = (id, stop_reason, content) => sse([
    { type: 'message_start', message: { id, model, role: 'assistant', type: 'message', content: [], usage: { input_tokens: 8, output_tokens: 0 } } },
    ...content.flatMap((block, index) => [{ type: 'content_block_start', index, content_block: block.input ? { ...block, input: {} } : block },
      ...(block.input ? [{ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }] : []),
      { type: 'content_block_stop', index }]),
    { type: 'message_delta', delta: { stop_reason, container }, usage: { output_tokens: 5 } }, { type: 'message_stop' },
  ]);
  const transport = fetcher => createGateway(root, () => ({ 'X-Anthropic-Key': keys.anthropic }), fetcher).chatTransport(messagesApi);
  const stream = await transport(async () => reply('msg_mixed', 'tool_use', first)).sendMessages({ chatId: 'mixed-memory', messages: [messages[0]], body, trigger: 'submit-message' });
  const saved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1)));
  const answer = failed ? 'File /memories/report.txt already exists' : 'File created successfully';
  const memoryPart = saved.parts.find(part => part.toolCallId === memory.id);
  Object.assign(memoryPart, failed ? { state: 'output-error', errorText: answer } : { state: 'output-available', output: answer });
  // An old UI or an interrupted stream may mark a pending card as failed. It is not a provider result.
  Object.assign(saved.parts.find(part => part.toolCallId === bash.id), { state: 'output-error', errorText: 'Interrupted' });
  let resumed;
  const continued = await transport(async (_url, init) => {
    resumed = JSON.parse(init.body);
    return reply('msg_bash', 'end_turn', [bashResult]);
  }).sendMessages({ chatId: 'mixed-memory', messages: [messages[0], saved], body, trigger: 'submit-message' });
  const completed = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream: continued, message: saved, terminateOnError: true }))).at(-1)));
  assert.deepEqual(resumed.messages[1].content, first);
  assert.equal(resumed.container, container.id);
  assert.deepEqual(resumed.tools, tools);
  assert.deepEqual(resumed.messages[2].content, [{ type: 'tool_result', tool_use_id: memory.id, content: answer, ...(failed ? { is_error: true } : {}) }]);
  assert.deepEqual(completed.parts.find(part => part.resultProviderMetadata?.anthropic?.nativeBlock?.tool_use_id === bash.id)
    .resultProviderMetadata.anthropic.nativeBlock, bashResult);
  let next;
  const frames = await send(transport(async (_url, init) => { next = JSON.parse(init.body); return response(messagesApi, model); }), model,
    { body, messages: [messages[0], completed, messages[2]] });
  assert.deepEqual(frames.filter(frame => frame.type === 'error'), []);
  assert.deepEqual(next.messages[3].content, [bashResult]);
  assert.equal(next.container, undefined);
});

test('Anthropic Messages resumes the Word skill with its saved container options after client tools', async () => {
  const model = 'anthropic/claude-sonnet';
  const skills = [{ type: 'anthropic', skill_id: 'docx', version: 'latest' }];
  const options = { skills, future_field: { value: [null, false, 0] } };
  const container = { id: 'container_word', expires_at: '2099-01-01T00:00:00Z' };
  const code = { name: 'code_execution', type: 'code_execution_20250825' };
  const clock = { type: 'tool_use', id: 'toolu_clock', name: 'get_current_date_time', input: {} };
  const lookup = { type: 'tool_use', id: 'toolu_lookup', name: 'lookup', input: { user: 'fixture' } };
  const editor = { type: 'server_tool_use', id: 'srvtoolu_editor', name: 'text_editor_code_execution',
    input: { command: 'view', path: '/skills/docx/SKILL.md' } };
  const editorResult = { type: 'text_editor_code_execution_tool_result', tool_use_id: editor.id,
    content: { type: 'text_editor_code_execution_view_result', content: 'Word skill instructions', file_type: 'text', num_lines: 1, start_line: 1, total_lines: 1 } };
  const request = (configured = options) => ({ model, tools: [clock, lookup].map(({ name }) => ({ name, inputSchema: { type: 'object' } })),
    providerMetadata: { anthropic: { max_tokens: 64, tools: [code], container: configured } } });
  const transport = fetcher => createGateway(root, () => ({ 'X-Anthropic-Key': keys.anthropic }), fetcher).chatTransport(messagesApi);
  const posted = [];
  const reply = (id, stop_reason, content, sandbox) => sse([
    { type: 'message_start', message: { id, model, role: 'assistant', type: 'message', content: [], usage: { input_tokens: 8, output_tokens: 0 } } },
    ...content.flatMap((block, index) => [{ type: 'content_block_start', index, content_block: block.input ? { ...block, input: {} } : block },
      ...(block.input ? [{ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }] : []),
      { type: 'content_block_stop', index }]),
    { type: 'message_delta', delta: { stop_reason, ...(sandbox && { container: sandbox }) }, usage: { output_tokens: 5 } }, { type: 'message_stop' },
  ]);
  const save = async (result, previous, body = request()) => {
    const stream = await transport(async (_url, init) => { posted.push(JSON.parse(init.body)); return result; }).sendMessages({
      chatId: 'word-skill', messages: previous ? [messages[0], previous] : [messages[0]], body, trigger: 'submit-message',
    });
    return JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream, message: previous, terminateOnError: true }))).at(-1)));
  };
  const markDone = (message, call, output) => Object.assign(message.parts.find(part => part.toolCallId === call.id), { state: 'output-available', output });

  const first = await save(reply('msg_clock', 'tool_use', [clock]));
  markDone(first, clock, 'Monday');
  const paused = await save(reply('msg_word', 'tool_use', [lookup, editor], container), first);
  markDone(paused, lookup, 'Fixture user');
  const saved = JSON.parse(JSON.stringify(paused));
  const completed = await save(reply('msg_done', 'end_turn', [editorResult], container), saved);
  assert.deepEqual(posted.slice(0, 2).map(body => body.container), [options, options]);
  assert.deepEqual(posted[2].container, { ...options, id: container.id });
  assert.deepEqual(posted[2].tools, posted[0].tools);
  assert.deepEqual(posted[2].messages.slice(1).map(message => message.content), [
    [clock], [{ type: 'tool_result', tool_use_id: clock.id, content: 'Monday' }],
    [lookup, editor], [{ type: 'tool_result', tool_use_id: lookup.id, content: 'Fixture user' }],
  ]);
  assert.deepEqual(completed.parts.find(part => part.resultProviderMetadata?.anthropic?.nativeBlock?.tool_use_id === editor.id)
    ?.resultProviderMetadata.anthropic.nativeBlock, editorResult);
  const next = await send(transport(async (_url, init) => {
    posted.push(JSON.parse(init.body));
    return response(messagesApi, model);
  }), model, { body: request(), messages: [messages[0], completed, messages[2]] });
  assert.deepEqual(next.filter(part => part.type === 'error'), []);
  assert.deepEqual(posted[3].container, options);
  assert.deepEqual(posted[3].messages[5].content, [editorResult]);
  assert.deepEqual(options, { skills, future_field: { value: [null, false, 0] } });

  for (const [configured, expected] of [[null, container.id], [container.id, container.id], [{ ...options, id: container.id }, { ...options, id: container.id }]]) {
    await save(reply('msg_done', 'end_turn', [editorResult], container), JSON.parse(JSON.stringify(paused)), request(configured));
    assert.deepEqual(posted.at(-1).container, expected);
  }
  const reject = transport(async () => { assert.fail('Invalid continuation must not reach Anthropic'); });
  for (const configured of ['container_other', { ...options, id: 'container_other' }, { ...options, id: 42 }, []]) {
    const frames = await send(reject, model, { body: request(configured), messages: [messages[0], paused] });
    assert.equal(frames.find(part => part.type === 'error')?.errorText, 'The Anthropic container does not match the paused sandbox.');
  }
  const missing = JSON.parse(JSON.stringify(paused));
  delete missing.parts.find(part => part.providerMetadata?.anthropic?.nativeMessagesStep).providerMetadata.anthropic.nativeMessagesStep.container;
  const frames = await send(reject, model, { body: request(), messages: [messages[0], missing] });
  assert.equal(frames.find(part => part.type === 'error')?.errorText, 'The paused Anthropic sandbox is missing its container ID.');
});

for (const endpoint of nativeChatEndpoints) test(`Copilot projects grounding sources and replays its continuation over ${endpoint}`, async () => {
  const model = 'copilot/copilot';
  const url = 'https://contoso.sharepoint.com/plan.docx';
  const copilot = { continuation: 'protected-reference', sources: [{ url, title: 'Plan' }] };
  const toolCallId = 'copilot_create_fixture';
  const activity = { call_id: toolCallId, provider_executed: true, name: 'create_conversation', input: {}, output: { continuation: 'initial-reference' } };
  const posted = [];
  const gateway = createGateway(root, () => ({ Authorization: 'Bearer gateway-token' }), async (_url, init) => {
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer gateway-token');
    posted.push(JSON.parse(init.body));
    const creation = posted.length === 1 ? { streaik_copilot_activity: activity } : {};
    if (endpoint === chat) return sse([
      { id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { role: 'assistant' } }], ...creation },
      { id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { content: 'Grounded' } }] },
      { id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], copilot },
      '[DONE]',
    ]);
    if (endpoint === messagesApi) return sse([
      { type: 'message_start', message: { type: 'message', id: 'm1', model, role: 'assistant', content: [], usage: { input_tokens: 0, output_tokens: 0 }, ...creation } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Grounded' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 0 } },
      { type: 'message_stop', metadata: { copilot } },
    ]);
    const response = { id: 'r1', created_at: 1, model };
    const item = { id: 'm1', type: 'message', role: 'assistant', status: 'in_progress', content: [] };
    return sse([
      { type: 'response.created', response: { ...response, ...creation } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: 'm1', delta: 'Grounded' },
      { type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed', content: [{ type: 'output_text', text: 'Grounded', annotations: [] }] } },
      { type: 'response.completed', response: { ...response, copilot } },
    ]);
  });
  const transport = gateway.chatTransport(endpoint);
  const parts = await send(transport, model, { messages: [messages[0]] });
  assert.deepEqual(parts.filter(part => part.type === 'error'), []);
  assert.equal(parts.find(part => part.type === 'text-delta').delta, 'Grounded');
  assert.deepEqual(parts.find(part => part.type === 'finish')?.messageMetadata.providerMetadata.copilot, copilot);
  assert.equal(parts.find(part => part.type === 'source-url')?.url, url);
  const inputs = parts.filter(part => part.type === 'tool-input-available');
  const outputs = parts.filter(part => part.type === 'tool-output-available');
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].toolName, 'create_conversation');
  assert.equal(inputs[0].providerExecuted, true);
  assert.equal(outputs.length, 1);
  assert.equal(outputs[0].toolCallId, toolCallId);
  assert.equal(outputs[0].providerExecuted, true);
  assert.ok(parts.indexOf(outputs[0]) < parts.findIndex(part => part.type === 'text-delta'));

  const stream = new ReadableStream({ start(controller) { for (const part of parts) controller.enqueue(part); controller.close(); } });
  const previous = (await Array.fromAsync(readUIMessageStream({ stream }))).at(-1);
  assert.equal(previous.parts.find(part => part.toolCallId === toolCallId)?.state, 'output-available');
  for (const metadata of [{ model }, previous.metadata]) {
    const continued = await send(transport, model, { messages: [messages[0], { ...previous, metadata }, messages[2]],
      body: { model, providerMetadata: { copilot: { timeZone: 'Europe/Amsterdam' } } } });
    assert.ok(!continued.some(part => part.type === 'tool-input-available' || part.type === 'tool-output-available'));
    assert.equal(posted.at(-1).copilot.continuation, metadata === previous.metadata ? copilot.continuation : 'initial-reference');
    assert.equal(posted.at(-1).copilot.timeZone, 'Europe/Amsterdam');
    assert.doesNotMatch(JSON.stringify(posted.at(-1).input ?? posted.at(-1).messages), /initial-reference|create_conversation/);
  }
});

test('hosted Responses selection preserves tools, scopes credentials and reports the chosen model', async () => {
  const first = 'openai/gpt-4.1-mini';
  const winner = 'anthropic/claude-test';
  const model = 'decider/selector';
  const models = [first, winner];
  const credentials = [];
  const tool = { name: 'lookup', description: 'Look up a fixture', inputSchema: { type: 'object', properties: {} } };
  const gateway = createGateway(root, request => {
    credentials.push(request);
    if (request.kind === 'decision') return { Authorization: 'Bearer selector-test-token' };
    return { [`X-${request.provider}-Key`]: `${request.provider}-test-key`, Authorization: 'Bearer not-the-selector', 'X-Unrelated-Key': 'not-forwarded' };
  }, async (url, init) => {
    assert.equal(url, new URL('v1/responses', root).href);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer selector-test-token');
    assert.equal(headers.get('x-openai-key'), 'openai-test-key');
    assert.equal(headers.get('x-anthropic-key'), 'anthropic-test-key');
    assert.equal(headers.get('x-unrelated-key'), null);
    const body = JSON.parse(init.body);
    assert.equal(body.model, model);
    assert.deepEqual(body.tools.filter(tool => tool.type === 'select_model'), [{ type: 'select_model', name: 'select_model', models }]);
    assert.ok(body.tools.some(tool => tool.type === 'function' && tool.name === 'lookup'));
    return response(responses, winner);
  });
  const parts = await send(gateway.chatTransport(responses), first, {
    body: { model: first, hostedModelSelection: { model, models }, tools: [tool] },
  });
  assert.equal(parts.find(part => part.type === 'finish')?.messageMetadata.model, winner);
  assert.deepEqual(credentials, [{ kind: 'decision', provider: 'decider' }, { kind: 'chat', provider: 'openai' }, { kind: 'chat', provider: 'anthropic' }]);
});

test('a fresh hosted Responses selection does not replay state from a matching selector model', async () => {
  const model = 'openai/gpt-6-luna';
  const winner = 'openai/gpt-6.1-terra';
  const url = new URL('v1/responses', root).href;
  const receipt = { type: 'mcp_call', id: 'mcp_streaik_fixture', name: 'lookup', server_label: 'inventory', arguments: '{}', output: 'Fixture result' };
  const history = [messages[0], { ...messages[1], metadata: { model, responsesMcp: {
    url, model, completed: [receipt], receipts: { [receipt.id]: 'fixture-receipt' },
  } }, parts: [...messages[1].parts, { type: 'reasoning', text: 'Earlier reasoning', state: 'done',
    providerMetadata: { openai: { itemId: 'rs_fixture', reasoningEncryptedContent: 'fixture-encrypted-reasoning' } },
  }] }, messages[2]];
  const posted = [];
  const gateway = createGateway(root, () => ({}), async (_url, init) => {
    posted.push(JSON.parse(init.body));
    return response(responses, posted.length === 1 ? model : winner);
  });
  const transport = gateway.chatTransport(responses);
  await send(transport, model, { messages: history });
  assert.ok(posted[0].input.some(item => item.type === 'reasoning'));
  assert.ok(posted[0].input.some(item => item.type === 'mcp_call'));
  const parts = await send(transport, model, {
    messages: history, body: { model, hostedModelSelection: { model, models: [model, winner] } },
  });
  assert.equal(parts.find(part => part.type === 'finish')?.messageMetadata.model, winner);
  assert.ok(JSON.stringify(posted[1].input).includes('Earlier reply'));
  assert.ok(!posted[1].input.some(item => item.type === 'mcp_call' || item.type === 'reasoning'));
  assert.equal(posted[1].streaik_mcp_history, undefined);
});

for (const source of ['saved', 'inline', 'kimi']) for (const endpoint of nativeChatEndpoints) test(`${source} managed handoff and steering reuse ${endpoint}`, async () => {
  const inline = source === 'inline';
  const provider = source === 'kimi' ? 'moonshot' : !inline && endpoint === messagesApi ? 'anthropic' : 'openai';
  const model = inline ? 'openai/gpt-5' : provider === 'anthropic' ? 'anthropic/agent/agent_test/env_test'
    : provider === 'moonshot' ? 'moonshot/agent/project/agent_test' : 'openai/agent/agent_test';
  const agent = { instructions: 'Keep replies short.', reasoning: { effort: 'low' } };
  const environment = { type: 'none' };
  const body = { model, ...(inline && chatProviderRequest({ openai: { agent, environment } }, model)) };
  const name = provider === 'anthropic' ? 'create_managed_agent_session' : provider === 'moonshot' ? 'kimi_agent_session' : 'create_openai_agent_session';
  const activity = { id: 'managed_session', type: provider === 'anthropic' ? 'streaik_anthropic_tool' : provider === 'moonshot' ? 'streaik_moonshot_tool' : 'streaik_openai_agent_tool',
    [provider === 'moonshot' ? 'tool_use_id' : 'call_id']: 'managed_session', name, input: {}, output: { session_reference: 'protected-test-token' }, provider_executed: true };
  const posted = [];
  const sessionOptions = body => provider === 'openai' ? body : provider === 'moonshot' ? body.moonshot?.hosted_agents : body.streaik_anthropic_managed_agents;
  const key = keys[provider] ?? 'fixture-moonshot';
  const gateway = createGateway(root, ({ provider }) => ({ [`X-${provider}-Key`]: key }), async (url, init) => {
    assert.equal(url, new URL(endpoint.slice(1), root).href);
    assert.equal(new Headers(init.headers).get(`x-${provider}-key`), key);
    const body = JSON.parse(init.body);
    posted.push(body);
    if (sessionOptions(body)?.session_input) return Response.json({ accepted: true });
    if (posted.length > 1) return response(endpoint, model);
    const frames = (await response(endpoint, model).text()).split('\n').filter(line => line.startsWith('data: '))
      .map(line => line.slice(6)).map(line => line === '[DONE]' ? line : JSON.parse(line));
    if (endpoint === chat) frames.unshift({ id: 'c1', object: 'chat.completion.chunk', created: 1, model,
      choices: [{ index: 0, delta: { [provider === 'moonshot' ? 'streaik_moonshot_tools' : 'streaik_openai_agent_tools']: [activity] } }] });
    else if (endpoint === responses) frames.splice(1, 0,
      { type: 'response.output_item.added', output_index: 10, item: activity },
      { type: 'response.output_item.done', output_index: 10, item: activity });
    else frames.splice(1, 0,
      { type: 'content_block_start', index: 10, content_block: { type: 'server_tool_use', id: activity.id, name, input: {} } },
      { type: 'content_block_stop', index: 10 },
      { type: 'content_block_start', index: 11, content_block: activity }, { type: 'content_block_stop', index: 11 });
    return sse(frames);
  });
  const transport = gateway.chatTransport(endpoint);
  const parts = await send(transport, model, { body });
  assert.deepEqual(posted[0].agent, inline ? agent : undefined);
  assert.deepEqual(posted[0].environment, inline ? environment : undefined);
  assert.equal(posted[0].streaik_openai_managed_agents, undefined);
  assert.equal(parts.find(part => part.type === 'tool-input-available')?.toolName, name);
  assert.equal(parts.find(part => part.type === 'tool-output-available')?.output.session_reference, 'protected-test-token');
  assert.equal(parts.find(part => part.type === 'text-delta')?.delta, 'native reply');
  assert.ok(!parts.some(part => part.type === 'error'));
  const history = [...messages.slice(0, 1), { id: 'initial', role: 'assistant', metadata: { model }, parts: [
    { type: 'dynamic-tool', toolName: name, toolCallId: activity.id, providerExecuted: true, state: 'output-available', input: {}, output: activity.output },
    { type: 'text', text: 'native reply' },
  ] }, ...messages.slice(-1)];
  if (provider === 'moonshot') {
    assert.equal(parts.find(part => part.type === 'start')?.messageMetadata?.model, model);
    history.splice(-1, 0, { id: 'steered', role: 'user', metadata: { steeredModel: model }, parts: [{ type: 'text', text: 'provider already accepted this' }] });
  }
  await send(transport, model, { messages: history, body });
  assert.equal(sessionOptions(posted[1]).session_reference, 'protected-test-token');
  assert.ok(!JSON.stringify(posted[1].messages ?? posted[1].input).includes('managed_session'));
  assert.ok(!JSON.stringify(posted[1].messages ?? posted[1].input).includes('provider already accepted this'));
  const id = crypto.randomUUID();
  assert.equal(await gateway.steerManagedAgent(endpoint, model, 'protected-test-token', id, 'Steer this', new AbortController().signal), true);
  const { session_reference, session_input } = sessionOptions(posted[2]);
  assert.equal(session_reference, 'protected-test-token');
  assert.deepEqual(session_input, { submission_id: id, text: 'Steer this' });
});

for (const direct of [false, true]) test(`${direct ? 'Direct' : 'Gateway'} native routes put queued text after all client results`, async () => {
  const history = [messages[0], { id: 'tool-message', role: 'assistant', parts: ['one', 'two'].map(toolCallId => ({
    type: 'dynamic-tool', toolName: 'lookup', toolCallId, state: 'output-available', input: {}, output: `result-${toolCallId}`,
  })) }, { ...messages[2], parts: [{ type: 'text', text: 'Queued after tools' }] }];
  for (const endpoint of nativeChatEndpoints) {
    const model = endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-5';
    let posted;
    const fetcher = async (_url, init) => { posted = JSON.parse(init.body); return response(endpoint, posted.model); };
    const client = direct ? createDirectChat(providers, id => keys[id], fetcher) : createGateway(root, () => ({}), fetcher);
    const parts = await send(client.chatTransport(endpoint), model, { messages: history });
    assert.ok(parts.some(part => part.type === 'text-delta'));
    if (endpoint === messagesApi) {
      assert.deepEqual(posted.messages.at(-1).content.map(block => block.type), ['tool_result', 'tool_result', 'text']);
      assert.deepEqual(posted.messages.at(-1).content.slice(0, 2).map(block => block.tool_use_id), ['one', 'two']);
    } else if (endpoint === responses) {
      assert.deepEqual(posted.input.slice(-3, -1).map(block => [block.type, block.call_id]), [['function_call_output', 'one'], ['function_call_output', 'two']]);
      assert.equal(posted.input.at(-1).role, 'user');
    } else {
      assert.deepEqual(posted.messages.slice(-3).map(block => block.role), ['tool', 'tool', 'user']);
      assert.deepEqual(posted.messages.slice(-3, -1).map(block => block.tool_call_id), ['one', 'two']);
    }
  }
});

for (const direct of [false, true]) test(`${direct ? 'Direct' : 'Gateway'} native routes serialize only their own reasoning fields`, async () => {
  const expectations = {
    [responses]: effort => ({ reasoning: { effort } }),
    [messagesApi]: effort => ({ thinking: { type: 'adaptive' }, output_config: { effort } }),
    [chat]: effort => ({ reasoning_effort: effort }),
  };
  for (const endpoint of nativeChatEndpoints) {
    const model = endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-5';
    let posted;
    const fetcher = async (_url, init) => {
      posted = JSON.parse(init.body);
      return response(endpoint, posted.model);
    };
    const client = direct ? createDirectChat(providers, id => keys[id], fetcher) : createGateway(root, () => ({}), fetcher);
    const transport = client.chatTransport(endpoint);
    for (const reasoning of [undefined, 'low', 'medium', 'high']) {
      const parts = await send(transport, model, { body: { model, reasoning } });
      assert.ok(parts.some(part => part.type === 'text-delta'));
      const fields = Object.fromEntries(Object.entries(posted).filter(([key]) => ['reasoning', 'thinking', 'output_config', 'reasoning_effort'].includes(key)));
      assert.deepEqual(fields, reasoning ? expectations[endpoint](reasoning) : {}, endpoint);
    }
    if (endpoint === responses) {
      await send(transport, model, { body: { model, reasoning: 'low', providerMetadata: { openai: { reasoning: { summary: 'auto' } } } } });
      assert.deepEqual(posted.reasoning, { effort: 'low', summary: 'auto' });
      await send(transport, model, { body: { model, reasoning: 'low', providerMetadata: { openai: { reasoning: { effort: 'high' } } } } });
      assert.deepEqual(posted.reasoning, { effort: 'high' });
    }
    if (endpoint === messagesApi) {
      const thinking = { type: 'enabled', budget_tokens: 1024 };
      await send(transport, model, { body: { model, reasoning: 'low', providerMetadata: { anthropic: { thinking } } } });
      assert.deepEqual(posted.thinking, thinking);
      assert.equal(posted.output_config, undefined);
    }
  }
});

test('native chat maps the saved Responses structure onto the selected route', async () => {
  const schema = { type: 'object', additionalProperties: false, properties: { answer: { type: 'string' } }, required: ['answer'] };
  const metadata = { name: 'answer', description: 'An answer', schema, strict: true };
  const structure = { type: 'json_schema', ...metadata };
  for (const endpoint of nativeChatEndpoints) {
    const model = endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-5';
    let posted;
    const gateway = createGateway(root, () => ({}), async (_url, init) => {
      posted = JSON.parse(init.body);
      return response(endpoint, posted.model);
    });
    const transport = gateway.chatTransport(endpoint);
    await send(transport, model, { body: { model, structure, reasoning: 'high' } });
    if (endpoint === messagesApi) {
      assert.deepEqual(posted.output_config, { effort: 'high', format: { type: 'json_schema', schema } });
      posted = undefined;
      const parts = await send(transport, model, { body: { model, structure: { ...structure, strict: false } } });
      assert.match(parts.find(part => part.type === 'error')?.errorText ?? '', /only supports strict/);
      assert.equal(posted, undefined);
    } else if (endpoint === responses) assert.deepEqual(posted.text.format, structure);
    else assert.deepEqual(posted.response_format, { type: 'json_schema', json_schema: metadata });
  }
});

test('Chat Completions shows compatible reasoning deltas separately from the answer', async () => {
  const model = 'openrouter/vendor/model';
  const gateway = createGateway(root, () => ({}), async () => sse([
    { id: 'c1', model, choices: [{ index: 0, delta: { reasoning_content: 'First. ' }, finish_reason: null }] },
    { id: 'c1', model, choices: [{ index: 0, delta: { reasoning: 'Second.' }, finish_reason: null }] },
    { id: 'c1', model, choices: [{ index: 0, delta: { content: 'Answer' }, finish_reason: 'stop' }] },
    '[DONE]',
  ]));
  const parts = await send(gateway.chatTransport(chat), model);
  assert.deepEqual(parts.filter(part => part.type === 'reasoning-delta').map(part => part.delta), ['First. ', 'Second.']);
  assert.equal(parts.filter(part => part.type === 'reasoning-end').length, 1);
  assert.equal(parts.find(part => part.type === 'text-delta')?.delta, 'Answer');
});

test('Messages follow-ups retain only signed reasoning for the same model', async () => {
  const model = 'anthropic/claude-sonnet-4-6';
  const history = [messages[0], { ...messages[1], metadata: { model }, parts: [
    { type: 'reasoning', text: 'Provider thought', providerMetadata: { anthropic: { signature: 'signed-thought' } } },
    { type: 'reasoning', text: 'Display only', providerMetadata: { anthropic: { signature: '' } } },
    ...messages[1].parts,
  ] }, messages[2]];
  const requests = [];
  const gateway = createGateway(root, () => ({}), async (_url, init) => {
    requests.push(init.body);
    return response(messagesApi, model);
  });
  const transport = gateway.chatTransport(messagesApi);
  await send(transport, model, { messages: history });
  await send(transport, 'anthropic/claude-opus-4-6', { messages: history });
  assert.match(requests[0], /signed-thought/);
  assert.doesNotMatch(requests[0], /Display only/);
  assert.doesNotMatch(requests[1], /signed-thought|Provider thought|Display only/);
  assert.match(requests[1], /Earlier reply/);
});

test('native gateway Messages exposes the download as a provider tool without replaying it', async () => {
  const model = 'anthropic/claude-sonnet-4-6';
  const toolCallId = 'streaik_download_fixture';
  const uri = 'urn:anthropic:container-file:file_sheet';
  const output = {
    content: [{ type: 'resource', resource: { uri, blob: 'UEsDBP8=', mimeType: 'application/octet-stream' } }],
    structuredContent: { uri, filename: 'report.xlsx' }, _meta: { 'streaik/gateway': { provider: 'anthropic' } },
  };
  const requests = [];
  const gateway = createGateway(root, () => ({}), async (_url, init) => {
    requests.push(init.body);
    if (requests.length > 1) return response(messagesApi, model);
    const blocks = [
      { type: 'text', text: '' },
      { type: 'mcp_tool_use', id: toolCallId, name: 'download_file', server_name: 'streaik-artifacts', input: { file_id: 'file_sheet' } },
      { type: 'mcp_tool_result', tool_use_id: toolCallId, is_error: false, content: JSON.stringify(output) },
      { type: 'mcp_tool_use', id: 'mcptoolu_other', name: 'download_file', server_name: 'other', input: {} },
      { type: 'mcp_tool_result', tool_use_id: 'mcptoolu_other', is_error: false, content: 'ordinary tool output' },
    ];
    return sse([
      { type: 'message_start', message: { type: 'message', id: 'artifact', model, role: 'assistant', content: [], usage: { input_tokens: 5, output_tokens: 0 } } },
      ...blocks.flatMap((content_block, index) => [
        { type: 'content_block_start', index, content_block },
        ...(index === 0 ? [{ type: 'content_block_delta', index, delta: { type: 'text_delta', text: 'The report is attached.' } }] : []),
        { type: 'content_block_stop', index },
      ]),
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }, { type: 'message_stop' },
    ]);
  });
  const transport = gateway.chatTransport(messagesApi);
  const stream = await transport.sendMessages({ chatId: 'conversation', messages: [messages[0]], body: { model }, trigger: 'submit-message' });
  const reply = (await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1);
  const download = reply.parts.find(part => part.toolCallId === toolCallId);
  assert.equal(download.providerExecuted, true);
  assert.equal(download.type, 'dynamic-tool');
  assert.deepEqual(download.output, output);
  assert.equal(reply.parts.find(part => part.toolCallId === 'mcptoolu_other').output, 'ordinary tool output');
  await send(transport, model, { messages: [messages[0], JSON.parse(JSON.stringify(reply)), messages[2]] });
  assert.doesNotMatch(requests[1], /streaik_download_fixture|file_sheet|UEsDBP8=/);
  assert.match(requests[1], /mcptoolu_other/);
  assert.match(requests[1], /The report is attached/);
});

for (const useDirect of [true, false]) test(`${useDirect ? 'Direct' : 'Gateway'} OpenAI keeps agent activity separate and replays it across routes`, async () => {
  const model = 'openai/gpt-6-luna';
  const rootAgent = { agent_name: '/root' }, child = { agent_name: '/root/research' };
  const outputText = text => ({ type: 'output_text', text, annotations: [], logprobs: [] });
  const spawn = { id: 'mac_1', type: 'multi_agent_call', agent: rootAgent, action: 'spawn_agent', call_id: 'spawn', arguments: '{"task_name":"research","message":"opaque-task"}' };
  const reason = { id: 'rs_1', type: 'reasoning', agent: child, encrypted_content: 'opaque-reasoning', summary: [] };
  const result = { id: 'maco_1', type: 'multi_agent_call_output', agent: rootAgent, action: 'spawn_agent', call_id: 'spawn', output: [outputText('{"task_name":"/root/research"}')] };
  const message = { id: 'amsg_1', type: 'agent_message', author: '/root', recipient: '/root/research', agent: child,
    content: [{ type: 'encrypted_content', encrypted_content: 'opaque-message' }] };
  const search = { id: 'ws_1', type: 'web_search_call', status: 'completed', agent: child,
    action: { type: 'search', query: 'botanical gardens', queries: ['botanical gardens', 'seed bank'] } };
  const answer = (id, agent, text) => ({ id, type: 'message', status: 'completed', agent, phase: 'final_answer', role: 'assistant', content: [outputText(text)] });
  const sub = answer('msg_child', child, 'child answer');
  const primary = answer('msg_root', rootAgent, 'root answer');
  const fn = { id: 'fc_1', type: 'function_call', status: 'completed', agent: child, call_id: 'call_read', name: 'lookup', arguments: '{"value": 1}' };
  const items = [reason, spawn, message, result, search, sub, fn, primary];
  const envelope = { id: 'resp_agents', created_at: 1, model: 'gpt-6-luna', usage: { input_tokens: 7, output_tokens: 4, total_tokens: 11 } };
  const added = (index, item) => ({ type: 'response.output_item.added', output_index: index, item });
  const done = (index, item) => ({ type: 'response.output_item.done', output_index: index, item });
  const delta = (index, item, text) => ({ type: 'response.output_text.delta', output_index: index, content_index: 0, item_id: item.id, delta: text });
  const frames = [
    { type: 'response.created', response: envelope }, added(1, { ...spawn, arguments: '' }), done(1, spawn),
    added(4, { ...search, status: 'in_progress' }), added(5, { ...sub, content: [], status: 'in_progress' }),
    added(7, { ...primary, content: [], status: 'in_progress' }), delta(5, sub, 'child '), delta(7, primary, 'root '),
    delta(5, sub, 'answer'), delta(7, primary, 'answer'), done(7, primary), done(5, sub),
    { type: 'response.completed', response: { ...envelope, status: 'completed', output: items } },
  ];
  const bodies = [];
  const fetcher = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    assert.equal(new Headers(init.headers).get('openai-beta'), 'responses_multi_agent=v1');
    if (String(url).endsWith('/api/chat')) return sse([{ type: 'start' }, { type: 'finish', finishReason: 'stop' }, '[DONE]']);
    return sse(frames);
  };
  const gateway = createGateway(root, () => ({}), fetcher);
  const direct = createDirectChat(providers, id => keys[id], fetcher);
  const body = { model, tools: [{ name: 'lookup', inputSchema: { type: 'object' } }], providerMetadata: { openai: { multi_agent: { enabled: true } } } };
  const headers = { 'OpenAI-Beta': 'responses_multi_agent=v1' };
  const first = await (useDirect ? direct : gateway).chatTransport(responses).sendMessages({ chatId: 'conversation', messages: [messages[0]], body, headers, trigger: 'submit-message' });
  const reply = (await Array.fromAsync(readUIMessageStream({ stream: first, terminateOnError: true }))).at(-1);
  const saved = JSON.parse(JSON.stringify(reply));
  assert.ok(saved.parts.every(part => !part.type.startsWith('data-')));
  const hosted = saved.parts.filter(part => part.providerExecuted);
  assert.deepEqual(hosted.map(part => [part.toolName, part.toolCallId, part.state]), [
    ['spawn_agent', 'spawn', 'output-available'], ['web_search', 'ws_1', 'output-available'],
  ]);
  assert.deepEqual(hosted[0].input, { agent: '/root', task_name: 'research' });
  assert.deepEqual(hosted[0].output, { task_name: '/root/research', status: 'completed' });
  assert.equal(hosted[1].input.agent, '/root/research');
  const replayParts = hosted.filter(part => part.resultProviderMetadata?.openai?.responsesReplay);
  assert.equal(replayParts.length, 1, 'keep one copy of the ordered wire history');
  const [trace] = replayParts;
  assert.deepEqual(trace.resultProviderMetadata.openai.responsesReplay, { model, items });
  assert.doesNotMatch(JSON.stringify(hosted.map(part => [part.input, part.output])), /opaque|child answer/);
  assert.equal(saved.parts.filter(part => part.type === 'text').map(part => part.text).join(''), 'root answer');
  const clientTool = saved.parts.find(part => part.toolCallId === 'call_read');
  assert.ok(clientTool, 'terminal-only client call should be actionable');
  assert.equal(saved.parts.filter(part => part.toolCallId && !part.providerExecuted).length, 1, 'hosted actions are not browser tool invocations');
  Object.assign(clientTool, { state: 'output-available', output: { checked: true } });
  const history = [messages[0], saved, messages[2]];
  await send((useDirect ? gateway : direct).chatTransport(responses), model, { messages: history, body, headers });
  const replay = bodies[1];
  assert.equal(replay.store, false);
  assert.equal(replay.previous_response_id, undefined);
  assert.deepEqual(replay.input.slice(1, items.length + 1), items);
  assert.deepEqual(replay.input.filter(item => item.call_id === 'call_read').map(item => item.type), ['function_call', 'function_call_output']);
  assert.doesNotMatch(JSON.stringify(replay), /streaik-native-history:/);
  await send(gateway.chatTransport('/api/chat'), model, { messages: history, body, headers });
  assert.deepEqual(bodies[2].messages[1].parts.find(part => part.toolCallId === trace.toolCallId), trace);

  const oldHistory = [messages[0], { ...saved, parts: [
    { type: 'text', text: 'ordinary saved answer' }, { type: 'data-experimental-activity', data: { items } },
  ] }, messages[2]];
  await send(gateway.chatTransport('/api/chat'), model, { messages: oldHistory, body, headers });
  assert.deepEqual(bodies[3].messages[1].parts, [{ type: 'text', text: 'ordinary saved answer' }]);
});

test('Gateway Responses streams hosted call cards and excludes them from the next stateless request', async () => {
  const model = 'mistral/mistral-large-latest';
  const requests = [];
  const hostedMcp = [{ type: 'mcp', server_label: 'inventory', server_url: 'https://inventory.example.test/mcp', require_approval: 'never' }];
  const activity = { callId: 'fixture_hosted_call', name: 'streaik_inventory_lookup', input: { sku: 'A-1' }, output: null, error: null };
  const frame = fields => new TextEncoder().encode(`event: streaik.hosted_tool_activity\ndata: ${JSON.stringify({
    type: 'streaik.hosted_tool_activity', activity: { ...activity, ...fields },
  })}\n\n`);
  let downstream;
  const gateway = createGateway(root, () => ({ authorization: 'Bearer model-key' }), async (_url, init) => {
    assert.equal(new Headers(init.headers).get('x-streaik-hosted-tool-activity'), '1');
    const body = JSON.parse(init.body);
    requests.push(body);
    if (requests.length > 1) return response(responses, model);
    return new Response(new ReadableStream({ start(controller) {
      downstream = controller;
      controller.enqueue(frame({ callId: 'unmatched', output: 'Not a result to render' }));
      controller.enqueue(frame({}));
    } }), { headers: { 'content-type': 'text/event-stream' } });
  });
  const transport = gateway.chatTransport(responses);
  const body = { model, hostedMcp };
  const user = messages[0];
  const chunks = await transport.sendMessages({ chatId: 'conversation', messages: [user], body, trigger: 'submit-message', abortSignal: AbortSignal.timeout(5000) });
  const replies = readUIMessageStream({ stream: chunks, terminateOnError: true })[Symbol.asyncIterator]();
  try {
    let reply;
    do {
      const next = await replies.next();
      assert.equal(next.done, false, 'expected hosted tool activity before the model reply');
      reply = next.value;
    } while (!reply.parts.some(part => part.type === 'dynamic-tool'));
    const [part] = reply.parts;
    assert.equal(part.state, 'input-available');
    assert.equal(part.providerExecuted, true);
    assert.equal(part.toolMetadata.streaikHosted, true);
    assert.deepEqual(part.input, { sku: 'A-1' });
    downstream.enqueue(frame({ name: 'wrong_tool', output: 'Wrong name' }));
    downstream.enqueue(frame({ output: { result: 'Found' } }));
    downstream.enqueue(frame({ output: 'Duplicate' }));
    downstream.enqueue(new Uint8Array(await response(responses, model).arrayBuffer()));
    downstream.close();
    for (;;) {
      const next = await replies.next();
      if (next.done) break;
      reply = next.value;
    }
    assert.deepEqual(reply.parts.filter(part => part.type === 'dynamic-tool').map(part => part.output), [{ result: 'Found' }]);
    assert.ok(reply.parts.some(part => part.type === 'text' && part.text === 'native reply'));

    await send(transport, model, { messages: [user, reply, messages[2]], body });
    assert.equal(requests.length, 2);
    assert.equal(requests[1].store, false);
    assert.match(JSON.stringify(requests[1].input), /native reply/);
    assert.doesNotMatch(JSON.stringify(requests[1].input), /fixture_hosted_call|streaik_inventory_lookup|Found|function_call/);
  } finally {
    await replies.return();
  }
});

test('Gateway Responses replays a signed hosted MCP result in order without creating a second tool card', async () => {
  const model = 'openai/gpt-6.1-terra';
  const hostedMcp = [{ type: 'mcp', server_label: 'countries', server_url: 'https://countries.example.test/mcp',
    defer_loading: true, require_approval: 'never' }];
  const body = { model, hostedMcp, providerMetadata: { openai: { tools: [{ type: 'tool_search' }] } } };
  const output = { content: [{ type: 'text', text: 'Warsaw' }] };
  const marker = { type: 'mcp_call', id: 'mcp_streaik_poland', server_label: 'countries', name: 'lookup',
    status: 'completed', arguments: '{"cca":"PL"}', output: JSON.stringify(output) };
  const answer = { type: 'message', id: 'msg_warsaw', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'Warsaw is the capital.', annotations: [] }] };
  const receipts = { [marker.id]: 'signed-fixture' };
  const requests = [];
  const gateway = createGateway(root, () => ({ 'X-OpenAI-Key': 'fixture' }), async (_url, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length > 1) return response(responses, model);
    const activity = { callId: 'call_poland', name: 'mcp_lookup', input: { cca: 'PL' } };
    const envelope = { id: 'resp_warsaw', model, created_at: 1, usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } };
    return sse([
      { type: 'streaik.hosted_tool_activity', activity }, { type: 'streaik.hosted_tool_activity', activity: { ...activity, output } },
      { type: 'response.created', response: envelope },
      { type: 'response.output_item.done', output_index: 0, item: marker },
      { type: 'response.completed', response: { ...envelope, status: 'completed', output: [marker, answer],
        metadata: { streaik_mcp_history: receipts } } },
    ]);
  });
  const transport = gateway.chatTransport(responses);
  const stream = await transport.sendMessages({ chatId: 'poland', messages: [messages[0]], body, trigger: 'submit-message' });
  const saved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1)));
  const [card, ...duplicates] = saved.parts.filter(part => part.type === 'dynamic-tool');
  assert.deepEqual(duplicates, []);
  assert.deepEqual(card.output, output);
  assert.equal(card.providerExecuted, true);
  assert.equal(card.approval, undefined);
  assert.deepEqual(saved.metadata.responsesMcp.receipts, receipts);
  await send(transport, model, { messages: [messages[0], saved, messages[2]], body });
  assert.deepEqual(requests[1].input.slice(1, 3), [marker, answer]);
  assert.deepEqual(requests[1].streaik_mcp_history, receipts);
  assert.equal(requests[1].store, false);
});

test('Anthropic-backed Responses puts saved hosted rounds before the answer after a browser tool continuation', async () => {
  const model = 'anthropic/claude-haiku-5-5';
  const tool = { name: 'get_location', inputSchema: { type: 'object', properties: {} } };
  const hostedMcp = [{ type: 'mcp', server_label: 'countries', server_url: 'https://countries.example.test/mcp', require_approval: 'never' }];
  const options = { tools: [{ type: 'code_execution_20250825', name: 'code_execution' }], thinking: { type: 'adaptive' } };
  const body = { model, tools: [tool], hostedMcp, providerMetadata: { anthropic: { max_tokens: 300, ...options } } };
  const output = { content: [], structuredContent: { borders: ['BEL', 'DEU'] } };
  const marker = { type: 'mcp_call', id: 'mcp_streaik_borders', name: 'lookup', server_label: 'countries', status: 'completed',
    arguments: '{"cca":"NL"}', output: JSON.stringify(output) };
  const answer = { type: 'message', id: 'msg_countries', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'Belgium and Germany.', annotations: [] }] };
  const receipts = { [marker.id]: 'fixture-history' };
  const previous = { id: 'a1', role: 'assistant', parts: [{ type: 'step-start' },
    { type: 'dynamic-tool', toolName: tool.name, toolCallId: 'toolu_location', state: 'output-available', input: {}, output: 'NL' }] };
  const posted = [];
  const gateway = createGateway(root, () => ({ 'X-Anthropic-Key': 'fixture' }), async (_url, init) => {
    posted.push(JSON.parse(init.body));
    if (posted.length > 1) return response(responses, model);
    const activity = { callId: marker.id, name: 'lookup', input: { cca: 'NL' } };
    const envelope = { id: 'resp_countries', model, created_at: 1, usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } };
    return sse([
      { type: 'streaik.hosted_tool_activity', activity }, { type: 'streaik.hosted_tool_activity', activity: { ...activity, output } },
      { type: 'response.created', response: envelope },
      { type: 'response.output_item.added', output_index: 0, item: marker },
      { type: 'response.output_item.done', output_index: 0, item: marker },
      { type: 'response.output_item.added', output_index: 1, item: { ...answer, content: [] } },
      { type: 'response.output_text.delta', output_index: 1, content_index: 0, item_id: answer.id, delta: answer.content[0].text },
      { type: 'response.output_item.done', output_index: 1, item: answer },
      { type: 'response.completed', response: { ...envelope, status: 'completed', output: [marker, answer], metadata: { streaik_mcp_history: receipts } } },
    ]);
  });
  const transport = gateway.chatTransport(responses);
  const stream = await transport.sendMessages({ chatId: 'countries', messages: [messages[0], previous], body, trigger: 'submit-message' });
  const saved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream, message: previous, terminateOnError: true }))).at(-1)));
  assert.deepEqual(saved.metadata.responsesMcp.receipts, receipts);
  assert.equal(saved.metadata.responsesMcp.positions[marker.id], 1);
  assert.deepEqual(saved.parts.filter(part => part.type === 'dynamic-tool' && part.toolName === 'lookup').map(part => part.toolCallId),
    [`streaik-hosted:${marker.id}`]);
  const replay = await send(transport, model, { messages: [messages[0], saved, messages[2]], body });
  assert.ok(posted[1], JSON.stringify(replay));
  const next = posted[1];
  assert.equal(next.max_output_tokens, 300);
  assert.deepEqual(next.anthropic, options);
  assert.deepEqual(next.streaik_mcp_history, receipts);
  const location = next.input.findIndex(item => item.type === 'function_call_output' && item.call_id === 'toolu_location');
  assert.ok(location > 0);
  assert.deepEqual(next.input[location + 1], marker);
  assert.equal(next.input[location + 2].content, answer.content[0].text);
  assert.equal(next.input[location + 3].role, 'user');
  assert.doesNotMatch(JSON.stringify(next.input), /streaik-responses-mcp:|streaik-hosted:/);
});

test('Native Messages keeps portable text when opening saved API Chat hosted history', async () => {
  const model = 'anthropic/claude-haiku-5-5';
  const saved = { id: 'api-assistant', role: 'assistant', metadata: { model }, parts: [
    { type: 'step-start' },
    { type: 'reasoning', text: '', providerMetadata: { anthropic: { nativeBlock: { type: 'thinking', thinking: '', signature: 'bound-to-hosted-prefix' } } } },
    { type: 'text', text: 'Belgium and Germany.' },
    { type: 'reasoning', text: '', providerMetadata: { anthropic: { nativeMessagesStep: {
      model, id: 'msg_countries', stopReason: 'end_turn', hostedProof: 'fixture', hosted: { prefix: [], results: [] },
      content: [{ type: 'text', text: 'Belgium and Germany.' }],
    } } } },
  ] };
  const posted = [];
  const gateway = createGateway(root, () => ({ 'X-Anthropic-Key': 'fixture' }), async (_url, init) => {
    posted.push(JSON.parse(init.body));
    return response(messagesApi, model);
  });
  await send(gateway.chatTransport(messagesApi), model, { messages: [messages[0], saved, messages[2]] });
  assert.equal(posted.length, 1);
  const answer = posted[0].messages.find(message => message.role === 'assistant');
  assert.deepEqual(answer.content, [{ type: 'text', text: 'Belgium and Germany.' }]);
});

for (const endpoint of gatewayChatEndpoints) test(`Gateway sends named hosted skills on ${endpoint} and scopes the skill key`, async () => {
  const api = endpoint === '/api/chat';
  const model = endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-4.1-mini';
  const modelProvider = model.split('/')[0];
  const skillProvider = modelProvider === 'openai' ? 'anthropic' : 'openai';
  const hostedSkills = [{ type: 'skill_reference', skill_id: `${skillProvider}/skill_test` },
    { type: 'inline', name: 'meeting-notes', description: 'Help with meetings.', source: { type: 'base64', media_type: 'application/zip', data: 'AQ==' } }];
  const tools = [{ name: 'lookup', inputSchema: { type: 'object', properties: {} } }];
  const authRequests = [];
  const observed = [];
  const gateway = createGateway(root, auth => {
    authRequests.push(auth);
    return auth.kind === 'skill' ? { authorization: 'must-not-override', [`x-${skillProvider}-key`]: 'scoped-skill-key', 'x-unrelated-key': 'no' }
      : { authorization: 'Bearer model-key' };
  }, async (url, init) => {
    assert.equal(url, new URL(endpoint.slice(1), root).href);
    const body = JSON.parse(init.body);
    observed.push({ body, headers: new Headers(init.headers) });
    return api ? sse([{ type: 'start' }, { type: 'finish', finishReason: 'stop' }, '[DONE]']) : response(endpoint, body.model);
  });
  const chunks = await send(gateway.chatTransport(endpoint), model, { body: { model, tools, hostedSkills, toolChoice: 'none' } });
  assert.equal(observed.length, 1);
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'error'), []);
  const [{ body, headers }] = observed;
  assert.equal(body.hostedSkills, undefined);
  assert.equal(body.tools[0].name ?? body.tools[0].function.name, 'lookup');
  assert.deepEqual(body.tools[1], api ? { name: 'skills', inputSchema: { type: 'object', skills: { skills: hostedSkills } } }
    : endpoint === messagesApi ? { name: 'skills', input_schema: { type: 'object', skills: { skills: hostedSkills } } }
    : endpoint === responses ? { type: 'skills', name: 'skills', skills: hostedSkills }
    : { type: 'function', function: { name: 'skills', parameters: { type: 'object', skills: { skills: hostedSkills } } } });
  assert.deepEqual(api ? body.toolChoice : body.tool_choice, endpoint === messagesApi ? { type: 'none' } : 'none');
  assert.equal(headers.get('authorization'), 'Bearer model-key');
  assert.equal(headers.get(`x-${skillProvider}-key`), 'scoped-skill-key');
  assert.equal(headers.has('x-unrelated-key'), false);
  assert.deepEqual(authRequests, [{ kind: 'chat', provider: modelProvider }, { kind: 'skill', provider: skillProvider }]);
});

for (const endpoint of ['/v1/messages', '/v1/chat/completions']) test(`Gateway serializes hosted MCP and search with no client functions on ${endpoint}`, async () => {
  const messagesRoute = endpoint === messagesApi;
  const model = messagesRoute ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-4.1-mini';
  const modelProvider = model.split('/')[0];
  const options = { server_label: 'Inventory', server_url: 'https://inventory.example.test/mcp', headers: { authorization: 'Bearer mcp-fixture' }, require_approval: 'never' };
  const search = { model: 'google/test' };
  const authRequests = [];
  const observed = [];
  const gateway = createGateway(root, auth => {
    authRequests.push(auth);
    return auth.kind === 'decision' ? { 'x-google-key': 'search-key' } : { authorization: 'Bearer model-key' };
  }, async (url, init) => {
    const body = JSON.parse(init.body);
    observed.push({ url, body, headers: new Headers(init.headers) });
    return response(endpoint, body.model);
  });
  const chunks = await send(gateway.chatTransport(endpoint), model, { body: { model, toolChoice: 'required', hostedMcp: [
    { type: 'mcp', ...options }, { type: 'tool_search', ...search }, { type: 'resource_search' },
  ] } });
  assert.equal(observed.length, 1);
  const [{ url, body, headers }] = observed;
  assert.equal(url, new URL(endpoint.slice(1), root).href);
  const wrap = (name, value) => messagesRoute ? { name, input_schema: { type: 'object', [name]: value } }
    : { type: 'function', function: { name, parameters: { type: 'object', [name]: value } } };
  assert.deepEqual(body.tools, [wrap('mcp', options), wrap('tool_search', search), wrap('resource_search', {})]);
  assert.deepEqual(body.tool_choice, messagesRoute ? { type: 'any' } : 'required');
  assert.equal(headers.get('authorization'), 'Bearer model-key');
  assert.equal(headers.get('x-google-key'), 'search-key');
  assert.doesNotMatch(JSON.stringify(body.messages), /mcp-fixture|search-key/);
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'error'), []);
  assert.deepEqual(authRequests, [{ kind: 'chat', provider: modelProvider }, { kind: 'decision', provider: 'google' }]);
});

for (const endpoint of nativeChatEndpoints) test(`Direct never serializes hosted skills on ${endpoint}`, async () => {
  const model = endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-4.1-mini';
  const hostedSkills = [{ type: 'skill_reference', skill_id: 'anthropic/skill_private' }];
  const observed = [];
  const direct = createDirectChat(providers, id => keys[id], async (_url, init) => {
    const body = JSON.parse(init.body);
    observed.push(body);
    return response(endpoint, body.model);
  });
  const chunks = await send(direct.chatTransport(endpoint), model, { body: { model, hostedSkills } });
  assert.equal(observed.length, 1);
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'error'), []);
  assert.doesNotMatch(JSON.stringify(observed[0]), /skill_private|hostedSkills/);
});

test('Local Tool search is opt-in, stays eager, and searches the current catalog', async () => {
  const route = { mode: 'gateway', endpoint: '/api/chat' };
  const empty = activeChatTools(route, [], true, []);
  assert.deepEqual(empty, []);
  const local = activeChatTools(route, ['local-tool-search', 'local-conversations'], true, []);
  const plugin = local.find(tool => tool.definition.name === 'client_tool_search');
  assert.ok(plugin);
  const definitions = chatRequestTools(configureChatTools(local, { client_tool_search: { defer_loading: true, allowed_callers: ['programmatic'] },
    local_conversations_list_all: { defer_loading: true } }, true));
  const search = definitions.find(tool => tool.name === 'client_tool_search');
  assert.equal(search.defer_loading, undefined);
  assert.equal(search.namespace, undefined);
  assert.equal(search.allowed_callers, undefined);
  const result = await runLocalTool(plugin, { goal: 'conversation summaries' }, { catalog: [], history: [],
    searchTools: goal => searchLocalToolCatalog(undefined, goal, definitions, true, new AbortController().signal) });
  assert.deepEqual(result.structuredContent.selectedTools.map(tool => tool.name), ['local_conversations_list_all']);
});

for (const direct of [false, true]) {
  test(`${direct ? 'Direct' : 'Gateway'} Anthropic Messages sends explicit version, tokens and opaque native settings`, async () => {
    const model = 'anthropic/claude-sonnet-4-6';
    const request = chatProviderRequest(undefined, model);
    assert.deepEqual(request, { headers: { 'anthropic-version': '2026-10-21' }, providerMetadata: { anthropic: { max_tokens: 128000 } } });
    const nativeTool = { type: 'web_fetch_20260318', name: 'web_fetch', response_inclusion: 'excluded', future_tool_setting: null };
    const future = { flags: [null, false, 0], shape: {} };
    const thinking = { type: 'adaptive', display: 'titles' };
    const savedBeta = 'custom-beta,mcp-client-2025-11-20,mcp-client-2026-09-15';
    const agent = withAgentProviderOptions({ id: model }, { 'anthropic-version': '2023-06-01',
      'anthropic-beta': savedBeta, max_tokens: 512, tools: [nativeTool], budget: future, thinking });
    const beta = 'custom-beta,mcp-client-2026-11-21,thinking-display-titles-2026-12-01';
    assert.deepEqual(agent.providerHeaders, { 'anthropic-version': '2023-06-01', 'anthropic-beta': savedBeta });
    assert.deepEqual(agent.providerMetadata, { max_tokens: 512, tools: [nativeTool], budget: future, thinking });
    const edited = agentProviderRequest(agent);
    const requests = [];
    const fetcher = async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push({ body, version: init.headers.get('anthropic-version'), beta: init.headers.get('anthropic-beta') });
      return response(messagesApi, body.model);
    };
    const client = direct ? createDirectChat(providers, id => keys[id], fetcher) : createGateway(root, () => ({}), fetcher);
    for (const settings of [request, edited]) {
      const chunks = await send(client.chatTransport(messagesApi), model, { headers: settings.headers,
        body: { model, providerMetadata: settings.providerMetadata } });
      assert.deepEqual(chunks.filter(chunk => chunk.type === 'error'), []);
    }
    assert.equal(requests[0].version, '2026-10-21');
    assert.equal(requests[0].body.max_tokens, 128000);
    assert.equal(requests[1].version, '2023-06-01');
    assert.equal(requests[1].beta, beta);
    assert.deepEqual(requests[1].body.thinking, thinking);
    assert.equal(requests[1].body.max_tokens, 512);
    assert.deepEqual(requests[1].body.tools, [nativeTool]);
    assert.deepEqual(requests[1].body.budget, future);
    assert.equal(requests[1].body.providerMetadata, undefined);
  });

  test(`${direct ? 'Direct' : 'Gateway'} Anthropic Messages replays Local Tool search as native references`, async () => {
    const model = 'anthropic/claude-sonnet-4-6';
    const inputSchema = { type: 'object', properties: {} };
    const tools = [{ name: 'client_tool_search', inputSchema }, { name: 'lookup', inputSchema, defer_loading: true }, { name: 'eager', inputSchema }];
    const tool = { type: 'dynamic-tool', toolName: 'client_tool_search', toolCallId: 'toolu_search', input: { goal: 'inventory' }, state: 'output-available',
      output: { content: [], structuredContent: { selectedTools: [{ name: 'lookup' }, { name: 'lookup' }, { name: 'unknown' }, { name: 'eager' }] } } };
    let sent;
    const fetcher = async (_url, init) => {
      sent = { body: JSON.parse(init.body), beta: init.headers.get('anthropic-beta') };
      return response(messagesApi, sent.body.model);
    };
    const client = direct ? createDirectChat(providers, id => keys[id], fetcher) : createGateway(root, () => ({}), fetcher);
    const replay = [messages[0], { id: 'search', role: 'assistant', parts: [tool] }, messages[2]];
    const chunks = await send(client.chatTransport(messagesApi), model, { body: { model, tools }, messages: replay });
    assert.deepEqual(chunks.filter(chunk => chunk.type === 'error'), []);
    assert.equal(sent.beta, 'advanced-tool-use-2025-11-20');
    assert.equal(sent.body.tools.find(tool => tool.name === 'client_tool_search').defer_loading, undefined);
    assert.equal(sent.body.tools.find(tool => tool.name === 'lookup').defer_loading, true);
    const blocks = sent.body.messages.flatMap(message => message.content);
    assert.equal(blocks.find(block => block.type === 'tool_use').name, 'client_tool_search');
    assert.deepEqual(blocks.find(block => block.type === 'tool_result').content, [{ type: 'tool_reference', tool_name: 'lookup' }]);
  });
}

test('OpenRouter Responses keeps native settings and appends hosted tools to client functions', async () => {
  const model = 'openrouter/vendor/model';
  const openrouter = { provider: { sort: 'exacto', allow_fallbacks: false, data_collection: 'deny', zdr: true }, service_tier: 'fast',
    tools: [{ type: 'openrouter:web_search', parameters: { max_results: 5 } }, { type: 'openrouter:datetime' }] };
  const requests = [];
  const client = createGateway(root, () => ({}), async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return response(responses, model);
  });
  await send(client.chatTransport(responses), model, { messages: [messages[0]], body: { model, providerMetadata: { openrouter },
    tools: [{ name: 'lookup', inputSchema: { type: 'object', properties: {} } }] } });
  const [request] = requests;
  assert.deepEqual(request.provider, openrouter.provider);
  assert.equal(request.service_tier, openrouter.service_tier);
  assert.equal(request.tools[0].name, 'lookup');
  assert.deepEqual(request.tools.slice(1), openrouter.tools);
  assert.equal(request.openrouter, undefined);
  assert.equal(request.providerMetadata, undefined);
});

for (const direct of [false, true]) {
  test(`${direct ? 'Direct' : 'Gateway'} Responses merges hosted search and replays both native items`, async () => {
    const requests = [];
    const model = 'openai/gpt-6-luna';
    const history = [messages[0]];
    const namespace = { id: 'inventory', name: 'inventory' };
    const inputSchema = { type: 'object', properties: {} };
    const lookup = { type: 'function', name: 'lookup', parameters: inputSchema, defer_loading: true };
    const search = { type: 'tool_search', execution: 'server' };
    const loaded = { type: 'namespace', name: 'inventory', description: 'Inventory tools', tools: [lookup] };
    const call = { type: 'tool_search_call', id: 'tsc_1', status: 'completed', call_id: null, execution: 'server', arguments: { paths: ['inventory'] } };
    const output = { type: 'tool_search_output', id: 'tso_1', status: 'completed', call_id: null, execution: 'server', tools: [loaded] };
    const fetcher = async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      if (requests.length !== 1) return response(responses, body.model);
      const envelope = { id: 'r1', created_at: 1, model: body.model, usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } };
      return sse([{ type: 'response.created', response: envelope }, ...[call, output].flatMap((item, output_index) => [
        { type: 'response.output_item.added', output_index, item: { ...item, status: 'in_progress' } },
        { type: 'response.output_item.done', output_index, item },
      ]), { type: 'response.completed', response: { ...envelope, output: [call, output] } }]);
    };
    const client = direct ? createDirectChat(providers, id => keys[id], fetcher) : createGateway(root, () => ({}), fetcher);
    const body = { model, tools: [{ name: 'lookup', inputSchema, namespace, defer_loading: true }, { name: 'eager', inputSchema }],
      providerMetadata: { openai: { tools: [search], reasoning: { effort: 'medium', summary: 'auto' }, include: ['reasoning.encrypted_content'],
        store: true, previous_response_id: 'never', model: 'never' } } };
    const stream = await client.chatTransport(responses).sendMessages({ chatId: 'conversation', messages: history, body, trigger: 'submit-message' });
    const reply = (await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1);
    const part = reply.parts.find(part => part.toolName === 'tool_search' || part.type === 'tool-tool_search');
    assert.equal(part?.state, 'output-available');
    assert.equal(part.providerExecuted, true);
    assert.deepEqual(part.output, { tools: [loaded] });
    assert.equal(requests[0].model, direct ? 'gpt-6-luna' : model);
    assert.deepEqual(requests[0].reasoning, { effort: 'medium', summary: 'auto' });
    assert.deepEqual(requests[0].tools.filter(tool => tool.type === 'tool_search'), [search]);
    assert.equal(requests[0].tools.find(tool => tool.type === 'namespace').tools[0].defer_loading, true);
    assert.equal(requests[0].tools.find(tool => tool.name === 'eager').defer_loading, undefined);
    const chunks = await send(client.chatTransport(responses), model, { body, messages: [...history, JSON.parse(JSON.stringify(reply)), messages[2]] });
    assert.deepEqual(chunks.filter(chunk => chunk.type === 'error'), []);
    for (const request of requests) {
      assert.equal(request.store, false);
      assert.equal(request.previous_response_id, undefined);
      assert.ok(request.input.every(item => item.type !== 'item_reference'));
    }
    assert.deepEqual(requests[1].input.filter(item => item.type?.startsWith('tool_search')), [call, output]);
  });

  test(`${direct ? 'Direct' : 'Gateway'} Responses continues client search with only the selected deferred tools`, async () => {
    const requests = [];
    const model = 'openai/gpt-6-luna';
    const route = { mode: direct ? 'direct' : 'gateway', endpoint: responses };
    const scope = { id: 'inventory', name: 'inventory' };
    const outputSchema = { type: 'object', properties: { inStock: { type: 'boolean' } } };
    const tools = [{ name: 'lookup', defer_loading: true, namespace: scope, inputSchema: { type: 'object' },
      outputSchema, allowed_callers: ['direct', 'programmatic'] },
      { name: 'eager', inputSchema: { type: 'object' } }];
    const body = { model, tools, providerMetadata: { openai: { tools: [{ type: 'tool_search', execution: 'client',
      description: 'Search the catalog', parameters: { type: 'object', properties: { goal: { type: 'string' } } } }, { type: 'programmatic_tool_calling' }] } } };
    const call = { type: 'tool_search_call', id: 'tsc_client', call_id: 'call_search', execution: 'client', status: 'completed', arguments: { goal: 'stock levels' } };
    const fetcher = async (_url, init) => {
      const request = JSON.parse(init.body);
      requests.push(request);
      if (requests.length !== 1) return response(responses, request.model);
      const envelope = { id: 'r1', created_at: 1, model: request.model, usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } };
      return sse([{ type: 'response.created', response: envelope },
        { type: 'response.output_item.added', output_index: 0, item: { ...call, status: 'in_progress' } },
        { type: 'response.output_item.done', output_index: 0, item: call },
        { type: 'response.completed', response: { ...envelope, output: [call] } }]);
    };
    const client = direct ? createDirectChat(providers, id => keys[id], fetcher) : createGateway(root, () => ({}), fetcher);
    const stream = await client.chatTransport(responses).sendMessages({ chatId: 'conversation', messages: [messages[0]], body, trigger: 'submit-message' });
    const reply = (await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1);
    const part = reply.parts.find(part => part.toolName === 'tool_search' || part.type === 'tool-tool_search');
    assert.equal(part?.state, 'input-available');
    assert.ok(!part.providerExecuted);
    assert.ok(isClientToolSearch(part.input, part.toolCallId, part.callProviderMetadata));
    assert.deepEqual(requests[0].tools.map(tool => tool.type === 'function' ? tool.name : tool.type), ['eager', 'tool_search', 'programmatic_tool_calling']);
    assert.equal(requests[0].tools[0].allowed_callers, undefined);
    const transport = { async sendMessages({ messages, body }) {
      assert.equal(body.tools, undefined);
      const input = JSON.parse(messages.at(-1).parts[0].text);
      assert.equal(input.goal, 'stock levels');
      assert.deepEqual(input.catalog.map(tool => tool.name), ['lookup']);
      return new ReadableStream({ start(controller) {
        controller.enqueue({ type: 'text-delta', delta: '{"selectedToolNames":["not_in_catalog","lookup","lookup","eager"]}' });
        controller.enqueue({ type: 'finish', finishReason: 'stop' });
        controller.close();
      } });
    } };
    const output = await searchClientTools({ model, instructions: 'Select tools', context: {}, transport }, part.input, tools, route, model, new AbortController().signal);
    assert.deepEqual(output.tools[0].tools.map(tool => tool.name), ['lookup']);
    assert.deepEqual(output.tools[0].tools[0].allowed_callers, ['direct', 'programmatic']);
    assert.deepEqual(output.tools[0].tools[0].output_schema, outputSchema);
    Object.assign(part, { state: 'output-available', output });
    const chunks = await send(client.chatTransport(responses), model, { body, messages: [messages[0], JSON.parse(JSON.stringify(reply))] });
    assert.deepEqual(chunks.filter(chunk => chunk.type === 'error'), []);
    assert.deepEqual(requests[1].input.filter(item => item.type?.startsWith('tool_search')), [call,
      { type: 'tool_search_output', execution: 'client', call_id: 'call_search', status: 'completed', tools: JSON.parse(JSON.stringify(output.tools)) }]);
  });
}

test('Gateway Responses renders and replays completed client search without handing it to the browser', async () => {
  const model = 'openai/gpt-6-luna';
  const search = { type: 'tool_search', execution: 'client', description: 'Find tools',
    parameters: { type: 'object', properties: { goal: { type: 'string' } } } };
  const body = { model, providerMetadata: { openai: { tools: [search] } }, hostedMcp: [{ type: 'tool_search', model },
    { type: 'mcp', server_label: 'countries', server_url: 'https://countries.example.test/mcp', defer_loading: true }] };
  const call = { type: 'tool_search_call', id: 'tsc_gateway', call_id: 'call_search', execution: 'client', status: 'completed', arguments: { goal: 'countries' } };
  const output = { type: 'tool_search_output', call_id: call.call_id, execution: 'client', status: 'completed',
    tools: [{ type: 'function', name: 'lookup', defer_loading: true, parameters: { type: 'object' } }] };
  const requests = [];
  const client = createGateway(root, () => ({}), async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    if (requests.length > 1) return response(responses, request.model);
    const envelope = { id: 'r1', created_at: 1, model: request.model, usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } };
    return sse([{ type: 'response.created', response: envelope }, ...[call, output].flatMap((item, output_index) => [
      { type: 'response.output_item.added', output_index, item }, { type: 'response.output_item.done', output_index, item },
    ]), { type: 'response.completed', response: { ...envelope, output: [call, output] } }]);
  });
  const stream = await client.chatTransport(responses).sendMessages({ chatId: 'conversation', messages: [messages[0]], body, trigger: 'submit-message' });
  const reply = (await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1);
  const parts = reply.parts.filter(part => part.toolName === 'tool_search' || part.type === 'tool-tool_search');
  assert.equal(parts.length, 1);
  assert.equal(parts[0].state, 'output-available');
  assert.equal(parts[0].providerExecuted, true);
  assert.deepEqual(parts[0].output, { tools: output.tools });
  assert.deepEqual(requests[0].tools.filter(tool => tool.type === 'tool_search'), [search, { type: 'tool_search', name: 'tool_search', model }]);
  const chunks = await send(client.chatTransport(responses), model, { body, messages: [messages[0], JSON.parse(JSON.stringify(reply)), messages[2]] });
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'error'), []);
  assert.deepEqual(requests[1].input.filter(item => item.type?.startsWith('tool_search_')), [call, output]);
});

for (const endpoint of nativeChatEndpoints) {
  const provider = endpoint === messagesApi ? 'anthropic' : 'openai';
  const native = provider === 'anthropic' ? 'claude-sonnet-4-6' : 'gpt-5.4-mini';
  const qualified = `${provider}/${native}`;
  for (const direct of [false, true]) {
    test(`${direct ? 'Direct' : 'Gateway'} ${endpoint} sends native wire format and yields canonical UI chunks`, async () => {
      let request;
      const fetcher = async (url, init) => {
        request = { url, ...init, body: JSON.parse(init.body) };
        return response(endpoint, request.body.model);
      };
      const client = direct ? createDirectChat(providers, id => keys[id], fetcher)
        : createGateway(root, ({ provider: id }) => ({ Authorization: 'Bearer entra-token', [`x-selected-${id}`]: 'gateway-only' }), fetcher);
      const parts = await send(client.chatTransport(endpoint), qualified, direct
        ? { body: { model: qualified, instructions: ['Gateway-only context'] } } : {});
      assert.equal(request.url, direct ? `https://api.${provider}.com${endpoint}` : `${root.href}${endpoint.slice(1)}`);
      assert.equal(request.headers.get('authorization'), direct ? provider === 'openai' ? 'Bearer openai-key' : null : 'Bearer entra-token');
      assert.equal(request.headers.get('x-api-key'), direct && provider === 'anthropic' ? keys.anthropic : null);
      assert.equal(request.headers.get('anthropic-dangerous-direct-browser-access'), direct && provider === 'anthropic' ? 'true' : null);
      assert.equal(request.headers.get(`x-selected-${provider}`), direct ? null : 'gateway-only');
      assert.equal(request.redirect, 'error');
      assert.equal(request.credentials, 'omit');
      assert.equal(request.body.model, direct ? native : qualified);
      assert.equal(request.body.stream, true);
      const history = request.body.input ?? request.body.messages;
      assert.deepEqual(history.map(msg => msg.role), ['user', 'assistant', 'user']);
      assert.equal(request.body.system, undefined);
      assert.match(JSON.stringify(history), /Earlier reply/);
      if (endpoint === responses) {
        assert.equal(request.body.store, false);
        assert.equal(request.body.previous_response_id, undefined);
        assert.ok(history.every(msg => msg.type !== 'item_reference'));
      }
      if (endpoint === chat) assert.equal(request.body.stream_options.include_usage, true);
      assert.deepEqual(parts.filter(part => part.type === 'error'), []);
      assert.equal(parts.find(part => part.type === 'text-delta')?.delta, 'native reply');
      if (endpoint === messagesApi) assert.equal(parts.find(part => part.type === 'reasoning-delta')?.delta, 'native reasoning');
      const finish = parts.find(part => part.type === 'finish');
      assert.deepEqual(finish.messageMetadata.usage, { promptTokens: 5, completionTokens: 2, totalTokens: 7 });
      assert.equal(finish.messageMetadata.model, qualified);
      const saved = finish.messageMetadata.providerMetadata?.gateway;
      if (direct) {
        assert.equal(saved.source, 'direct');
        assert.ok(!('currency' in saved) && !('estimated' in saved));
        assert.ok(saved.ttft >= 0);
        assert.ok(Math.abs(saved.cost - (provider === 'anthropic' ? 0.000045 : 0.00001275)) < 1e-14);
        if (endpoint !== messagesApi) assert.equal(saved.tps, undefined, 'a single output chunk has no throughput interval');
      } else assert.deepEqual(saved, metrics.gateway);
    });
  }

  test(`Gateway ${endpoint} sends separate system instruction entries and accepts a legacy string`, async () => {
    const requests = [];
    const model = endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-4.1-mini';
    const gateway = createGateway(root, () => ({}), async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return response(endpoint, model);
    });
    const instructions = [JSON.stringify({ skills: [{ name: 'notes', skill_id: 'openai/notes', description: 'Summarize notes.' }] }),
      JSON.stringify({ systemInformation: { appName: 'Streaik' } }), JSON.stringify({ preferredLanguage: 'en' })];
    const transport = gateway.chatTransport(endpoint);
    const contextFrom = body => endpoint === messagesApi ? body.system.map(block => block.text)
      : (body.input ?? body.messages).filter(message => message.role === 'system').map(message => message.content);
    const parts = await send(transport, model, { body: { model, instructions } });
    assert.deepEqual(parts.filter(part => part.type === 'error'), []);
    assert.deepEqual(contextFrom(requests[0]), instructions);

    const legacy = 'Legacy instructions';
    await send(transport, model, { body: { model, instructions: legacy } });
    assert.deepEqual(contextFrom(requests[1]), [legacy]);

    const direct = createDirectChat(providers, provider => keys[provider], async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      return response(endpoint, body.model);
    });
    const mcpInstructions = [JSON.stringify({ mcpResourceCatalog: { readTool: 'read_resource' } })];
    await send(direct.chatTransport(endpoint), model, { body: { model, instructions, mcpInstructions } });
    assert.deepEqual(contextFrom(requests[2]), mcpInstructions);
  });
}

for (const endpoint of nativeChatEndpoints) {
  test(`${endpoint} sends native image, document and text parts without downloading links`, async () => {
    const requests = [];
    const model = endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-4.1-mini';
    const gateway = createGateway(root, () => ({}), async (url, init) => {
      assert.equal(url, `${root.href}${endpoint.slice(1)}`);
      const body = JSON.parse(init.body);
      requests.push(body);
      return response(endpoint, body.model);
    });
    const image = 'https://files.example.test/image.png';
    const pdf = 'data:application/pdf;base64,JVBERg==';
    const page = 'https://files.example.test/wiki';
    const pdfLink = 'https://files.example.test/file.pdf';
    const docx = 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,UEs=';
    const attachments = [{ type: 'file', mediaType: 'image/png', url: image },
      { type: 'file', mediaType: 'application/pdf', filename: 'file.pdf', url: pdf },
      { type: 'file', mediaType: 'application/pdf', filename: 'remote.pdf', url: pdfLink },
      { type: 'file', mediaType: 'text/html', url: page }, { type: 'text', text: 'Converted file text' }];
    if (endpoint === responses) attachments.push({ type: 'file', mediaType: docx.split(':')[1].split(';')[0], filename: 'notes.docx', url: docx });
    const chunks = await send(gateway.chatTransport(endpoint), model, { messages: [{ id: 'attachments', role: 'user', parts: attachments }] });
    assert.deepEqual(chunks.filter(part => part.type === 'error'), []);
    assert.equal(requests.length, 1);
    const parts = (requests[0].input ?? requests[0].messages)[0].content;
    if (endpoint === responses) {
      assert.deepEqual(parts.map(part => part.type), ['input_image', 'input_file', 'input_file', 'input_text', 'input_text', 'input_file']);
      assert.equal(parts[0].image_url, image);
      assert.equal(parts[1].file_data, pdf);
      assert.equal(parts[1].filename, 'file.pdf');
      assert.equal(parts[2].file_url, pdfLink);
      assert.equal(parts[5].file_data, docx);
    } else if (endpoint === messagesApi) {
      assert.deepEqual(parts.map(part => part.type), ['image', 'document', 'document', 'text', 'text']);
      assert.deepEqual(parts[0].source, { type: 'url', url: image });
      assert.deepEqual(parts[1].source, { type: 'base64', media_type: 'application/pdf', data: 'JVBERg==' });
      assert.deepEqual(parts[2].source, { type: 'url', url: pdfLink });
    } else {
      assert.deepEqual(parts.map(part => part.type), ['image_url', 'file', 'text', 'text', 'text']);
      assert.equal(parts[0].image_url.url, image);
      assert.deepEqual(parts[1].file, { filename: 'file.pdf', file_data: pdf });
      assert.equal(parts[2].text.trim(), `Link: ${pdfLink}`);
    }
    assert.equal(parts[3].text.trim(), `Link: ${page}`);
    assert.equal(parts[4].text, 'Converted file text');
  });
}

test('Direct discovers models only from keyed catalog providers, with native pagination and path prefixes', async () => {
  const seen = [];
  const direct = createDirectChat(providers, id => ({ ...keys, deepgram: 'never-sent' })[id], async (url, init) => {
    seen.push(url);
    if (url === 'https://api.openai.com/v1/models') {
      assert.equal(init.headers.get('authorization'), 'Bearer openai-key');
      return Response.json({ data: [{ id: 'gpt-4.1-mini', created: 1700000000 }, { id: 'gpt-image-1' }] });
    }
    if (url === 'https://openrouter.ai/api/v1/models') {
      assert.equal(init.headers.get('authorization'), 'Bearer openrouter-key');
      return Response.json({ data: [{ id: 'vendor/model', architecture: { output_modalities: ['text'] } }, { id: 'vendor/image' }] });
    }
    assert.equal(init.headers.get('x-api-key'), 'anthropic-key');
    assert.equal(init.headers.get('authorization'), null);
    if (url === 'https://api.anthropic.com/v1/models') return Response.json({ data: [{ id: 'claude-one', type: 'model' }], has_more: true, last_id: 'id & suffix' });
    assert.equal(url, 'https://api.anthropic.com/v1/models?after_id=id%20%26%20suffix');
    return Response.json({ data: [{ id: 'claude-two', type: 'model', created_at: '2025-01-01T00:00:00Z' }], has_more: false });
  });
  assert.deepEqual(direct.endpoints(), [...nativeChatEndpoints]);
  const catalog = await direct.listModelCatalog();
  const { modelCatalogRows } = await import('../packages/gateway/src/index.ts');
  const rows = modelCatalogRows(catalog);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.find(row => row.id === 'claude-two'), { id: 'claude-two', type: 'model', created_at: '2025-01-01T00:00:00Z' });
  assert.deepEqual(catalog.map(({ id, created }) => [id, created]),
    [['anthropic/claude-one', undefined], ['anthropic/claude-two', 1735689600], ['openai/gpt-4.1-mini', 1700000000], ['openrouter/vendor/model', undefined]]);
  assert.equal(seen.length, 4);
  await assert.rejects(send(direct.chatTransport(responses), 'openrouter/vendor/model'), /does not support/);
  assert.equal(seen.length, 4);
});

test('Cerebras Direct discovers generic model records but excludes explicit non-language models', async () => {
  const direct = createDirectChat(providers, id => id === 'cerebras' ? 'cerebras-key' : undefined, async (url, init) => {
    assert.equal(url, 'https://api.cerebras.ai/v1/models');
    assert.equal(init.headers.get('authorization'), 'Bearer cerebras-key');
    return Response.json({ object: 'list', data: [
      { id: 'gpt-oss-120b', object: 'model', created: 0, owned_by: 'Cerebras' },
      { id: 'qwen-3.8-27b', object: 'model', created: 0, owned_by: 'Cerebras' },
      { id: 'test-chat', type: 'model', created: 0 },
      { id: 'test-embedding', object: 'model', type: 'embedding' },
    ] });
  });
  const catalog = await direct.listModelCatalog();
  assert.deepEqual(catalog.map(({ id, provider, name, type, created }) => [id, provider, name, type, created]), [
    ['cerebras/gpt-oss-120b', 'cerebras', 'gpt-oss-120b', 'language', 0],
    ['cerebras/qwen-3.8-27b', 'cerebras', 'qwen-3.8-27b', 'language', 0],
    ['cerebras/test-chat', 'cerebras', 'test-chat', 'language', 0],
  ]);
});

test('Grouped endpoints keep legacy Direct chat compatible without enabling custom or non-language routes', async () => {
  const apiBaseUrl = 'https://fixture.example.test/prefix';
  const grouped = createDirectChat([
    { id: 'legacy', apiBaseUrl, chatEndpoints: [chat] },
    { id: 'typed', apiBaseUrl, endpoints: { language: [responses], decision: ['/v1/decisions'] } },
    { id: 'custom', apiBaseUrl, endpoints: { language: ['/v1beta/interactions'], image: [chat] } },
    { id: 'empty', apiBaseUrl, chatEndpoints: [chat], endpoints: { language: [] } },
    { id: 'no-base', endpoints: { language: [chat] } },
    { id: 'no-key', apiBaseUrl, endpoints: { language: [messagesApi] } },
  ], id => id === 'no-key' ? undefined : `${id}-key`, async () => assert.fail('An unsupported route reached the network'));
  assert.deepEqual(grouped.endpoints(), [responses, chat]);
  assert.deepEqual(grouped.endpoints(true), [...nativeChatEndpoints]);
  assert.equal(grouped.supports('legacy', chat), true);
  assert.equal(grouped.supports('typed', responses), true);
  for (const id of ['custom', 'empty', 'no-base']) {
    assert.equal(grouped.supports(id, chat), false);
    await assert.rejects(send(grouped.chatTransport(chat), `${id}/model`), /does not support/);
  }
  assert.equal(grouped.supports('no-key', messagesApi), false);
  await assert.rejects(send(grouped.chatTransport(messagesApi), 'no-key/model'), /Set or unlock/);
  assert.deepEqual(providers.find(provider => provider.id === 'openai')?.endpoints?.image,
    ['/v1/images/generations', '/v1/images/edits']);
});

test('Gateway Messages consumes bridged streams that report input usage only at the end', async () => {
  const model = 'groq/vendor/model';
  const gateway = createGateway(root, () => ({}), async () => response(messagesApi, model, true));
  const parts = await send(gateway.chatTransport(messagesApi), model);
  assert.equal(parts.find(part => part.type === 'text-delta')?.delta, 'native reply');
  assert.deepEqual(parts.find(part => part.type === 'finish').messageMetadata.usage,
    { promptTokens: 5, completionTokens: 2, totalTokens: 7 });
});

test('Direct discovery excludes OpenRouter batch rows and recognizes Auto routers and Kimi variants', async () => {
  const direct = createDirectChat(providers, id => ['openrouter', 'moonshot'].includes(id) ? 'fixture' : undefined,
    async url => Response.json({ data: new URL(url).hostname === 'openrouter.ai' ? [
      { id: 'vendor/multi:batch', architecture: { output_modalities: ['text', 'image'] } },
      { id: 'vendor/embed:BATCH', type: 'embedding' },
      { id: 'vendor/batch:free', type: 'language' },
      ...['auto', 'auto-code', 'auto-beta'].map(id => ({ id: `openrouter/${id}`, type: 'image' }))
    ] : [
      { id: 'kimi-k3.2-flash' },
      { id: 'kimi-k3.1-pro-highspeed', type: 'model', context_length: 456789, max_tokens: 1234 },
      { id: 'kimi-k30-preview', type: 'unknown', pricing: { input: '0.000001', output: '0.000002' } },
      { id: 'kimi-k3-embed', type: 'embedding' }, { id: 'kimiko' }
    ] }));
  const catalog = await direct.listModelCatalog();
  const rows = modelCatalogRows(catalog);
  assert.ok(!rows.some(row => /:batch$/i.test(row.id)));
  assert.ok(rows.some(row => row.id === 'openrouter/auto' && row.type === 'image'));
  assert.ok(catalog.every(model => model.type === 'language'));
  assert.deepEqual(catalog.map(model => model.id).sort(), [
    'moonshot/kimi-k3.1-pro-highspeed', 'moonshot/kimi-k3.2-flash', 'moonshot/kimi-k30-preview',
    'openrouter/openrouter/auto', 'openrouter/openrouter/auto-beta', 'openrouter/openrouter/auto-code', 'openrouter/vendor/batch:free'
  ]);
  const flash = catalog.find(model => model.id.endsWith('-flash'));
  assert.equal(flash.contextWindow, 1048576);
  assert.equal(flash.maxTokens, undefined);
  assert.equal(flash.pricing, undefined);
  const fast = catalog.find(model => model.id.endsWith('-highspeed'));
  assert.equal(fast.contextWindow, 456789);
  assert.equal(fast.maxTokens, 1234);
  const future = catalog.find(model => model.id.endsWith('-preview'));
  assert.equal(future.contextWindow, undefined);
  assert.equal(future.pricing.input, 0.000001);
});

test('Direct model IDs retain nested prefixes on the wire and credentials do not cross providers', async () => {
  const direct = createDirectChat(providers, id => id === 'openrouter' ? keys.openrouter : undefined, async (url, init) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(init.headers.get('authorization'), 'Bearer openrouter-key');
    assert.equal(init.headers.get('x-api-key'), null);
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'vendor/model');
    assert.equal(Object.hasOwn(body, 'store'), false);
    return response(chat, body.model);
  });
  assert.deepEqual(direct.endpoints(), [chat]);
  await assert.rejects(send(direct.chatTransport(chat), 'openai/gpt-4.1-mini'), /Set or unlock/);
  const parts = await send(direct.chatTransport(chat), 'openrouter/vendor/model');
  assert.equal(parts.find(part => part.type === 'finish').messageMetadata.model, 'openrouter/vendor/model');
});

test('OpenAI Direct uses the returned model rate with the reported cache read and write counts', async () => {
  const requested = 'openai/gpt-4.1-mini';
  const resolved = 'gpt-6.1-terra';
  const direct = createDirectChat(providers, id => keys[id], async () => sse([
    { id: 'c1', model: resolved, choices: [{ index: 0, delta: { content: 'native reply' }, finish_reason: 'stop' }] },
    { id: 'c1', model: resolved, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120,
      prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 10 } } },
    '[DONE]',
  ]));
  const parts = await send(direct.chatTransport(chat), requested);
  const metadata = parts.find(part => part.type === 'finish').messageMetadata;
  assert.equal(metadata.model, requested);
  const cost = 60 * 0.000001 + 20 * 0.000005 + 30 * 0.00000005 + 10 * 0.00000125;
  assert.ok(Math.abs(metadata.providerMetadata.gateway.cost - cost) < 1e-14);
});

for (const [reported, expected] of [['0.000125', 0.000125], [0, 0], ['invalid', undefined]]) {
  test(`OpenRouter Direct preserves late cost ${reported} without losing earlier usage`, async () => {
    let calls = 0;
    const model = 'openrouter/vendor/model';
    const direct = createDirectChat(providers, id => keys[id], async () => {
      calls++;
      const frame = { id: 'c1', model: 'vendor/model' };
      return sse([
        { ...frame, choices: [{ index: 0, delta: { content: 'native reply' }, finish_reason: 'stop' }] },
        { ...frame, choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } },
        { ...frame, choices: [], usage: { cost: reported } },
        '[DONE]',
      ]);
    });
    const parts = await send(direct.chatTransport(chat), model);
    assert.deepEqual(parts.filter(part => part.type === 'error'), []);
    const metadata = parts.find(part => part.type === 'finish').messageMetadata;
    assert.deepEqual(metadata.usage, { promptTokens: 5, completionTokens: 2, totalTokens: 7 });
    assert.equal(metadata.providerMetadata.gateway.cost, expected);
    assert.ok(!('currency' in metadata.providerMetadata.gateway) && !('estimated' in metadata.providerMetadata.gateway));
    assert.equal(calls, 1);
  });
}

test('native transport replays a completed client tool inline and never exposes an upstream error body', async () => {
  const model = 'openai/gpt-4.1-mini';
  let request;
  const gateway = createGateway(root, () => ({}), async (_url, init) => {
    request = JSON.parse(init.body);
    return new Response('private-upstream-error-with-key', { status: 403 });
  });
  const parts = await send(gateway.chatTransport(responses), model, {
    messages: [messages[0], { id: 'assistant-tool', role: 'assistant', parts: [
      { type: 'dynamic-tool', toolName: 'lookup', toolCallId: 'call_1', state: 'output-available', input: { query: 'example' }, output: 'fixture result' },
    ] }],
    body: { model, tools: [{ name: 'lookup', inputSchema: { type: 'object' } }], toolChoice: 'none' },
  });
  assert.equal(request.tools[0].name, 'lookup');
  assert.equal(request.tool_choice, 'none');
  assert.ok(request.input.some(item => item.type === 'function_call' && item.call_id === 'call_1'));
  assert.ok(request.input.some(item => item.type === 'function_call_output' && item.call_id === 'call_1' && item.output === 'fixture result'));
  assert.match(parts.find(part => part.type === 'error').errorText, /gateway denied access/);
  assert.doesNotMatch(JSON.stringify(parts), /private-upstream/);
});

test('native gateway returns a readable error part for structured HTTP and SSE failures', async () => {
  const model = 'openai/gpt-4.1-mini';
  const message = 'Unsupported parameter: reasoning.effort is not supported with this model.';
  const failed = { type: 'response.failed', sequence_number: 2, response: { error: { code: 'invalid_request_error', message } } };
  for (const [endpoint, upstream] of [
    [responses, Response.json({ error: { message } }, { status: 400 })],
    [responses, sse([failed])],
    [responses, sse([{ type: 'error', sequence_number: 1, code: 'upstream_error', message }])],
    [chat, sse([{ error: { type: 'api_error', message } }, '[DONE]'])],
    [messagesApi, sse([{ type: 'error', error: { type: 'api_error', message } }])],
  ]) {
    const gateway = createGateway(root, () => ({}), async () => upstream);
    const parts = await send(gateway.chatTransport(endpoint), endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : model);
    assert.equal(parts.find(part => part.type === 'error')?.errorText, message, endpoint);
  }
});

for (const endpoint of nativeChatEndpoints) test(`Direct ${endpoint} translates the tool choice to the native protocol`, async () => {
  const model = endpoint === messagesApi ? 'anthropic/claude-sonnet-4-6' : 'openai/gpt-4.1-mini';
  const requests = [];
  const direct = createDirectChat(providers, id => keys[id], async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    return response(endpoint, body.model);
  });
  const transport = direct.chatTransport(endpoint);
  const tools = [{ name: 'lookup', inputSchema: { type: 'object' } }];
  for (const toolChoice of ['required', 'none']) await send(transport, model, { body: { model, tools, toolChoice } });
  if (endpoint === messagesApi) {
    assert.equal(requests[0].tool_choice.type, 'any');
    assert.ok(requests[1].tool_choice?.type === 'none' || !requests[1].tools?.length);
  } else {
    assert.equal(requests[0].tool_choice, 'required');
    assert.equal(requests[1].tool_choice, 'none');
  }
});

test('native cancellation aborts the scoped fetch without retry or reconnect', async () => {
  const controller = new AbortController();
  let calls = 0;
  const gateway = createGateway(root, () => ({}), async (_url, init) => {
    calls++;
    assert.ok(init.signal);
    controller.abort();
    assert.equal(init.signal.aborted, true);
    init.signal.throwIfAborted();
  });
  const transport = gateway.chatTransport(chat);
  const parts = await send(transport, 'openai/gpt-4.1-mini', { abortSignal: controller.signal });
  assert.ok(parts.some(part => part.type === 'abort'));
  assert.equal(calls, 1);
  assert.equal(await transport.reconnectToStream({ chatId: 'conversation' }), null);
});
