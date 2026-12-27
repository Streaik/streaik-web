import assert from 'node:assert/strict';
import test from 'node:test';
import { supportsChoiceDecision } from '../packages/chat/src/decisionCapabilities.ts';

test('DecisionsAPI Span-01 variants are predicate-only, but Span-02 supports Choice', () => {
  for (const variant of ['span-01', 'span-01-lite', 'span-01-lite:free']) {
    assert.equal(supportsChoiceDecision(`decisionsapi/respan/${variant}`), false);
  }
  assert.equal(supportsChoiceDecision('decisionsapi/respan/span-02'), true);
});
