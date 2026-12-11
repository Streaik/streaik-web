import assert from 'node:assert/strict';
import test from 'node:test';
import { readUIMessageStream } from 'ai';
import { asyncDialect, createGateway, nativeAsyncKey, nativeAsyncReplayKey, waitInputSchema } from '../packages/gateway/src/index.ts';
import { ClientAsyncTools } from '../packages/chat/src/clientAsyncTools.ts';
import { normalizeToolConfiguration, wireToolOptions } from '../packages/chat/src/toolConfiguration.ts';

const user = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'Find the fixture.' }] };
const lookup = { name: 'lookup', inputSchema: { type: 'object', properties: {} }, async: true };
const initial = [user];
const sse = frames => new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(''), {
  headers: { 'content-type': 'text/event-stream' },
});

test('Async is saved and serialized only when enabled', () => {
  assert.deepEqual(normalizeToolConfiguration({ one: { async: false }, two: { async: true }, three: { async: 'true' } }), { two: { async: true } });
  assert.deepEqual(wireToolOptions({ async: undefined, defer_loading: false }), { defer_loading: false });
});

test('Wait is not declared on Gemini, Chat Completions, or managed Claude agent routes', () => {
  assert.equal(asyncDialect('/v1/responses', 'google/gemini-demo'), undefined);
  assert.equal(asyncDialect('/v1/chat/completions', 'openai/gpt-6-astra'), undefined);
  assert.equal(asyncDialect('/v1/messages', 'anthropic/agent/example'), undefined);
});

test('Cancel interrupts an async wait and signals the running tool', async () => {
  const run = new ClientAsyncTools('responses', initial);
  const started = Promise.withResolvers();
  const canceled = Promise.withResolvers();
  run.launch('call_1', 'task_1', signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { canceled.resolve(); reject(signal.reason); }, { once: true });
    started.resolve();
  }));
  const wait = run.collect({ id: 'wait_1', input: { task_handles: ['task_1'] } }, new Set(), true);
  await started.promise;
  run.controller.abort();
  await assert.rejects(wait, { name: 'AbortError' });
  await canceled.promise;
});

test('Responses launches then waits, replays the original call inline with storage off, and rejects reused handles', async () => {
  const model = 'openai/gpt-6-astra';
  const endpoint = '/v1/responses';
  const requests = [];
  const call = { type: 'function_call', id: 'fc_lookup', call_id: 'call_lookup', name: 'lookup', arguments: '{"task_handle":"fixture"}', async: true, status: 'completed' };
  const wait = { type: 'function_call', id: 'fc_wait', call_id: 'call_wait', name: 'wait_for_tasks', arguments: '{"task_handles":["fixture"]}', status: 'completed' };
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' };
  const text = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Looking.', annotations: [] }] };
  const transport = createGateway(new URL('https://example.test/'), () => ({ 'x-openai-key': 'test' }), async (_url, init) => {
    const n = requests.push(JSON.parse(init.body));
    const response = { id: `resp_${n}`, created_at: 1, model, status: 'completed', output: n === 1 ? [reasoning, call, text, wait] : [],
      usage: { input_tokens: 5, output_tokens: 2 } };
    return sse([{ type: 'response.created', response: { ...response, output: [] } }, { type: 'response.completed', response }]);
  }).chatTransport(endpoint);
  const body = { model, clientAsync: true, tools: [lookup, { name: wait.name, inputSchema: waitInputSchema }] };
  const exchange = async messages => (await Array.fromAsync(readUIMessageStream({ terminateOnError: true, stream: await transport.sendMessages({
    chatId: 'async', messages, body, trigger: 'submit-message',
  }) }))).at(-1);
  const reply = await exchange(initial);
  const captured = reply.metadata[nativeAsyncKey];
  assert.deepEqual(captured.items, [reasoning, call, text, wait]);
  assert.equal(reply.parts.find(part => part.toolCallId === call.call_id)?.state, 'input-available');
  const run = new ClientAsyncTools('responses', initial);
  const launch = run.executionInput(JSON.parse(call.arguments), call.call_id, true);
  assert.deepEqual(launch, { key: 'fixture', input: {} });
  const work = Promise.withResolvers();
  assert.equal(run.launch(call.call_id, launch.key, () => work.promise), undefined);
  const pending = run.collect({ id: wait.call_id, input: JSON.parse(wait.arguments) }, new Set(), true);
  assert.equal(run.pending, true);
  work.resolve('found it');
  const { late } = await pending;
  assert.deepEqual(late.map(item => item.call_id), [call.call_id, wait.call_id]);
  assert.equal((await run.collect(undefined, new Set(), false)).late.length, 0);
  assert.throws(() => run.validateLaunches(['fixture']), /reused/);
  reply.metadata[nativeAsyncReplayKey] = { model, dialect: run.dialect, items: run.replay(captured, late) };
  await exchange([...initial, reply]);
  const next = requests[1];
  assert.equal(next.store, false);
  assert.equal(Object.hasOwn(next, 'previous_response_id'), false);
  assert.equal(next.tools.find(tool => tool.name === 'lookup').async, true);
  assert.equal(next.tools.find(tool => tool.name === wait.name).async, undefined);
  assert.deepEqual(next.input.slice(1), [reasoning, call, text, wait, ...late]);
});

