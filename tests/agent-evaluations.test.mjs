import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentDraft, saveAgentDraft } from '../packages/chat/src/agentDraft.ts';
import { agentCheckResults, evaluateAgentReply, readAgentChecks, withAgentCheck } from '../packages/chat/src/agentEvaluations.ts';

const text = text => ({ type: 'text', text });
const user = (...parts) => ({ role: 'user', parts });
const assistant = (...parts) => ({ role: 'assistant', parts });
const tool = toolName => ({ type: 'dynamic-tool', toolName, toolCallId: toolName, state: 'output-available' });
const image = { type: 'file', mediaType: 'image/png', url: 'https://example.test/image.png' };

test('AI Happey evaluation config survives agent import and edits without changing unrelated fields', () => {
  const evaluations = { otherEvaluator: { future: true }, localEvaluator: { nonEmpty: { minLength: 3, future: 'keep' }, extra: null } };
  const imported = JSON.parse(JSON.stringify({ name: 'Portable', description: 'Short', instructions: 'Reply', evaluations }));
  const draft = createAgentDraft(imported);
  assert.deepEqual(saveAgentDraft(draft, imported).evaluations, evaluations);
  const updated = withAgentCheck(draft.evaluations, 'nonEmpty', { ...draft.evaluations.localEvaluator.nonEmpty, minLength: 5 });
  assert.deepEqual(saveAgentDraft({ ...draft, evaluations: updated }, imported).evaluations, {
    ...evaluations, localEvaluator: { ...evaluations.localEvaluator, nonEmpty: { minLength: 5, future: 'keep' } },
  });
  assert.deepEqual(withAgentCheck(updated, 'nonEmpty'), { otherEvaluator: { future: true }, localEvaluator: { extra: null } });
  assert.equal(withAgentCheck({ localEvaluator: { nonEmpty: {} } }, 'nonEmpty'), undefined);
});

test('matches the Framework checks for trimmed UTF-16 length, all keywords, casing and missing tools or image', () => {
  for (const [reply, minLength, caseSensitive, nonEmpty, keywordCheck] of [
    ['  TOKEN ready 😀  ', 14, false, true, true], ['  TOKEN ready 😀  ', 15, true, false, false],
    ['   ', 1, false, false, false], ['token', 1, false, true, false],
  ]) {
    const checks = readAgentChecks({ localEvaluator: { nonEmpty: { minLength }, keywordCheck: { keywords: ['token', 'ready', ' '], caseSensitive },
      toolCallsPresent: true, toolCalledCheck: { toolNames: ['lookup'] }, hasImageContent: true } });
    assert.deepEqual(evaluateAgentReply(checks, [user(text('token ready'), image), assistant(text(reply))]), {
      localEvaluator: { nonEmpty, keywordCheck, toolCallsPresent: false, toolCalledCheck: false, hasImageContent: false },
    });
  }
});

test('counts actual tools and images from the current assistant turn only, including continuation steps', () => {
  const conversation = [user(text('older')), assistant(tool('old_lookup')), user(text('latest')),
    assistant(tool('browser_lookup')), assistant(tool('ai_input_required'), image, text('done'))];
  const localEvaluator = { toolCallsPresent: true, toolCalledCheck: { toolNames: ['BROWSER_LOOKUP', 'old_lookup'], mode: 'Any' }, hasImageContent: true };
  const result = evaluateAgentReply(readAgentChecks({ localEvaluator }), conversation);
  assert.deepEqual(agentCheckResults(JSON.parse(JSON.stringify(result))), [
    { key: 'toolCallsPresent', passed: true }, { key: 'toolCalledCheck', passed: true }, { key: 'hasImageContent', passed: true },
  ]);
  localEvaluator.toolCalledCheck.mode = 'All';
  assert.equal(evaluateAgentReply(readAgentChecks({ localEvaluator }), conversation).localEvaluator.toolCalledCheck, false);
  assert.equal(evaluateAgentReply(readAgentChecks({ localEvaluator: { keywordCheck: { keywords: ['', ' '] }, toolCallsPresent: false } }), conversation), undefined);
});
