import assert from 'node:assert/strict';
import test from 'node:test';
import { compatibilityAnthropicStream, maxAnthropicResumptions, nativeAnthropicStream } from '../packages/gateway/src/anthropicResumption.ts';
import { anthropicChatHeaders, anthropicChatOptions } from '../packages/chat/src/providerChat/anthropic/options.ts';
import { nativeChatTransport } from '../packages/gateway/src/nativeChat.ts';

const start = (input_tokens, container) => ({ type: 'message_start', message: { id: 'm', usage: { input_tokens }, container } });
const block = (index, content_block) => ({ type: 'content_block_start', index, content_block });
const delta = (index, delta, replayed = false) => ({ type: 'content_block_delta', index, delta, replayed });
const end = (index, incomplete = false) => ({ type: 'content_block_stop', index, incomplete });
const stop = (stop_reason, output_tokens, token) => ({ type: 'message_delta', delta: { stop_reason,
  ...(token && { stop_details: { type: stop_reason, resumption: { type: 'available', token } } }) }, usage: { output_tokens } });
const done = { type: 'message_stop' };
const text = (value) => ({ type: 'text_delta', text: value });
const sse = (...events) => new Response(events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join(''),
  { headers: { 'content-type': 'text/event-stream' } });
const collect = async (result) => (await (await result).text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
const user = { role: 'user', content: 'hello' };
const body = JSON.stringify({ model: 'example', messages: [user], resumption: { type: 'enabled' } });

test('resumption settings opt in independently and the client limit never enters provider options', () => {
  const saved = { max_resumptions: 8, resumption: { type: 'enabled' }, 'anthropic-beta': 'fixture,thinking-token-count-2026-05-13' };
  const options = anthropicChatOptions(saved);
  assert.equal(options.max_resumptions, undefined);
  assert.equal(anthropicChatHeaders(saved, options)['anthropic-beta'], 'fixture,thinking-token-count-2026-05-13,resumption-2026-10-08');
  assert.equal(anthropicChatHeaders({}, anthropicChatOptions({}))['anthropic-beta'], undefined);
  assert.equal(maxAnthropicResumptions(undefined), 3);
  assert.equal(maxAnthropicResumptions(0), 0);
  assert.equal(maxAnthropicResumptions(-1), 3);
});

test('native SSE resumes with latest token, exact completed blocks, and single display and tool batch', async () => {
  const requests = [], estimates = [];
  const signed = { type: 'thinking', thinking: '', signature: 'opaque' };
  const redacted = { type: 'redacted_thinking', data: 'opaque-data' };
  const call = { type: 'tool_use', id: 'tool-1', name: 'lookup', input: { key: 'name' } };
  const responses = [
    () => sse(start(7, { id: 'container-1' }), block(0, signed), end(0), block(1, redacted),
      delta(1, { type: 'thinking_delta', thinking: '', estimated_tokens: 13 }), end(1), block(2, call), end(2),
      block(3, { type: 'text', text: '' }), delta(3, text('An ind')), end(3, true), stop('max_tokens', 2, 'first'), done),
    () => sse(start(11, { id: 'container-2' }), block(0, { type: 'text', text: '' }), delta(0, text('An ind'), true),
      delta(0, text('ex')), end(0, true), stop('server_timeout', 4, 'second'), done),
    () => sse(start(13), block(0, { type: 'text', text: '' }), delta(0, text('An index'), true),
      delta(0, text(' helps')), end(0), stop('tool_use', 6), done),
  ];
  const events = await collect(nativeAnthropicStream(async request => {
    requests.push(JSON.parse(request));
    return responses.shift()();
  }, body, 8, undefined, estimate => estimates.push(estimate)));
  assert.deepEqual(requests.map(request => request.resumption.token), [undefined, 'first', 'second']);
  assert.deepEqual(requests.map(request => request.container), [undefined, 'container-1', 'container-2']);
  for (const request of requests.slice(1)) assert.deepEqual(request.messages, [user, { role: 'assistant', content: [signed, redacted, call] }]);
  assert.equal(events.filter(event => event.delta?.type === 'text_delta').map(event => event.delta.text).join(''), 'An index helps');
  assert.deepEqual(events.filter(event => event.content_block?.type === 'tool_use').map(event => event.content_block), [call]);
  assert.deepEqual(events.find(event => event.type === 'message_delta').usage, { input_tokens: 31, output_tokens: 12 });
  assert.deepEqual(estimates, [13]);
});

test('limit zero or refusal never exposes paused tool calls; cancellation never sends a follow-up', async () => {
  for (const outcome of ['max_tokens', 'refusal', 'schema_enforcement_failed']) {
    let requests = 0;
    const events = await collect(nativeAnthropicStream(async () => {
      requests++;
      return sse(start(1), block(0, { type: 'tool_use', id: 'c', name: 'lookup', input: {} }), end(0), stop(outcome, 1, 'token'), done);
    }, body, outcome === 'max_tokens' ? 0 : 7, undefined, () => {}));
    assert.equal(requests, 1);
    assert.ok(!events.some(event => event.content_block?.type === 'tool_use'));
  }
  const cancellation = new AbortController();
  let requests = 0;
  await assert.rejects(collect(nativeAnthropicStream(async () => {
    requests++;
    cancellation.abort();
    return sse(start(1), stop('max_tokens', 1, 'token'), done);
  }, body, 3, cancellation.signal, () => {})), { name: 'AbortError' });
  assert.equal(requests, 1);
});

test('default and custom maxima count only follow-ups, with no fixed three-resume ceiling', async () => {
  for (const limit of [undefined, 5]) {
    const seen = [];
    await collect(nativeAnthropicStream(async request => {
      seen.push(JSON.parse(request).resumption.token);
      return sse(start(2), stop('pause_turn', 1, `token-${seen.length}`), done);
    }, body, maxAnthropicResumptions(limit), undefined, () => {}));
    assert.deepEqual(seen, [undefined, ...Array.from({ length: limit ?? 3 }, (_, i) => `token-${i + 1}`)]);
  }
});

test('compatibility stream consumes stateless provider metadata before projecting one logical reply', async () => {
  const control = value => ({ type: 'message-metadata', messageMetadata: { providerMetadata: { anthropic: { resumptionEvent: value } } } });
  const part = (type, id, fields) => ({ type: `text-${type}`, id, ...fields });
  const signed = { type: 'thinking', thinking: '', signature: 'opaque' };
  const tool = { type: 'tool_use', name: 'lookup', id: 'tool-id', input: {} };
  const ready = { type: 'tool-input-available', toolCallId: 'tool-id', toolName: 'lookup', input: {} };
  const input = { model: 'anthropic/fixture', messages: [user], providerMetadata: { anthropic: { resumption: { type: 'enabled' } } } };
  const requests = [];
  const events = await collect(compatibilityAnthropicStream(async wire => {
    requests.push(JSON.parse(wire));
    return requests.length === 1 ? sse({ type: 'start', messageId: 'first' }, part('start', 'm1/2'), part('delta', 'm1/2', { delta: 'A' }), ready,
      control({ id: 'm1/2', incomplete: true }), part('end', 'm1/2'), control({ content: [signed, tool], container: { id: 'box' },
        stop_reason: 'max_tokens', stop_details: { type: 'max_tokens', resumption: { type: 'available', token: 'next' } }, usage: { input_tokens: 2, output_tokens: 1 } }),
      { type: 'finish', finishReason: 'length' }) : sse({ type: 'start', messageId: 'second' }, part('start', 'm2/0'),
      control({ id: 'm2/0', replayed: true }), part('delta', 'm2/0', { delta: 'A' }), part('delta', 'm2/0', { delta: 'B' }), part('end', 'm2/0'),
      control({ content: [{ type: 'text', text: 'AB' }], stop_reason: 'tool_use', usage: { input_tokens: 6, output_tokens: 3 } }), { type: 'finish', finishReason: 'tool-calls' });
  }, JSON.stringify(input), 3));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].providerMetadata.anthropic.resumption.token, 'next');
  assert.equal(requests[1].providerMetadata.anthropic.container, 'box');
  assert.deepEqual(requests[1].messages.at(-1).parts[0].providerMetadata.anthropic.resumptionContent, [signed, tool]);
  assert.equal(events.filter(event => event.type === 'start').length, 1);
  assert.equal(events.filter(event => event.type === 'text-start').length, 1);
  assert.equal(events.filter(event => event.type === 'text-delta').map(event => event.delta).join(''), 'AB');
  assert.deepEqual(events.filter(event => event.type === 'tool-input-available'), [ready]);
  assert.deepEqual(events.at(-1).messageMetadata.usage, { promptTokens: 8, completionTokens: 4, totalTokens: 12 });
  assert.ok(!JSON.stringify(events).includes('resumptionEvent'));
});

