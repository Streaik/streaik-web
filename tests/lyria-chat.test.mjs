import assert from 'node:assert/strict';
import test from 'node:test';
import { lyriaChatHistory, lyriaChatModel, lyriaNativeRequest, sendLyriaNative } from '../packages/gateway/src/lyriaChat.ts';

const output = {
  content: [{ type: 'audio', mimeType: 'audio/mpeg', data: 'SUQz' }],
  _meta: { [lyriaChatModel]: { inlineData: { mimeType: 'audio/mp3' }, thoughtSignature: 'A'.repeat(5 * 1024 * 1024) } },
};
const user = (id, text) => ({ role: 'user', id, parts: [{ type: 'text', text }] });
const id = 'mcp_google_lyria_fixture';
const call = { type: 'mcp_call', id, name: 'audio_generation', server_label: 'google', status: 'completed', output };

test('native Lyria transports preserve the signed audio tool result after serialization and on a branch', async () => {
  for (const [endpoint, reply] of [
    ['/v1/responses', { output: [call] }],
    ['/v1/messages', { content: [{ type: 'mcp_tool_result', tool_use_id: id, ...output }] }],
    ['/v1/chat/completions', { choices: [{ message: { mcp_call: call } }] }],
  ]) {
    const initial = user('initial', 'Create a song');
    const stream = await sendLyriaNative(endpoint, { url: `https://gateway.test${endpoint}`, model: lyriaChatModel,
      fetch: async (_url, init) => {
        assert.equal(JSON.parse(init.body).stream, false);
        return Response.json(reply);
      },
    }, [initial]);
    const chunks = await Array.fromAsync(stream);
    const invocation = chunks.find(chunk => chunk.type === 'tool-input-available');
    const completed = chunks.find(chunk => chunk.type === 'tool-output-available');
    assert.equal(invocation.providerExecuted, true);
    assert.deepEqual(completed.output, output);
    const song = { role: 'assistant', id: 'song', parts: [{ type: 'dynamic-tool', toolCallId: invocation.toolCallId,
      toolName: invocation.toolName, providerExecuted: true, state: 'output-available', input: {}, output: completed.output }] };
    const followup = user('branch', 'Change only the intro');
    const saved = JSON.parse(JSON.stringify([initial, song, followup]));
    assert.deepEqual(lyriaChatHistory(saved), [song, followup]);
    const request = lyriaNativeRequest(endpoint, lyriaChatModel, saved);
    const tool = (request.input ?? request.messages)[0];
    const replay = tool.mcp_call?.output ?? tool.output ?? { content: tool.content[1].content, _meta: tool.content[1]._meta };
    assert.deepEqual(replay, output);
    assert.doesNotMatch(JSON.stringify(request), /Create a song/);
  }
});
