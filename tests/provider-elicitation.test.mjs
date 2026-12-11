import { test } from 'node:test';
import assert from 'node:assert/strict';
import { providerElicitationForm } from '../packages/chat/src/providerElicitation.ts';

const input = { mode: 'form', message: 'Choose', requestedSchema: {
  type: 'object', required: ['decision'], properties: {
    decision: { type: 'string', title: 'Decision', enum: ['approve', 'deny'] },
    count: { type: 'integer', minimum: 2, maximum: 3 },
    options: { type: 'array', items: { type: 'string', enum: ['one', 'two'] }, minItems: 1 },
  },
} };
const call = { type: 'dynamic-tool', toolName: 'ai_input_required', toolCallId: 'arbitrary', input };

test('provider elicitation uses the reserved name and preserves the MCP form schema', () => {
  assert.deepEqual(providerElicitationForm(call), input);
  assert.deepEqual(providerElicitationForm({ ...call, type: 'tool-ai_input_required', toolName: undefined }), input);
  assert.equal(providerElicitationForm({ ...call, toolName: 'ordinary_tool' }), undefined);
});

test('unsupported or malformed requests never become provider forms', () => {
  for (const invalid of [null, { ...input, mode: 'url' }, { ...input, message: '   ' },
    { ...input, requestedSchema: { ...input.requestedSchema, required: ['missing'] } },
    { ...input, requestedSchema: { type: 'object', properties: { nested: { type: 'object' } } } }]) {
    assert.equal(providerElicitationForm({ ...call, input: invalid }), undefined);
  }
});
