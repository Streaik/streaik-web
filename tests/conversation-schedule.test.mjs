import assert from 'node:assert/strict';
import test from 'node:test';
import { occurrence } from '../packages/chat/src/conversationSchedule.ts';
import { ConversationRuns } from '../packages/chat/src/conversationRuns.ts';

test('stopping a pending claim and failing storage both release the turn without sending', async () => {
  const runs = new ConversationRuns();
  const runtime = { chat: { id: 'one', status: 'ready' } };
  const pending = Promise.withResolvers();
  const unexpected = () => assert.fail('Unexpected dispatch');
  const turn = runs.startScheduled(runtime, {}, {}, () => pending.promise, unexpected);
  assert.equal(runs.start(runtime, {}, {}), false);
  assert.equal(runs.stopClaim('one'), true);
  pending.resolve();
  await turn;
  assert.equal(runs.snapshot().size, 0);
  await assert.rejects(runs.startScheduled(runtime, {}, {}, async () => { throw new Error('conflict'); }, unexpected), /conflict/);
  assert.equal(runs.snapshot().size, 0);
});

test('one claim, catch-up without replay, anchored hourly and calendar repeats', () => {
  const now = Date.parse('2026-03-29T11:10Z');
  for (const [frequency, expected, next] of [
    ['Once', '2026-03-22T01:30Z'], ['Hourly', '2026-03-29T10:30Z', '2026-03-29T11:30Z'],
    ['Daily', '2026-03-29T01:30Z', '2026-03-30T00:30Z'], ['Weekly', '2026-03-29T01:30Z', '2026-04-05T00:30Z'],
  ]) {
    const rule = frequency + '|2026-03-22T02:30|Europe/Amsterdam';
    const due = occurrence(rule, undefined, now);
    assert.equal(due.at, Date.parse(expected));
    assert.equal(occurrence(rule, due.at, now)?.at, next && Date.parse(next));
  }
});

test('first occurrence of folded time, no local fallback on malformed rules', () => {
  const now = Date.parse('2026-10-25T01:05Z');
  assert.equal(occurrence('Daily|2026-10-24T02:30|Europe/Amsterdam', undefined, now).at, Date.parse('2026-10-25T00:30Z'));
  for (const rule of [null, 1, 'Once|2026-02-31T12:00|UTC', 'Daily|2026-01-01T10:00|Unknown']) assert.equal(occurrence(rule), undefined);
});
