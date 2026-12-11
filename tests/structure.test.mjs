import assert from 'node:assert/strict';
import test from 'node:test';
import { validateStructure } from '../packages/chat/src/structureValidation.ts';
import { createStructureAgent, structureTools } from '../packages/chat/src/structurePlugin.ts';
import { structureRoleId } from '../packages/chat/src/structure.ts';
import { normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { chatLocation } from '../packages/chat/src/chatLocation.ts';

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

test('draft runs the assigned app agent and validates the result without persisting it', async () => {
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
  const [draft, validate] = structureTools;
  const structureAgent = createStructureAgent(request);
  const result = await draft.run({ prompt: 'Return an answer' }, { structureAgent });
  assert.deepEqual(result.format, format);
  assert.equal(drafts[0].chatId, structureRoleId);
  assert.equal(drafts[0].body.model, request.model);
  assert.match(drafts[0].messages[0].parts[0].text, /Fixture role instructions/);
  assert.deepEqual(await validate.run({ format: JSON.stringify(result.format) }, {}), { valid: true, errors: [] });
  assert.equal((await validate.run({ format: '{' }, {})).valid, false);
});

test('Structure reaches its own page and participates in existing pinning and preferences', () => {
  assert.deepEqual(chatLocation('/structure'), { kind: 'page', view: 'structure' });
  assert.deepEqual(normalizeChatPreferences().pinnedViews, []);
  const saved = normalizeChatPreferences({ pinnedViews: ['structure'], structureId: 'answer-id', reasoning: 'high' });
  assert.deepEqual(saved.pinnedViews, ['structure']);
  assert.equal(saved.structureId, 'answer-id');
  assert.equal(saved.reasoning, 'high');
});
