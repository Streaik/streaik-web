import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultAgentModelIds, resolveModelSelection, resolvePickerSelection } from '../packages/chat/src/modelSelection.ts';
import { requestContextText, withRequestContext } from '../packages/chat/src/chatContext.ts';

const models = ['first-in-catalog', 'alternate', 'preferred'].map(id => ({ id }));
const defaults = ['missing', 'preferred', 'alternate', 'preferred'];
const selectedIds = (ids, multiple = true, defaultIds = defaults) =>
  resolveModelSelection(models, ids, multiple, defaultIds).selected.map(({ id }) => id);

test('model defaults select only catalog matches in agent order', () => {
  assert.deepEqual(selectedIds(undefined), ['preferred', 'alternate']);
  assert.deepEqual(selectedIds(undefined, false), ['preferred']);
  assert.deepEqual(selectedIds(undefined, true, ['missing']), []);
  assert.deepEqual(resolveModelSelection(models, undefined, true).selected, []);
});

test('explicit picks, including clearing and a now-unavailable saved pick, do not fall back', () => {
  assert.deepEqual(selectedIds(['first-in-catalog']), ['first-in-catalog']);
  assert.deepEqual(selectedIds([]), []);
  assert.deepEqual(selectedIds(['missing']), []);
});

test('model pickers hide only the exact voice tag and fall back only when a choice was hidden', () => {
  const voice = { id: 'example/tagged', tags: ['voice', 'realtime'] };
  const base = { id: 'example/speech/voice-slug', tags: ['voiceover'] };
  const fallback = { id: 'example/default', tags: [] };
  const catalog = [voice, base, fallback];
  const defaults = [voice.id, fallback.id];
  assert.deepEqual(resolvePickerSelection(catalog, [voice.id], false, true, defaults), { models: catalog, selected: [voice] });
  const pick = (ids, multiple = true, defaultIds = defaults) => resolvePickerSelection(catalog, ids, multiple, false, defaultIds);
  assert.deepEqual(pick([voice.id, base.id]), { models: [base, fallback], selected: [base], replacementIds: [base.id] });
  assert.deepEqual(pick([voice.id], false), { models: [base, fallback], selected: [fallback], replacementIds: [fallback.id] });
  assert.deepEqual(pick([voice.id], true, [voice.id]), { models: [base, fallback], selected: [], replacementIds: [] });
  assert.deepEqual(pick(undefined).selected, [fallback]);
  assert.deepEqual(pick([]).selected, []);
  assert.deepEqual(pick(['missing']).selected, []);
  assert.deepEqual(catalog, [voice, base, fallback]);
});

test('app agent defaults use model or models without including a decision-only entry', () => {
  assert.deepEqual(defaultAgentModelIds(), []);
  assert.deepEqual(defaultAgentModelIds({ model: { id: 'preferred' } }), ['preferred']);
  assert.deepEqual(defaultAgentModelIds({ model: { id: 'ignored' }, models: [
    { id: 'router', type: 'decision' }, { id: 'preferred' }, { id: 'alternate' },
  ] }), ['preferred', 'alternate']);
});

test('chat agent instructions are a text block in system context, not a transcript message', () => {
  const messages = [{ id: 'opening', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }];
  const context = { chatInstructions: 'Keep it concise.\nUse examples.', user: { preferredLanguage: 'en', darkMode: false } };
  const text = requestContextText(context);
  assert.deepEqual(text, [JSON.stringify(context.user), context.chatInstructions]);
  assert.deepEqual(withRequestContext(messages, context), [
    { id: 'streaik-request-context', role: 'system', parts: text.map(text => ({ type: 'text', text })) }, ...messages,
  ]);
  assert.equal(messages.length, 1);
});
