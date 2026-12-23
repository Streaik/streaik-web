import assert from 'node:assert/strict';
import { test } from 'node:test';
import { googleInteractionUsage, realtimeUsageMetadata } from '../packages/gateway/src/realtimeUsage.ts';
import { createVoiceProtocol } from '../packages/chat/src/voiceConversation.ts';
import { createSocketVoiceProtocol } from '../packages/chat/src/socketVoiceProtocol.ts';
import { buildUsageAnalytics } from '../packages/chat/src/usageAnalytics.ts';
import { conversationCost, messageTokens } from '../packages/chat/src/messageMetadata.ts';

const rates = { input: 0.000002, output: 0.000006, cacheRead: 0.0000005 };

function capture() {
  const rows = new Map();
  return { rows, events: {
    publish(row) { const previous = rows.get(row.id); rows.set(row.id, { ...row,
      parts: row.parts.length || !previous ? row.parts : previous.parts, metadata: { ...previous?.metadata, ...row.metadata } }); },
    tools() {}, delegate() {}, failure: assert.fail, closed() {},
  } };
}

test('Realtime counts billed incomplete responses and ASR items once, with cache and reasoning as subsets', () => {
  const { rows, events } = capture();
  const voice = createVoiceProtocol({ protocol: 'realtime', history: [], liveClient: false, transcription: true,
    exposeInput: true, toolNames: new Set(), events, model: 'openai/gpt-realtime', rates: () => rates,
    session: { audio: { input: { transcription: { model: 'gpt-transcribe' } } } } }, () => {}, () => {});
  const sample = { input_tokens: 8, output_tokens: 3, total_tokens: 11,
    input_token_details: { text_tokens: 8, cached_tokens: 6, cached_tokens_details: { text_tokens: 6 } },
    output_token_details: { text_tokens: 3, reasoning_tokens: 1 } };
  voice.receive({ type: 'response.output_text.delta', response_id: 'r', delta: 'Partial' });
  const response = { id: 'r', status: 'incomplete', usage: sample };
  voice.receive({ type: 'response.done', event_id: 'a', response });
  voice.receive({ type: 'response.done', event_id: 'b', response });
  const asr = { type: 'conversation.item.input_audio_transcription.completed', item_id: 'u', content_index: 0, transcript: 'Question', usage: { type: 'duration', seconds: 2.25 } };
  voice.receive(asr); voice.receive(asr); voice.receive({ ...asr, content_index: 1, usage: { seconds: 0 } });
  const measured = [...rows.values()].filter(row => row.metadata?.usage);
  assert.equal(measured.length, 3);
  assert.deepEqual(messageTokens(measured[0].metadata), { input: 8, output: 3, total: 11 });
  assert.equal(measured[0].parts[0].text, 'Partial');
  assert.equal(measured[0].metadata.providerMetadata.openai.usage.output_token_details.reasoning_tokens, 1);
  assert.ok(Math.abs(measured[0].metadata.providerMetadata.gateway.cost - 0.000025) < 1e-12);
  assert.deepEqual(measured.slice(1).map(row => [row.metadata.model, row.metadata.usage.durationInSeconds]), [
    ['openai/gpt-transcribe', 2.25], ['openai/gpt-transcribe', 0],
  ]);
});

test('GPT-Live replaces duration snapshots and counts nested Responses completions while closing', () => {
  const { rows, events } = capture();
  const voice = createVoiceProtocol({ protocol: 'live', model: 'openai/gpt-live-1.2', history: [], liveClient: false,
    transcription: false, exposeInput: true, toolNames: new Set(), events }, () => {}, () => {});
  for (const seconds of [12, 12, 20]) voice.receive({ type: 'session.usage.updated', usage: { seconds } });
  assert.equal(rows.size, 1);
  assert.equal([...rows.values()][0].metadata.providerMetadata.gateway, undefined);
  voice.close();
  const done = { type: 'response.completed', response: { id: 'backend', model: 'gpt-fixture', usage: { input_tokens: 8, output_tokens: 2, total_tokens: 10 } } };
  voice.receive({ type: 'response.event', event: done });
  voice.receive({ type: 'response.event', event: done });
  voice.receive({ type: 'session.closed', usage: { seconds: 90 } });
  assert.deepEqual([...rows.values()].map(({ metadata }) => [metadata.model, metadata.usage.durationInSeconds, metadata.usage.totalTokens]), [
    ['openai/gpt-live-1.2', 90, undefined], ['openai/gpt-fixture', undefined, 10],
  ]);
  assert.ok(Math.abs([...rows.values()][0].metadata.providerMetadata.gateway.cost - 0.075) < 1e-12);
});

