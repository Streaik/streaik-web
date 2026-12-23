import assert from 'node:assert/strict';
import { test } from 'node:test';
import { googleLiveTranscriptionMeter } from '../packages/chat/src/googleLiveTranscriptionPricing.ts';
import { mergeTranscriptionChunks } from '../packages/chat/src/splitTranscription.ts';
import { googleLiveTranscriptionSetup, liveTranscriptionProvider, readTranscript, supportsFileTranscription } from '../packages/gateway/src/transcriptions.ts';

const live = 'google/gemini-transcribe-live-1';
const rates = { input: 0.0000025, output: 0.000015 };
const usage = { promptTokenCount: 100, responseTokenCount: 10, totalTokenCount: 110,
  promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 100 }], responseTokensDetails: [{ modality: 'TEXT', tokenCount: 10 }] };

test('the new Google model uses the native microphone path, not file transcription', () => {
  assert.equal(liveTranscriptionProvider(live), 'google');
  assert.equal(supportsFileTranscription('/api/transcriptions', { type: 'transcription', tags: ['realtime'] }), true);
  assert.equal(supportsFileTranscription('/api/transcriptions', { type: 'transcription', tags: [] }), true);
  assert.equal(googleLiveTranscriptionSetup(live, { mode: 'SMART', sourceText: 'Initial text' }).inputAudioTranscription.sourceText, 'Initial text');
  assert.equal(googleLiveTranscriptionSetup(live, { sourceText: 'Initial text' }).inputAudioTranscription.sourceText, undefined);
});

test('Live pricing charges only the last complete usage per turn and omits partial or unknown usage', () => {
  const meter = googleLiveTranscriptionMeter(rates);
  meter.observe({ usageMetadata: { promptTokenCount: 100 } });
  assert.equal(meter.finish(), undefined);
  meter.observe({ usageMetadata: usage });
  meter.observe({ serverContent: { turnComplete: true }, usageMetadata: usage });
  assert.equal(meter.finish(), undefined);
  meter.end();
  meter.observe({ serverContent: { turnComplete: true }, usageMetadata: usage });
  assert.equal(meter.measurements().turns.length, 1);
  assert.equal(meter.finish(), undefined);
  meter.observe({ serverContent: { inputTranscription: { text: 'New turn with identical usage' } } });
  meter.observe({ serverContent: { turnComplete: true }, usageMetadata: usage });
  assert.equal(meter.measurements().turns.length, 2);
  assert.ok(Math.abs(meter.finish() - 0.0008) < 1e-12);
  meter.observe({ serverContent: { inputTranscription: { text: 'Unmetered tail' } } });
  assert.equal(meter.finish(), undefined);
  meter.observe({ serverContent: { turnComplete: true } });
  assert.equal(meter.finish(), undefined);
  const unknown = googleLiveTranscriptionMeter(rates);
  unknown.end();
  unknown.observe({ serverContent: { turnComplete: true }, usageMetadata: { ...usage, cachedContentTokenCount: 2 } });
  assert.equal(unknown.finish(), undefined);
});

test('batch usage preserves the gateway cost and native words, including across saved split transcripts', () => {
  const transcript = readTranscript({ text: 'Hello', providerMetadata: { gateway: { cost: 0.0002, currency: 'USD' }, google: { annotations: [
    { type: 'word_info', text: 'Hello', speaker: 'spk:0', start_offset: '0.1s', end_offset: '0.4s' },
  ] } } });
  assert.deepEqual(transcript.segments, [{ text: 'Hello', speaker: 'spk:0', startSecond: 0.1, endSecond: 0.4 }]);
  assert.deepEqual(JSON.parse(JSON.stringify(transcript)).providerMetadata.gateway, { cost: 0.0002 });
  const parts = [{ transcript, offset: 0, end: 1 }, { transcript, offset: 1, end: 2 }];
  assert.deepEqual(mergeTranscriptionChunks(parts).providerMetadata, { gateway: { cost: 0.0004 } });
  assert.equal(mergeTranscriptionChunks([...parts, { transcript: { text: 'X', segments: [] }, offset: 2, end: 3 }]).providerMetadata, undefined);
});