test('Messages declares native Wait and keeps running and late results in separate user messages', async () => {
  const model = 'anthropic/claude-opus-5-5';
  const endpoint = '/v1/messages';
  const requests = [];
  const calls = [ { type: 'tool_use', id: 'toolu_lookup', name: 'lookup', input: {} },
    { type: 'tool_use', id: 'toolu_wait', name: 'wait', input: { timeout_seconds: 1 } } ];
  const transport = createGateway(new URL('https://example.test/'), () => ({ 'x-anthropic-key': 'test' }), async (_url, init) => {
    const n = requests.push(JSON.parse(init.body));
    const block = calls[n - 1] ?? { type: 'text', text: 'Done.' };
    return sse([{ type: 'message_start', message: { id: `msg_${n}`, type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: 2, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: n < 3 ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 2 } }, { type: 'message_stop' }]);
  }).chatTransport(endpoint);
  const body = { model, clientAsync: true, tools: [lookup, { name: 'wait', inputSchema: waitInputSchema }] };
  const exchange = async messages => (await Array.fromAsync(readUIMessageStream({ terminateOnError: true, stream: await transport.sendMessages({
    chatId: 'async', messages, body, headers: { 'anthropic-version': '2026-10-21' }, trigger: 'submit-message',
  }) }))).at(-1);
  const first = await exchange(initial);
  const run = new ClientAsyncTools('messages', initial);
  const earlier = run.earlierIds();
  const running = run.launch(calls[0].id, calls[0].id, async () => 'found it');
  assert.deepEqual((await run.collect(undefined, earlier, false)).late, []);
  first.metadata[nativeAsyncReplayKey] = { model, dialect: run.dialect, items: run.replay(first.metadata[nativeAsyncKey], [running]) };
  const second = await exchange([...initial, first]);
  second.id = 'second';
  const { late } = await run.collect({ id: calls[1].id, input: calls[1].input }, run.earlierIds(), true);
  second.metadata[nativeAsyncReplayKey] = { model, dialect: run.dialect, items: run.replay(second.metadata[nativeAsyncKey], late) };
  await exchange([...initial, first, second]);
  const next = requests[2];
  assert.deepEqual(next.tools.find(tool => tool.name === 'wait'), { type: 'wait_20261101', name: 'wait', max_wait_seconds: 600 });
  assert.equal(Object.hasOwn(next.tools.find(tool => tool.name === 'lookup'), 'async'), false);
  assert.equal(next.messages[2].content[0].status, 'running');
  assert.equal(next.messages[2].content[0].is_error, undefined);
  assert.deepEqual(next.messages[4].content.map(result => result.tool_use_id), [calls[1].id, calls[0].id]);
});

test('An omitted empty Messages response replaces a running result rather than replaying duplicate results', async () => {
  const run = new ClientAsyncTools('messages', initial);
  const call = { type: 'tool_use', id: 'toolu_lookup', name: 'lookup', input: {} };
  const running = run.launch(call.id, call.id, async () => 'found it');
  const history = run.replay({ id: 'first', stop: 'tool_use', items: [call] }, [running]);
  const { late } = await run.collect(undefined, run.earlierIds(), true);
  assert.deepEqual(run.appendReplay(history, { id: 'empty', stop: 'end_turn', items: [] }, late), [
    { role: 'assistant', content: [call] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: '"found it"' }] },
  ]);
});
