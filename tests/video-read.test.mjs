import assert from 'node:assert/strict';
import test from 'node:test';
import { readUIMessageStream } from 'ai';
import { createGateway } from '../packages/gateway/src/index.ts';
import { prepareVideoAttachments } from '../packages/gateway/src/videoRead.ts';

const model = 'openai/video-fixture';
const root = new URL('https://gateway.example.test/');
const video = { type: 'file', mediaType: 'video/mp4', filename: 'fixture.mp4', url: 'data:video/mp4;base64,YWJj' };
const user = { role: 'user', id: 'user', parts: [{ type: 'text', text: 'Read this video' }, video] };
const options = execution => ({ model, providerMetadata: { openai: { tools: [{ type: 'video_read', execution }] } } });
const sse = frames => new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
const read = async stream => (await Array.fromAsync(readUIMessageStream({ stream, terminateOnError: true }))).at(-1);
const sseResponse = (output, events = []) => {
  const response = { id: 'resp_video', created_at: 1, model, output: [], status: 'in_progress' };
  return sse([{ type: 'response.created', response }, ...events,
    { type: 'response.completed', response: { ...response, status: 'completed', output, usage: { input_tokens: 5, output_tokens: 2 } } }]);
};

test('native video calls continue in order using only the local reference and recorded results', async () => {
  const requests = [];
  const transport = () => createGateway(root, () => ({ 'X-OpenAI-Key': 'fixture-key' }), async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    if (requests.length > 1) return sseResponse([{ type: 'message', role: 'assistant', id: 'msg_video', status: 'completed',
      content: [{ type: 'output_text', text: 'Done', annotations: [] }] }]);
    const { video_id } = request.input[0].content.find(part => part.type === 'input_video_reference');
    return sseResponse([
      { type: 'reasoning', id: 'rs_video', summary: [], encrypted_content: 'opaque' },
      { type: 'video_metadata_call', id: 'vm_1', call_id: 'metadata', execution: 'client', video_id },
      { type: 'video_read_call', id: 'vr_1', call_id: 'read', status: 'completed', video_id, compression: 0.05, start_seconds: 0, end_seconds: 1,
        modalities: ['frames'], frames: { fps: 2, crop: { x: 0, y: 1, width: 32, height: 32 } } },
    ]);
  }).chatTransport('/v1/responses');
  const send = messages => transport().sendMessages({ chatId: 'fixture', messages, trigger: 'submit-message', body: options('client') });
  const saved = JSON.parse(JSON.stringify(await read(await send([user]))));
  const tools = saved.parts.filter(part => part.type === 'dynamic-tool');
  assert.deepEqual(tools.map(tool => tool.toolCallId), ['metadata', 'read']);
  for (const tool of tools) { assert.equal(tool.state, 'input-available'); tool.state = 'output-available'; tool.output = 'fixture diagnostic'; }
  await read(await send([user, saved]));
  assert.equal(requests[1].store, false);
  assert.ok(requests[1].include.includes('reasoning.encrypted_content'));
  assert.equal(requests[1].previous_response_id, undefined);
  assert.deepEqual(requests[1].input.slice(1).map(item => item.type),
    ['reasoning', 'video_metadata_call', 'video_read_call', 'video_metadata_call_output', 'video_read_call_output']);
  assert.equal(requests[1].input[1].encrypted_content, 'opaque');
  assert.equal(requests[1].input[3].compression, 0.05);
  assert.equal(requests[1].input[3].execution, 'client');
  assert.ok(!requests.some(request => JSON.stringify(request).includes(video.url)));
});

test('saved upload receipt yields a hosted reference on either route without sending the receipt or original', async () => {
  const reference = { type: 'input_video_reference', execution: 'server', file_id: 'file-video' };
  const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const receipt = { type: 'mcp_call', id: 'mcp_streaik_video_fixture', status: 'completed', server_label: 'streaik', name: 'upload_video',
    arguments: JSON.stringify({ sha256 }), output: JSON.stringify({ content: [], structuredContent: reference }) };
  const requests = [];
  const transport = () => createGateway(root, () => ({ 'X-OpenAI-Key': 'fixture-key' }), async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const events = requests.length === 1 ? [{ type: 'response.output_item.done', output_index: 0, item: receipt }] : [];
    return sseResponse(requests.length === 1 ? [receipt] : [], events);
  }).chatTransport('/v1/responses');
  const send = messages => transport().sendMessages({ chatId: 'fixture', messages, trigger: 'submit-message', body: options('server') });
  const saved = JSON.parse(JSON.stringify(await read(await send([user]))));
  const tool = saved.parts.find(part => part.toolName === 'upload_video');
  assert.equal(tool.providerExecuted, true);
  assert.deepEqual(tool.output.structuredContent, reference);
  await read(await send([user, saved]));
  assert.deepEqual(requests[1].input[0].content.find(part => part.type === 'input_video_reference'), reference);
  assert.ok(!JSON.stringify(requests[1]).includes(video.url));
  assert.ok(!JSON.stringify(requests[1]).includes('upload_video'));
  const apiChat = await prepareVideoAttachments([user, saved], 'server', false);
  assert.deepEqual(apiChat.messages[0].parts[1].providerReference, { openai: 'file-video' });
  assert.ok(!JSON.stringify(apiChat.messages).includes(video.url));
});
