import assert from 'node:assert/strict';
import test from 'node:test';
import { readUIMessageStream } from 'ai';
import { createGateway } from '../packages/gateway/src/index.ts';
import { managedAgentProvider, managedAgentRequestOptions, managedSessionReference, sciSpaceNativeHistory, scopeManagedHistory } from '../packages/gateway/src/managedAgentHistory.ts';

const model = 'scispace/agent';
const receipt = (id, active) => ({ type: 'dynamic-tool', toolName: 'scispace_task', toolCallId: `scispace-task-${id}`,
  state: 'output-available', providerExecuted: true, input: {}, output: { receipt: id, active, session_id: 'task_fixture' } });
const reply = (parts, id = model) => ({ id: 'previous', role: 'assistant', metadata: { model: id }, parts });

test('SciSpace Stop selects only an active receipt and uses scoped control options', () => {
  assert.equal(managedAgentProvider(model), 'scispace');
  assert.equal(managedSessionReference([reply([receipt('queued', true)])], model), 'queued');
  assert.equal(managedSessionReference([reply([receipt('queued', true), receipt('complete', false)])], model), undefined);
  assert.deepEqual(scopeManagedHistory([reply([receipt('queued', true)])], 'openai/gpt', false), []);
  const options = { session_reference: 'queued', session_input: { cancel: true, submission_id: 'fixture' } };
  assert.deepEqual(managedAgentRequestOptions('scispace', options), { scispace: options });
  assert.deepEqual(managedAgentRequestOptions('scispace', options, true), { providerMetadata: { scispace: options } });
});

for (const endpoint of ['/v1/responses', '/v1/messages', '/v1/chat/completions']) {
  test(`SciSpace native ${endpoint} replays a saved receipt and only the latest attachment`, () => {
    const user = (id, text) => ({ id, role: 'user', parts: [{ type: 'text', text },
      { type: 'file', url: 'data:text/csv;base64,YSxi', mediaType: 'text/csv', filename: `${id}.csv` }] });
    const restored = JSON.parse(JSON.stringify([user('old', 'old prompt'), reply([receipt('old-active', true), receipt('finished', false)]),
      reply([receipt('not-scispace', true)], 'other/model'), user('next', 'follow up')]));
    const options = JSON.stringify({ model, stream: true, scispace: { input: { parameters: { citation_style: 'apa' } } } });
    const outgoing = sciSpaceNativeHistory(options, restored, endpoint);
    assert.match(outgoing, /finished/);
    assert.match(outgoing, /next.csv/);
    assert.match(outgoing, /citation_style/);
    assert.doesNotMatch(outgoing, /old.csv|old prompt|old-active|not-scispace/);
    assert.equal((JSON.parse(outgoing).input ?? JSON.parse(outgoing).messages).length, 2);
  });
}

test('SciSpace Responses streaming saves citations, artifacts, measured usage, and a replayable receipt', async () => {
  const url = new URL('https://gateway.example.test/');
  const envelope = { id: 'resp_sci', object: 'response', created_at: 1, model };
  const item = (id, name, output) => ({ type: 'mcp_call', id, name, server_label: 'scispace', arguments: '{}', status: 'completed', output });
  const active = item('scispace-task-1', 'scispace_task', receipt('live', true).output);
  const final = item('scispace-task-2', 'scispace_task', receipt('done', false).output);
  const artifact = item('scispace-artifact-1', 'scispace_artifact', { content: [{ type: 'resource', resource: { uri: 'scispace:artifact/file_1', mimeType: 'text/csv', name: 'study.csv', blob: 'YQ==' } }] });
  const result = { ...envelope, status: 'completed', output: [active, final, artifact], usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 },
    metadata: { gateway: { cost: 0.125 } }, providerMetadata: { scispace: { status: 'completed', run_id: 'run_1', run: {
      output: { text: 'Study [1]', citations: [{ label: '[1]', type: 'paper', doi: '10.1234/fixture', title: 'Study' }] } } } } };
  const frames = [{ type: 'response.created', response: envelope },
    ...[active, final].flatMap((call, output_index) => [{ type: 'response.output_item.added', output_index, item: { ...call, output: undefined, status: 'in_progress' } },
      { type: 'response.output_item.done', output_index, item: call }]),
    { type: 'response.output_item.added', output_index: 2, item: { type: 'message', id: 'msg_1', role: 'assistant', status: 'in_progress', content: [] } },
    { type: 'response.output_text.delta', output_index: 2, item_id: 'msg_1', content_index: 0, delta: 'Study [1]' },
    { type: 'response.output_item.done', output_index: 3, item: artifact },
    { type: 'response.completed', response: result }];
  const posted = [];
  const transport = createGateway(url, () => ({}), async (_input, init) => {
    posted.push(JSON.parse(init.body));
    return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  }).chatTransport('/v1/responses');
  const user = { id: 'user1', role: 'user', parts: [{ type: 'text', text: 'Question' }] };
  const stream = await transport.sendMessages({ chatId: 'fixture', messages: [user], body: { model }, trigger: 'submit-message' });
  const saved = JSON.parse(JSON.stringify((await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1)));
  assert.equal(saved.metadata.providerMetadata.gateway.cost, 0.125);
  assert.equal(saved.metadata.usage.totalTokens, 12);
  assert.equal(saved.parts.find(part => part.type === 'source-url')?.url, 'https://doi.org/10.1234/fixture');
  assert.equal(saved.parts.find(part => part.toolName === 'scispace_artifact')?.output.content[0].resource.name, 'study.csv');
  const next = await transport.sendMessages({ chatId: 'fixture', messages: [user, saved, { ...user, id: 'user2' }], body: { model }, trigger: 'submit-message' });
  await Array.fromAsync(readUIMessageStream({ stream: next, terminateOnError: true }));
  assert.deepEqual(posted[1].input[0].output, final.output);
});
