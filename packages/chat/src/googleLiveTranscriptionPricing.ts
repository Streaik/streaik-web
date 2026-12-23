import { mergeRealtimeUsage, usageSnapshot } from '@streaik/gateway';

type Rates = { input: number; output: number };
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function matches(details: unknown, modality: string, total: number) {
  if (details == null) return true;
  if (!Array.isArray(details)) return false;
  let sum = 0;
  for (const entry of details) {
    const { tokenCount, modality: value } = object(entry);
    if (!count(tokenCount) || tokenCount > 0 && value !== modality) return false;
    sum += tokenCount;
  }
  return sum === total;
}

export function googleLiveTranscriptionMeter(rates?: Rates) {
  let usage: Record<string, unknown> | undefined, cost = 0, turns = 0, pending = false, complete = true;
  const measurements: Record<string, unknown>[] = [];
  let ended = false, drained = false;
  return {
    end() { ended = true; },
    observe(event: Record<string, unknown>) {
      const content = object(event.serverContent);
      if (content.inputTranscription || content.interimInputTranscription) pending = true;
      const sample = usageSnapshot(event.usageMetadata);
      const previous = measurements.at(-1);
      // Repeated snapshots at the boundary do not prove a separate transcription turn.
      if (content.turnComplete === true && !pending && sample && previous &&
          Object.entries(sample).every(([key, value]) => JSON.stringify(value) === JSON.stringify(previous[key]))) return;
      if (sample) { pending = true; usage = mergeRealtimeUsage(usage, sample); }
      if (content.turnComplete !== true) return;
      const measurement = usage;
      if (measurement) measurements.push(measurement);
      const meter = object(usage);
      const { promptTokenCount: input, responseTokenCount: output, totalTokenCount: total } = meter;
      if (!count(input) || !count(output) || !count(total) || total !== input + output
          || [meter.cachedContentTokenCount, meter.toolUsePromptTokenCount, meter.thoughtsTokenCount].some(n => n != null && n !== 0)
          || !matches(meter.promptTokensDetails, 'AUDIO', input) || !matches(meter.responseTokensDetails, 'TEXT', output)) complete = false;
      else if (rates) { cost += input * rates.input + output * rates.output; turns++; }
      usage = undefined;
      pending = false;
      drained ||= ended;
      return measurement;
    },
    measurements() { return { turns: measurements.slice(), ...(usage && { pendingUsage: usage }) }; },
    // Audio after the last completed turn (including silence) may still be billable.
    finish() { return drained && complete && !pending && turns > 0 && Number.isFinite(cost) && cost >= 0 ? cost : undefined; },
  };
}
