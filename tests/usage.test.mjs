import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createCloudContentStorage } from '../packages/chat/src/cloudContentStorage.ts';
import { mediaUsageRecord, sumMediaUsage } from '../packages/chat/src/mediaUsage.ts';
import { buildUsageAnalytics } from '../packages/chat/src/usageAnalytics.ts';

const data = JSON.parse(readFileSync(new URL('./fixtures/usage.json', import.meta.url), 'utf8'));

test('usage uses the saved UI messages, not nested parts or unanswered chats, to calculate Agentic', () => {
  const before = JSON.stringify(data.conversations);
  const usage = buildUsageAnalytics({ conversations: data.conversations });
  assert.equal(usage.conversations, 4);
  assert.equal(usage.messages, 8);
  assert.equal(usage.agenticScore, 75);
  assert.equal(usage.dailyMessages.get('2026-12-10'), 1);
  assert.equal(usage.dailyMessages.get('2026-12-11'), 1);
  assert.equal(usage.totalCost, 0.125);
  assert.equal(usage.messagesWithCost, 2);
  assert.deepEqual(usage.tokenTotals, { input: 12, output: 8, total: 29, messagesWithUsage: 3 });
  assert.equal(usage.messageFacts.find(f => f.messageId === 'a1')?.ttft, 0);
  assert.equal(usage.toolStats.get('lookup')?.success, 1);
  assert.equal(usage.attachmentTypeCounts.get('image'), 1);
  assert.equal(usage.messagesWithStructuredOutput, 1);
  assert.equal(usage.agentStats.get('Researcher')?.count, 1);
  assert.equal(usage.modelStats.get('echo/example')?.count, 2);
  assert.equal(JSON.stringify(data.conversations), before);
  assert.equal(buildUsageAnalytics({ conversations: data.conversations.slice(2) }).agenticScore, undefined);
  const twoMessages = data.conversations[0].messages.slice(1);
  assert.equal(buildUsageAnalytics({ conversations: [data.conversations[0]] }).agenticScore, 100);
  assert.equal(buildUsageAnalytics({ conversations: [{ id: 'five-turns', messages: Array.from({ length: 5 }, () => twoMessages).flat() }] }).agenticScore, 20);
  assert.equal(buildUsageAnalytics({ conversations: [{ id: 'backwards', messages: twoMessages.toReversed() }] }).agenticScore, undefined);
});

test('media totals count standalone outputs without double-counting a reported batch or inferring missing prices', () => {
  const summaries = Object.fromEntries(Object.entries(data.media).map(([kind, records]) => [kind, sumMediaUsage(records.map(item => mediaUsageRecord(kind, item)))]));
  assert.deepEqual(summaries.images, { count: 4, priced: 3, cost: 0.75, completed: 0, pending: 0, failed: 0 });
  assert.equal(summaries.speech.cost, 0);
  assert.equal(summaries.transcriptions.cost, 0.125);
  assert.deepEqual(summaries.videos, { count: 3, priced: 0, completed: 1, pending: 1, failed: 1 });
});

test('cloud usage uses the same paginated reader, skips missing records, and does not decode media or update revision state', async () => {
  const collections = { conversations: data.conversations, ...data.media };
  const seen = [];
  const store = createCloudContentStorage({ base: new URL('https://content.example.test/'), headers: async () => ({}) }, async (url, init) => {
    assert.equal(init.method, 'GET');
    const [, , kind, id] = url.pathname.split('/');
    seen.push([kind, id]);
    const collection = collections[kind];
    if (id === 'gone') return new Response(null, { status: 404 });
    if (id) return Response.json(collection.find(item => item.id === id), { headers: { ETag: 'test-revision' } });
    if (!url.searchParams.has('cursor')) return Response.json({ items: [collection[0], { id: 'gone' }], nextCursor: 'next' });
    return Response.json({ items: collection }); // first id intentionally repeated
  });
  const signal = new AbortController().signal;
  const usage = buildUsageAnalytics({ conversations: await store.usageConversations(signal) });
  assert.equal(usage.agenticScore, 75);
  assert.equal(seen.filter(([kind, id]) => kind === 'conversations' && id === 'single').length, 1);
  const before = seen.length;
  await store.conversations.remove('single');
  assert.equal(seen.length, before);
  assert.equal((await store.usageMedia('speech', signal)).cost, 0);
  assert.equal((await store.usageMedia('transcriptions', signal)).cost, 0.125);
  assert.equal((await store.usageMedia('videos', signal)).completed, 1);
});
