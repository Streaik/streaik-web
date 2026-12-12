import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeChatTransport } from '../packages/gateway/src/nativeChat.ts';

const name = 'ai_input_required';
const callId = 'call_streaik_form_01_0';
const itemId = 'fc_streaik_form_01_0';
const input = { mode: 'form', message: 'Review', requestedSchema: { type: 'object', properties: {} } };
const provider_metadata = { streaik: { form_continuation: 'fixture-token' } };
const args = JSON.stringify(input);

function sse(endpoint) {
  const usage = { input_tokens: 0, output_tokens: 0 };
  const response = { id: 'resp_test', object: 'response', created_at: 1, model: 'fixture', status: 'completed' };
  const message = { id: 'msg_test', type: 'message', role: 'assistant', model: 'fixture', content: [], stop_reason: null, stop_sequence: null, usage };
  const item = { type: 'function_call', id: itemId, call_id: callId, name, arguments: args, status: 'completed', provider_metadata };
  let events;
  if (endpoint === '/v1/responses') events = [
    { type: 'response.created', response: { ...response, output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '', status: 'in_progress' } },
    { type: 'response.function_call_arguments.delta', item_id: itemId, output_index: 0, delta: args },
    { type: 'response.function_call_arguments.done', item_id: itemId, output_index: 0, name, arguments: args },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { ...response, output: [item] } },
  ];
  else if (endpoint === '/v1/messages') events = [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: callId, name, input: {}, provider_metadata } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: args } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ];
  else events = [
    { choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: callId, type: 'function', function: { name, arguments: args }, provider_metadata }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  ].map(event => ({ id: 'chatcmpl_test', object: 'chat.completion.chunk', created: 1, model: 'fixture', ...event }));
  return events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + (endpoint === '/v1/chat/completions' ? 'data: [DONE]\n\n' : '');
}

for (const endpoint of ['/v1/responses', '/v1/messages', '/v1/chat/completions']) test(`Hosted form survives ${endpoint} conversion`, async () => {
  const requests = [];
  const transport = nativeChatTransport(endpoint, () => ({ url: `https://example.test${endpoint}`, model: 'fixture', gateway: true,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response(sse(endpoint), { headers: { 'content-type': 'text/event-stream' } });
    },
  }));
  const user = { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Find item' }] };
  const model = endpoint === '/v1/messages' ? 'anthropic/fixture' : 'openai/fixture';
  const send = async messages => Array.fromAsync(await transport.sendMessages({ messages, body: { model }, headers: {} }));
  const chunks = await send([user]);
  const form = chunks.find(part => part.type === 'tool-input-available');
  assert.equal(form?.toolName, name, JSON.stringify(chunks));
  assert.equal(form.dynamic, true);
  assert.deepEqual(form.providerMetadata?.streaik, provider_metadata.streaik);
  const answer = { action: 'accept', content: { confirmation: 'for-mcp' } };
  await send([user, { role: 'assistant', id: 'answer', parts: [{ type: 'dynamic-tool', toolCallId: callId, toolName: name,
    input, output: answer, state: 'output-available', callProviderMetadata: form.providerMetadata }] }]);
  const replay = requests.at(-1);
  const wire = JSON.stringify(replay);
  assert.match(wire, /fixture-token/);
  assert.match(wire, /for-mcp/);
  assert.equal(JSON.stringify(replay.tools ?? []).includes(name), false);
});
