import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { allocateMcpToolNames, mcpToolNameDigest, mcpToolNameKey } from '../packages/chat/src/mcpToolNames.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/mcp-tool-names.json', import.meta.url), 'utf8'));

test('allocates the shared MCP naming fixture independently of discovery order and registration', async () => {
  const candidates = await Promise.all(fixture.cases.map(async ([server, serverHint, name, expected, endpoint]) => ({
    server, serverHint, name, expected, digest: await mcpToolNameDigest(endpoint ?? server, name),
  })));
  const moved = candidates.map(item => item.server === 'same-a' ? { ...item, server: 'plugin:new-registration/a' } : item);
  for (const order of [candidates, candidates.toReversed(), moved]) {
    const names = allocateMcpToolNames(order, fixture.reserved);
    for (const { server, name, expected } of order) assert.equal(names.get(mcpToolNameKey(server, name)), expected);
    assert.equal(new Set(names.values()).size, candidates.length);
  }
});

test('moving a uniquely named tool into a plugin does not change its declaration', async () => {
  const [plugged, serverHint, name, expected] = fixture.cases[0];
  for (const server of ['direct', plugged]) {
    const names = allocateMcpToolNames([{ server, serverHint, name, digest: await mcpToolNameDigest(server, name) }]);
    assert.equal(names.get(mcpToolNameKey(server, name)), expected);
  }
});
