import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway } from '../packages/gateway/src/index.ts';
import { apiChatHostedMcp, withNativeHostedMcp } from '../packages/gateway/src/hostedMcp.ts';
import { prepareExtractionAttachments, withNativeAttachments } from '../packages/gateway/src/nativeAttachments.ts';
import { agentExtraction, agentFileRead, fileReadSettings, extractionSettings, extractionStructures, extractionTurn } from '../packages/chat/src/chatExtraction.ts';
import { normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { createAgentDraft, saveAgentDraft } from '../packages/chat/src/agentDraft.ts';
import { extractionFields } from '../packages/chat/src/extractionPlugin.ts';

const fields = extractionFields({ type: 'object', properties: { Total: { type: 'number', description: 'Invoice total' } } });
const file = { type: 'file', filename: 'invoice.pdf', mediaType: 'application/pdf', url: 'data:application/pdf;base64,AQID' };
const history = [{ role: 'user', parts: [file] }, { role: 'assistant', parts: [file] },
  { role: 'user', parts: [{ type: 'text', text: 'Read' }, file, { ...file, filename: 'other.pdf' }] }];
const settings = { enabled: true, execution: 'client', fields, referenceDate: '2024-02-29', reasoning: 'low', maxOutputTokens: 123 };

const read = { enabled: true, execution: 'client' };
const note = { type: 'file', filename: 'note.txt', mediaType: 'text/plain', url: 'data:text/plain;base64,cHJpdmF0ZQ==' };
const notes = [{ role: 'user', parts: [note, note] }, history[1]];

test('File read migrates legacy preferences, preserves explicit settings and uses non-callable hosted envelopes', async () => {
  for (const saved of [undefined, {}, { convertAttachmentsToText: false }, { fileRead: { type: 'file_read' } }])
    assert.equal(!!normalizeChatPreferences(saved).fileRead?.enabled, false);
  assert.deepEqual(normalizeChatPreferences({ convertAttachmentsToText: true }).fileRead, read);
  const server = { ...read, execution: 'hosted' };
  assert.deepEqual(fileReadSettings(agentFileRead(server)), server);
  const draft = { ...createAgentDraft(), name: 'Reader', description: 'Read files', instructions: 'Read',
    tools: [agentFileRead(server), agentExtraction(settings)] };
  assert.throws(() => saveAgentDraft(draft), /same execution/);
  draft.tools[0] = agentFileRead(read);
  assert.deepEqual(saveAgentDraft(draft).tools, draft.tools);
  assert.deepEqual(normalizeChatPreferences({ convertAttachmentsToText: true, fileRead: { ...server, enabled: false } }).fileRead,
    { ...server, enabled: false });
  const prepare = extractionTurn({ ...settings, execution: 'hosted' }, assert.fail, server);
  const prepared = await prepare(notes, 'fixture/chat', true);
  assert.equal(prepared.messages, notes);
  assert.equal(prepared.serverRead, true);
  assert.equal(prepared.server.type, 'extraction');
  assert.deepEqual(apiChatHostedMcp({ type: 'file_read' }).inputSchema.file_read, {});
  await assert.rejects(prepare(notes, 'fixture/chat', false), /Gateway/);
  await assert.rejects(extractionTurn(settings, assert.fail, server)(notes, 'fixture/chat', true), /same execution/);
});

test('File read only transforms outgoing user files and sends text to Extraction once per turn', async () => {
  const original = structuredClone(notes);
  assert.equal((await extractionTurn(undefined, assert.fail, { ...read, enabled: false })(notes, undefined, true)).messages, notes);
  const standalone = await extractionTurn(undefined, assert.fail, read)(notes, undefined, false);
  assert.match(standalone.messages[0].parts[0].text, /note.txt.*\nprivate/);
  assert.equal(standalone.messages[1], notes[1]);
  let count = 0;
  const prepare = extractionTurn(settings, async (_model, _fields, state) => {
    count++;
    assert.deepEqual(state, [{ type: 'text', text: 'private' }]);
    return { answers: { Total: { type: 'number', value: 7 } } };
  }, read);
  for (let i = 0; i < 2; i++) {
    const { messages } = await prepare(notes, 'fixture/chat', true);
    assert.deepEqual(messages[0].parts, Array(2).fill({ type: 'text', text: 'note.txt\n{"Total":7}' }));
  }
  assert.equal(count, 1);
  assert.deepEqual(notes, original);
});

test('standalone passes unsupported inputs and links through, never unreadable supported documents', async () => {
  const parts = [{ ...note, url: 'https://example.test/a.txt' }, { ...note, filename: 'a.bin', mediaType: 'application/octet-stream', url: 'data:application/octet-stream;base64,AQID' }];
  const standalone = extractionTurn(undefined, assert.fail, read);
  for (const part of parts) {
    const input = [{ role: 'user', parts: [part] }];
    assert.equal((await standalone(input, undefined, true)).messages[0].parts[0], part);
    await assert.rejects(extractionTurn(settings, assert.fail, read)(input, 'fixture/chat', true));
  }
  await assert.rejects(standalone([{ role: 'user', parts: [{ ...note, url: 'data:text/plain;base64,IA==' }] }], undefined, true), /complete document/);
  await assert.rejects(standalone([{ role: 'user', parts: [file] }], undefined, true));
  await assert.rejects(standalone(notes, undefined, true, AbortSignal.abort()), { name: 'AbortError' });
});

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
