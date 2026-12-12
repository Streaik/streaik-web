import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { parseStructureFile, readStructureFile } from '../packages/chat/src/structureImport.ts';
import { validateStructure } from '../packages/chat/src/structureValidation.ts';
import { createStructureAgent } from '../packages/chat/src/structurePlugin.ts';
import { structurePluginId, structureRoleId } from '../packages/chat/src/structure.ts';
import { activeChatTools, runLocalTool } from '../packages/chat/src/localPlugins.ts';
import { normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { chatLocation } from '../packages/chat/src/chatLocation.ts';
import { withReplyMetadata } from '../packages/chat/src/messageMetadata.ts';

const format = { type: 'json_schema', name: 'answer', strict: true, description: 'An answer', schema: {
  type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false,
} };

test('validates and preserves the native format and nested schema keywords', () => {
  const schema = { ...format.schema, $schema: 'https://json-schema.org/draft/2020-12/schema',
    $defs: { answer: { type: 'string', minLength: 1 } }, properties: { answer: { $ref: '#/$defs/answer' } } };
  const input = { ...format, schema };
  assert.deepEqual(validateStructure(input), { valid: true, format: input });
  for (const invalid of [
    { ...format, name: 'illegal space' },
    { ...format, schema: { type: 'array' } },
    { ...format, schema: { ...schema, required: [] } },
    { ...format, schema: { ...schema, required: 'answer' } },
    { ...format, schema: { ...schema, properties: { answer: { $ref: 'https://example.test/schema' } } } },
  ]) assert.equal(validateStructure(invalid).valid, false);
});

test('Structure import detects API formats and preserves the schema and its metadata', () => {
  const filename = 'Output résumé.json';
  const schema = { ...format.schema, $defs: { answer: { type: 'string' } }, properties: { answer: { $ref: '#/$defs/answer' } } };
  const { type, ...metadata } = { ...format, schema };
  const completions = { type, json_schema: metadata };
  for (const input of [{ type, ...metadata }, { text: { verbosity: 'low', format: { type, ...metadata } } },
    completions, { response_format: completions }]) {
    assert.deepEqual(parseStructureFile(JSON.stringify(input), filename), { file: filename, format: { type, ...metadata } });
  }
  const messages = { type, schema };
  for (const input of [messages, { output_config: { effort: 'low', format: messages } }, { output_format: messages }, schema]) {
    assert.deepEqual(parseStructureFile(JSON.stringify(input), filename), { file: filename, format: { type, name: 'Output_resume', schema } });
  }
  assert.deepEqual(parseStructureFile(JSON.stringify({ name: 'Old label', json_schema: JSON.stringify(schema) }), filename),
    { file: filename, format: { type, name: 'Old_label', schema } });
  const nonStrict = { ...metadata, strict: false, schema: { type: 'object', properties: { optional: { type: 'string' } } } };
  assert.deepEqual(parseStructureFile(JSON.stringify({ type, json_schema: nonStrict }), filename),
    { file: filename, format: { type, ...nonStrict } });
});

test('Structure import rejects malformed, incompatible and invalid schemas without changing them', () => {
  for (const [input, reason] of [
    ['{', /Invalid JSON/],
    [{ response_format: { type: 'json_object' } }, /Expected a JSON Schema/],
    [{ ...format, schema: { type: 'array' } }, /root schema/],
    [{ ...format, schema: { ...format.schema, required: [] } }, /required must list every property/],
    [{ ...format, schema: { ...format.schema, $ref: 'https://example.test/schema' } }, /must be internal/],
  ]) {
    const result = parseStructureFile(typeof input === 'string' ? input : JSON.stringify(input), 'bad.json');
    assert.equal(result.file, 'bad.json');
    assert.match(result.reason, reason);
  }
});

test('Structure import reads AI Happey ZIP exports and isolates failed entries', async () => {
  for (const prefix of ['', 'structuredOutputs/']) {
    const zip = new ZipWriter(new BlobWriter());
    const options = { useWebWorkers: false };
    await zip.add(`${prefix}Meeting notes.json`, new TextReader(JSON.stringify(format.schema)), options);
    await zip.add(`${prefix}Invalid.json`, new TextReader('{'), options);
    await zip.add('agents/unrelated.json', new TextReader(JSON.stringify(format)), options);
    const file = new File([await zip.close()], 'aihappey-export.zip');
    assert.deepEqual(await readStructureFile(file, new AbortController().signal), [
      { file: `aihappey-export.zip/${prefix}Meeting notes.json`, format: { type: 'json_schema', name: 'Meeting_notes', schema: format.schema } },
      { file: `aihappey-export.zip/${prefix}Invalid.json`, reason: 'Invalid JSON.' },
    ]);
  }
});

test('the Structure editor can still draft with its assigned app agent', async () => {
  const drafts = [];
  const request = { model: 'openai/fixture', instructions: 'Fixture role instructions', context: {}, transport: {
    async sendMessages(input) {
      drafts.push(input);
      return new ReadableStream({ start(out) {
        out.enqueue({ type: 'text-delta', delta: JSON.stringify(format) });
        out.enqueue({ type: 'finish', finishReason: 'stop' });
        out.close();
} });
    },
  } };
  const structureAgent = createStructureAgent(request);
  const result = await structureAgent('draft', 'Return an answer', undefined, new AbortController().signal);
  assert.deepEqual(result.format, format);
  assert.equal(drafts[0].chatId, structureRoleId);
  assert.equal(drafts[0].body.model, request.model);
  assert.match(drafts[0].messages[0].parts[0].text, /Fixture role instructions/);
});

test('chat validates and directly saves a named schema object, never a draft or JSON string', async () => {
  const tools = activeChatTools({ mode: 'gateway', endpoint: '/api/chat' }, [structurePluginId], false, []);
  assert.deepEqual(tools.map(({ definition }) => definition.name), ['local_structure_create', 'local_structure_validate']);
  const [create, validate] = tools;
  assert.equal(create.definition.inputSchema.properties.schema.type, 'object');
  const { type: _, ...input } = format;
  const writes = [];
  const context = { catalog: [], history: [], async saveStructure(format) {
    writes.push(format);
    return { id: 'saved-id', format };
  } };
  assert.deepEqual((await runLocalTool(validate, input, context)).structuredContent, { valid: true, errors: [] });
  const invalid = { ...input, schema: { ...input.schema, required: [] } };
  assert.equal((await runLocalTool(validate, invalid, context)).structuredContent.valid, false);
  for (const rejected of [invalid, { ...input, schema: JSON.stringify(input.schema) }, { ...input, schema: [] }, { ...input, name: 'invalid name' }]) {
    assert.equal((await runLocalTool(create, rejected, context)).isError, true);
  }
  assert.equal((await runLocalTool(create, input, { catalog: [], history: [] })).isError, true);
  assert.equal((await runLocalTool(create, input, { ...context, signal: AbortSignal.abort() })).isError, true);
  assert.deepEqual(writes, []);
  assert.deepEqual((await runLocalTool(create, input, context)).structuredContent,
    { success: true, id: 'saved-id', name: input.name, description: input.description });
  assert.deepEqual(writes, [format]);
});

test('marks structured replies even on streams without a start frame and preserves raw text', async () => {
  const text = { type: 'text-delta', id: 'answer', delta: '{"answer":42}' };
  const finish = { type: 'finish', messageMetadata: { usage: { completionTokens: 5 } } };
  async function chunks(structuredOutput) {
    const stream = new ReadableStream({ start(out) {
      out.enqueue(text);
      out.enqueue(finish);
      out.close();
    } });
    return Array.fromAsync(withReplyMetadata(stream, 'openai/fixture', undefined, undefined, { structuredOutput }));
  }
  const [start, delta, end] = await chunks(true);
  assert.equal(start.messageMetadata.structuredOutput, true);
  assert.deepEqual(delta, text);
  assert.equal(end.messageMetadata.structuredOutput, true);
  assert.deepEqual(end.messageMetadata.usage, finish.messageMetadata.usage);
  assert.equal((await chunks(false))[0].messageMetadata.structuredOutput, undefined);
});

test('Structure reaches its own page and participates in existing pinning and preferences', () => {
  assert.deepEqual(chatLocation('/structure'), { kind: 'page', view: 'structure' });
  assert.deepEqual(normalizeChatPreferences().pinnedViews, []);
  const saved = normalizeChatPreferences({ pinnedViews: ['structure'], structureId: 'answer-id', reasoning: 'high' });
  assert.deepEqual(saved.pinnedViews, ['structure']);
  assert.equal(saved.structureId, 'answer-id');
  assert.equal(saved.reasoning, 'high');
});