test('native SDK projection streams redacted thinking estimates, assembles one response and receives aggregated billing', async () => {
  const requests = [];
  const endpoint = '/v1/messages';
  const url = `https://fixture.invalid${endpoint}`;
  const transport = nativeChatTransport(endpoint, () => ({ url, model: 'fixture', fetch: async (_url, init) => {
    requests.push(JSON.parse(init.body));
    assert.equal(new Headers(init.headers).get('anthropic-beta'), 'thinking-token-count-2026-05-13,resumption-2026-10-08');
    if (requests.length === 1) return sse(start(7), block(0, { type: 'redacted_thinking', data: 'opaque' }),
      delta(0, { type: 'thinking_delta', thinking: '', estimated_tokens: 44 }), end(0),
      block(1, { type: 'text', text: '' }), delta(1, text('Hel')), end(1, true), stop('max_tokens', 3, 'latest'), done);
    return sse(start(8), block(0, { type: 'text', text: '' }), delta(0, text('Hel'), true), delta(0, text('lo')), end(0), stop('end_turn', 2), done);
  } }));
  const stream = await transport.sendMessages({ chatId: 'fixture', trigger: 'submit-message', messages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
    body: { model: 'anthropic/fixture', anthropicMaxResumptions: 1, providerMetadata: { anthropic: { max_tokens: 24, resumption: { type: 'enabled' } } } },
    headers: { 'anthropic-beta': 'thinking-token-count-2026-05-13' } });
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].anthropicMaxResumptions, undefined);
  assert.equal(requests[1].resumption.token, 'latest');
  assert.deepEqual(requests[1].messages.at(-1), { role: 'assistant', content: [{ type: 'redacted_thinking', data: 'opaque' }] });
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'error'), []);
  assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.delta).join(''), 'Hello');
  const finish = chunks.findLast(chunk => chunk.type === 'finish');
  assert.deepEqual(finish.messageMetadata.usage, { promptTokens: 15, completionTokens: 5, totalTokens: 20 });
  assert.equal(finish.messageMetadata.providerMetadata.anthropic.estimatedThinkingTokens, 44);
});