test('Gemini WS publishes one set of metrics per reply, including identical successive counts, and uses existing totals', () => {
  const { rows, events } = capture();
  const voice = createSocketVoiceProtocol({ provider: 'google', history: [], toolNames: new Set() }, events,
    { send() {}, play() {}, interrupt() {}, ready() {} }, rates);
  const prompt = { promptTokenCount: 10, cachedContentTokenCount: 4, promptTokensDetails: [{ modality: 'TEXT', tokenCount: 10 }],
    cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 4 }] };
  for (const text of ['first', 'second']) {
    voice.receive({ serverContent: { outputTranscription: { text } } });
    voice.receive({ usageMetadata: prompt });
    const completed = { serverContent: { turnComplete: true }, usageMetadata: { responseTokenCount: 2, thoughtsTokenCount: 3,
      toolUsePromptTokenCount: 1, toolUsePromptTokensDetails: [{ modality: 'TEXT', tokenCount: 1 }],
      responseTokensDetails: [{ modality: 'TEXT', tokenCount: 2 }], totalTokenCount: 16 } };
    voice.receive(completed);
    voice.receive(completed);
    if (text === 'first') voice.receive({ usageMetadata: { promptTokenCount: 90, totalTokenCount: 90 } });
  }
  const messages = JSON.parse(JSON.stringify([...rows.values()].map(row => ({ ...row, metadata: { model: 'google/fixture', ...row.metadata } }))));
  assert.equal(messages.length, 3);
  const replies = messages.filter(row => row.parts.length);
  assert.deepEqual(replies.map(row => row.parts[0].text), ['first', 'second']);
  assert.deepEqual(replies.map(row => messageTokens(row.metadata)), Array(2).fill({ input: 11, output: 5, total: 16 }));
  assert.equal(messages[1].metadata.providerMetadata.google.usageFinal, false);
  assert.equal(messages[1].metadata.providerMetadata.google.usage.totalTokenCount, 90);
  const analytics = buildUsageAnalytics({ conversations: [{ id: 'conversation', messages }], providers: {} });
  assert.equal(analytics.tokenTotals.total, 32);
  assert.equal(analytics.totalCost, conversationCost(messages));
  assert.ok(Math.abs(analytics.totalCost - 0.000092) < 1e-12);
});

test('Gemini Interactions retains cumulative duration and separate step details without pricing or rebooking either', () => {
  const meter = googleInteractionUsage();
  meter.observe({ event_type: 'interaction.status_update', status: 'in_progress' });
  assert.equal(meter.metadata(), undefined);
  meter.observe({ event_type: 'interaction.status_update', event_id: 'seen', usage: { total_audio_seconds: 10, total_tokens: 20 } });
  meter.observe({ event_type: 'step.stop', index: 0, step_usage: { total_tokens: 7 }, usage: { total_tokens: 21 } });
  meter.observe({ event_type: 'interaction.status_update', event_id: 'seen', usage: { total_audio_seconds: 10, total_tokens: 20 } });
  assert.equal(meter.metadata().usage.totalTokens, 21);
  meter.observe({ event_type: 'interaction.completed', usage: { total_audio_seconds: 18, total_audio_video_seconds: 4, total_standby_seconds: 3,
    total_tokens: 31, total_thought_tokens: 7 } });
  const { providerMetadata, usage } = meter.metadata();
  assert.equal(usage.totalTokens, 31);
  assert.equal(usage.durationInSeconds, 25);
  assert.equal(providerMetadata.google.stepUsage[0].total_tokens, 7);
  assert.equal(providerMetadata.google.usageFinal, true);
  assert.equal(providerMetadata.gateway, undefined);
  const ambiguous = realtimeUsageMetadata('google', { promptTokenCount: 9, responseTokenCount: 2, totalTokenCount: 11 },
    { shape: 'google-live', scope: 'turn', rates });
  assert.equal(ambiguous.providerMetadata.gateway, undefined);
});

test('Gemini Interactions preserves duration-only usage without inventing tokens or a price', () => {
  const meter = googleInteractionUsage();
  meter.observe({ event_type: 'interaction.completed', usage: { total_audio_seconds: 12, total_standby_seconds: 0 } });
  const metadata = meter.metadata('google/gemini-live-1');
  assert.equal(metadata.usage.durationInSeconds, 12);
  assert.deepEqual(messageTokens(metadata), { input: undefined, output: undefined, total: undefined });
  assert.equal(metadata.providerMetadata.gateway, undefined);
});
