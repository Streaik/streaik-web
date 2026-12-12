import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, gatewayChatEndpoints } from '../packages/gateway/src/index.ts';

const model = 'moonshot/agent/desk';
const checkpoint = 'streaik-retry-token';
const input = {
  chatId: 'retry', trigger: 'submit-message', body: { model },
  messages: [{ id: 'turn', role: 'user', parts: [{ type: 'text', text: 'Hello' }] }],
};
const limited = (headers, status = 429) => Response.json({ error: { message: 'Kimi is limited.' } }, { status, headers });
const stream = (body = 'data: [DONE]\n\n') => new Response(body, { headers: { 'content-type': 'text/event-stream' } });

for (const endpoint of gatewayChatEndpoints) test(`Gateway ${endpoint} retries the same POST with the returned Kimi checkpoint`, async () => {
  let auth = 0;
  const calls = [], waits = [];
  const gateway = createGateway(new URL('https://gateway.invalid/'), async () => {
    auth++;
    return { 'x-moonshot-key': 'fixture' };
  }, async (url, init) => {
    calls.push([url, init.body, init.headers.get(checkpoint), init.headers.get('x-moonshot-key')]);
    return calls.length === 1 ? limited({ 'x-should-retry': 'true', 'retry-after-ms': '0', 'retry-after': '120', [checkpoint]: 'opaque' }) : stream();
  });
  const reply = await gateway.chatTransport(endpoint, status => waits.push(status)).sendMessages(input);
  await Array.fromAsync(reply);
  assert.equal(auth, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], [calls[0][0], calls[0][1], 'opaque', 'fixture']);
  assert.equal(calls[0][2], '1');
  assert.deepEqual(waits, [429, undefined]);
});

for (const [name, headers, expected, status = 429] of [
  ['does not infer a retry from status alone', { 'retry-after': '0' }, 1],
  ['does not retry denied quota', { 'x-should-retry': 'false', 'retry-after': '0' }, 1],
  ['does not replay if CORS or a proxy hid the checkpoint', { 'x-should-retry': 'true', 'retry-after': '0' }, 1],
  ['does not shorten the server wait', { 'x-should-retry': 'true', 'retry-after': '66', [checkpoint]: '1' }, 1, 503],
  ['makes at most three retries', { 'x-should-retry': 'true', 'retry-after': '0', [checkpoint]: '1' }, 4, 503],
]) test(`Gateway chat ${name}`, async () => {
  let calls = 0;
  const gateway = createGateway(new URL('https://gateway.invalid/'), async () => ({}), async () => {
    calls++;
    return limited(headers, status);
  });
  await assert.rejects(gateway.chatTransport().sendMessages(input), /Kimi is limited/);
  assert.equal(calls, expected);
});

test('Gateway chat aborts the client backoff without a second POST', async () => {
  let calls = 0;
  const controller = new AbortController();
  const waiting = Promise.withResolvers();
  const gateway = createGateway(new URL('https://gateway.invalid/'), async () => ({}), async () => {
    calls++;
    return limited({ 'x-should-retry': 'true', 'retry-after': '30', [checkpoint]: '1' });
  });
  const sent = gateway.chatTransport(undefined, status => { if (status) waiting.resolve(status); })
    .sendMessages({ ...input, abortSignal: controller.signal });
  assert.equal(await waiting.promise, 429);
  controller.abort();
  await assert.rejects(sent, { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('Gateway chat never resends a turn after an in-stream failure', async () => {
  let calls = 0;
  const gateway = createGateway(new URL('https://gateway.invalid/'), async () => ({}), async () => {
    calls++;
    return stream('data: {"type":"error","errorText":"Kimi execution limit"}\n\ndata: [DONE]\n\n');
  });
  const parts = await Array.fromAsync(await gateway.chatTransport().sendMessages(input));
  assert.ok(parts.some(part => part.type === 'error' && part.errorText === 'Kimi execution limit'));
  assert.equal(calls, 1);
});
