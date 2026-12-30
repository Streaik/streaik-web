import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway } from '../packages/gateway/src/index.ts';
import { apiChatHostedMcp, withNativeHostedMcp } from '../packages/gateway/src/hostedMcp.ts';
import { prepareExtractionAttachments, withNativeAttachments } from '../packages/gateway/src/nativeAttachments.ts';
import { agentExtraction, extractionSettings, extractionStructures, extractionTurn } from '../packages/chat/src/chatExtraction.ts';
import { normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { extractionFields } from '../packages/chat/src/extractionPlugin.ts';

const fields = extractionFields({ type: 'object', properties: { Total: { type: 'number', description: 'Invoice total' } } });
const file = { type: 'file', filename: 'invoice.pdf', mediaType: 'application/pdf', url: 'data:application/pdf;base64,AQID' };
const history = [{ role: 'user', parts: [file] }, { role: 'assistant', parts: [file] },
  { role: 'user', parts: [{ type: 'text', text: 'Read' }, file, { ...file, filename: 'other.pdf' }] }];
const settings = { enabled: true, execution: 'client', fields, referenceDate: '2024-02-29', reasoning: 'low', maxOutputTokens: 123 };

test('only compatible Structures make the hosted toggle available', () => {
  const invoice = { id: '1', format: { name: 'Invoice', schema: { type: 'object', properties: {
    line_items: { type: 'array', items: { type: 'object', properties: { price: { type: 'number' } } } },
  } } } };
  const ticket = { id: '2', format: { name: 'Ticket', schema: { type: 'object', properties: { subject: { type: 'string' } } } } };
  assert.deepEqual(extractionStructures([]), []);
  assert.deepEqual(extractionStructures([invoice]), []);
  assert.deepEqual(extractionStructures([invoice, ticket]), [{ id: '2', label: 'Ticket', fields: { subject: { type: 'text' } } }]);
});

test('client uses the current model, keeps history intact and reuses results only within a turn', async () => {
  const original = structuredClone(history);
  const calls = [];
  const gateway = createGateway(new URL('https://fixture.invalid/gateway/'), auth => {
    assert.deepEqual(auth, { kind: 'chat', provider: 'fixture' });
    return { 'X-Fixture-Key': 'secret' };
  }, async (url, init) => {
    assert.equal(String(url), 'https://fixture.invalid/gateway/api/extractions');
    assert.equal(new Headers(init.headers).get('X-Fixture-Key'), 'secret');
    calls.push(JSON.parse(init.body));
    return Response.json({ answers: { Total: { type: 'number', value: calls.length === 1 ? 12 : null } }, warnings: [] });
  });
  const prepare = extractionTurn(settings, gateway.extract);
  const result = await prepare(history, 'fixture/chat', true);
  assert.deepEqual(await prepare(history, 'fixture/chat', true), result);
  assert.equal(result.server, undefined);
  assert.deepEqual(history, original);
  assert.equal(result.messages[1], history[1]);
  assert.deepEqual(result.messages[2].parts.map(p => p.text), ['Read', 'invoice.pdf\n{"Total":12}', 'other.pdf\n{"Total":null}']);
  assert.equal(result.messages[0].parts[0].text, result.messages[2].parts[1].text);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { model: 'fixture/chat', fields, referenceDate: settings.referenceDate, reasoning: 'low', maxOutputTokens: 123,
    state: [{ type: 'file', mediaType: file.mediaType, filename: file.filename, data: { type: 'data', data: 'AQID' } }] });
});

test('portable options survive preferences and agent execution changes, and use each native hosted envelope', async () => {
  const value = { ...settings, execution: 'hosted', model: 'other/model' };
  const normalized = normalizeChatPreferences({ extraction: { ...value, structureId: 'private' } }).extraction;
  assert.deepEqual(normalized, value);
  assert.deepEqual(extractionSettings(agentExtraction(value)), value);
  const prepare = extractionTurn(value, assert.fail);
  assert.deepEqual(await prepare([history[1]], 'fixture/chat', true), { messages: [history[1]] });
  const { messages, server } = await prepare(history, 'fixture/chat', true);
  assert.equal(messages, history);
  const { enabled, execution, ...options } = value;
  assert.deepEqual(server, { type: 'extraction', ...options });
  const api = apiChatHostedMcp(server);
  assert.deepEqual(api.inputSchema.extraction, options);
  const gateway = createGateway(new URL('https://fixture.invalid/gateway/'), auth => {
    assert.equal(auth.kind, 'chat');
    return auth.provider === 'other' ? { 'X-Other-Key': 'extract-key', Authorization: 'Bearer unrelated' } : { Authorization: 'Bearer chat' };
  }, async (_url, init) => {
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer chat');
    assert.equal(new Headers(init.headers).get('x-other-key'), 'extract-key');
    assert.deepEqual(JSON.parse(init.body).tools, [api]);
    return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } });
  });
  await gateway.chatTransport('/api/chat').sendMessages({ chatId: 'test', trigger: 'submit-message', messages: [history[0]],
    body: { model: 'fixture/chat', hostedMcp: [server] } });
  for (const endpoint of ['/v1/responses', '/v1/messages', '/v1/chat/completions']) {
    const replacements = new Map();
    const prepared = prepareExtractionAttachments(history, endpoint, replacements);
    const responses = endpoint === '/v1/responses';
    const body = JSON.stringify({ [responses ? 'input' : 'messages']: [{ role: 'user', content: prepared[0].parts[0].text }] });
    const wire = JSON.parse(withNativeHostedMcp(withNativeAttachments(body, endpoint, replacements), endpoint, [server], 'required'));
    const descriptor = wire.tools[0];
    assert.deepEqual(responses ? descriptor : (descriptor.input_schema ?? descriptor.function.parameters).extraction,
      responses ? { ...server, name: 'extraction' } : options);
    assert.equal(wire.tool_choice, undefined);
    assert.match(JSON.stringify(wire), /invoice.pdf/);
    assert.match(JSON.stringify(wire), /AQID/);
  }
});

test('missing fields, refusal, malformed answers, unavailable server and cancellation never pass through files', async () => {
  await assert.rejects(extractionTurn({ ...settings, fields: undefined }, assert.fail)(history, 'fixture/chat', true));
  await assert.rejects(extractionTurn({ ...settings, execution: 'hosted' }, assert.fail)(history, 'fixture/chat', false));
  for (const answer of [undefined, { type: 'refusal' }, { type: 'number', value: '12' }])
    await assert.rejects(extractionTurn(settings, async () => ({ answers: { Total: answer } }))(history, 'fixture/chat', true));
  const controller = new AbortController();
  await assert.rejects(extractionTurn(settings, async (...args) => {
    assert.equal(args[4], controller.signal);
    controller.abort();
  })(history, 'fixture/chat', true, controller.signal), { name: 'AbortError' });
});
