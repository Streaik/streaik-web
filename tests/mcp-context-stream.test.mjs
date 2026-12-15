import test from 'node:test';
import assert from 'node:assert/strict';
import { takeMcpContext } from '../packages/gateway/src/mcpContextStream.ts';
import { hostedMcpContext, mcpContextBlocks } from '../packages/chat/src/mcpChatContext.ts';

test('tool-only connection includes bounded instructions and safe identity, not arbitrary metadata', () => {
  const endpoint = 'https://mcp.example.test/service';
  const [block] = mcpContextBlocks([{
    record: { id: 'docs', endpoint, title: 'Docs', secret: 'do-not-copy' },
    discovery: { serverInfo: { name: 'docs', version: '1', title: 'Documentation', websiteUrl: 'https://example.test/help?token=secret' },
      instructions: 'Use the guide.', resources: [], resourceTemplates: [] },
  }], new Map([[endpoint, { description: 'Reference material', repositoryUrl: 'https://git.example.test/docs' }]]), undefined);
  assert.equal(block.instructions, 'Use the guide.');
  assert.equal(block.modelContextProtocolServer.repositoryUrl, 'https://git.example.test/docs');
  assert.equal(block.modelContextProtocolServer.websiteUrl, 'https://example.test/help');
  assert.equal(block.resources, undefined);
  assert.doesNotMatch(JSON.stringify(block), /secret|do-not-copy/);
});

test('native hosted snapshot is captured between native frames and is not forwarded to the provider SDK', async () => {
  const block = { modelContextProtocolServer: { server_label: 'docs' }, instructions: 'Use the guide.' };
  const first = 'event: message_start\r\ndata: {"type":"message_start"}\r\n\r\n';
  const last = 'event: message_stop\ndata: {"type":"message_stop"}\n\n';
  const middle = `event: streaik.mcp_context\ndata: ${JSON.stringify({ location: 'agent', blocks: [block] })}\n\n`;
  const wire = new TextEncoder().encode(first + middle + last);
  const response = new Response(new ReadableStream({ start(controller) {
    for (let index = 0; index < wire.length; index += 7) controller.enqueue(wire.slice(index, index + 7));
    controller.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
  const snapshots = [];
  assert.equal(await takeMcpContext(response, data => snapshots.push(hostedMcpContext(data))).text(), first + last);
  assert.deepEqual(snapshots, [{ location: 'agent', blocks: [block] }]);
});
