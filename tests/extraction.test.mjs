import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway } from '../packages/gateway/src/index.ts';
import { extractionFields } from '../packages/chat/src/extractionPlugin.ts';
import { activeChatTools, localPluginAvailability, runLocalTool } from '../packages/chat/src/localPlugins.ts';
import { chatMessages } from '../packages/chat/src/locales/chat.ts';

const tools = activeChatTools({ mode: 'gateway', endpoint: '/api/chat' }, ['extraction'], false, [], false, undefined,
  true, { files: true, extraction: true });
const args = { modelId: 'fixture/vendor/model', fileId: 'local-id', structureId: 'saved-id' };
const schema = { type: 'object', properties: { Name: { type: ['string', 'null'] }, amount: { type: 'number', multipleOf: .01 } } };
const answers = { Name: { type: 'text', value: null, guess: 'Ada' }, amount: { type: 'number', value: 42, confidence: 1 } };
const file = { id: args.fileId, name: 'receipt.txt', mediaType: 'text/plain', blob: new Blob(['Amount 42']) };

function context(extract, selected = file, saved = schema) {
  return {
    catalog: [], history: [], signal: new AbortController().signal,
    fileLibrary: { read: async id => id === selected.id ? selected : undefined },
    extraction: { structures: () => [{ id: args.structureId, format: { type: 'json_schema', schema: saved } }], extract },
  };
}

test('Extraction is a single local tool with only primitive arguments', () => {
  assert.deepEqual(tools.map(t => t.definition.name), ['extract_file']);
  assert.equal(tools[0].plugin.label, 'Extraction');
  assert.equal(chatMessages.Extraction[0], 'Extractie');
  const { properties, required, additionalProperties } = tools[0].definition.inputSchema;
  assert.deepEqual(required, ['modelId', 'structureId', 'fileId']);
  assert.deepEqual(Object.keys(properties), [...required, 'referenceDate', 'convertToText']);
  assert.deepEqual(Object.values(properties).map(p => p.type), ['string', 'string', 'string', 'string', 'boolean']);
  assert.equal(properties.convertToText.default, false);
  assert.equal(additionalProperties, false);
  assert.equal(localPluginAvailability('extraction', { files: false, extraction: true }), 'disabled');
});

test('Structure conversion preserves supported types and rejects constraints it cannot represent', () => {
  const fields = extractionFields({ type: 'object', additionalProperties: false, properties: {
    ...schema.properties, day: { anyOf: [{ type: 'null' }, { type: 'string', format: 'date' }] },
    time: { type: 'string', format: 'time' }, at: { type: 'string', format: 'date-time' },
    counts: { type: 'array', items: { type: 'integer' }, description: 'Quantities' },
    dates: { type: 'array', items: { type: 'string', format: 'date' } },
  } });
  assert.deepEqual(fields, { Name: { type: 'text' }, amount: { type: 'number', decimals: 2 }, day: { type: 'date' },
    time: { type: 'time' }, at: { type: 'datetime' }, counts: { type: 'list', items: 'number', integer: true, instructions: 'Quantities' },
    dates: { type: 'list', items: 'date' } });
  for (const bad of [{ type: 'object' }, { type: 'boolean' }, { type: ['number', 'string'] }, { type: 'number', minimum: 1 },
    { type: 'string', enum: ['a'] }, { type: 'array', items: { type: 'string', format: 'time' } }, { $ref: '#/$defs/foo' }])
    assert.throws(() => extractionFields({ type: 'object', properties: { bad } }), /properties\/bad/);
});

test('extract_file sends ordered inline bytes by default, or just converted text, and returns only flat values', async t => {
  const original = globalThis.FileReader;
  t.after(() => { if (original) globalThis.FileReader = original; else delete globalThis.FileReader; });
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
      this.onload();
    }
  };
  const calls = [];
  const gateway = createGateway(new URL('https://fixture.invalid/gateway/'), auth => {
    assert.deepEqual(auth, { kind: 'chat', provider: 'fixture' });
    return { 'X-Fixture-Key': 'secret' };
  }, async (url, init) => {
    assert.equal(String(url), 'https://fixture.invalid/gateway/api/extractions');
    assert.equal(new Headers(init.headers).get('X-Fixture-Key'), 'secret');
    calls.push(JSON.parse(init.body));
    return Response.json({ answers, warnings: [], response: { body: { private: true } } });
  });
  for (const options of [{}, { convertToText: true, referenceDate: '2024-02-29' }]) {
    const result = await runLocalTool(tools[0], { ...args, ...options }, context(gateway.extract));
    assert.deepEqual(result, { content: [], structuredContent: { Name: null, amount: 42 } });
  }
  const base = { model: args.modelId, fields: extractionFields(schema) };
  assert.deepEqual(calls, [{ ...base, state: [{ type: 'file', filename: file.name, mediaType: file.mediaType,
    data: { type: 'data', data: Buffer.from('Amount 42').toString('base64') } }] },
  { ...base, state: [{ type: 'text', text: 'Amount 42' }], referenceDate: '2024-02-29' }]);
});

test('refusal, missing answers, bad IDs, cancellation and conversion failures never return partial values or fall back', async () => {
  for (const reply of [{ ...answers, amount: { type: 'refusal' } }, { Name: answers.Name },
    { ...answers, amount: { type: 'number', value: { malformed: true } } }]) {
    const result = await runLocalTool(tools[0], { ...args, convertToText: true }, context(async () => ({ answers: reply })));
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
  }
  let calls = 0;
  const send = async () => { calls++; };
  for (const [options, ctx] of [
    [{ structureId: 'unknown' }, context(send)], [{ fileId: 'unknown' }, context(send)],
    [{ referenceDate: '2025-02-29' }, context(send)],
    [{}, context(send, file, { type: 'object', properties: { nested: { type: 'object' } } })],
    [{}, context(send, { id: args.fileId, url: 'https://fixture.invalid/remote' })],
    [{}, { ...context(send), signal: AbortSignal.abort() }],
    [{ convertToText: true }, context(send, { ...file, blob: new Blob([' ']) })],
  ]) assert.equal((await runLocalTool(tools[0], { ...args, ...options }, ctx)).isError, true);
  assert.equal(calls, 0);
});
