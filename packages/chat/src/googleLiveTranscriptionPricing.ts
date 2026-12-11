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

export function googleLiveTranscriptionMeter(rates: Rates) {
  let usage: unknown, cost = 0, turns = 0, pending = false, complete = true;
  let ended = false, drained = false;
  return {
    end() { ended = true; },
    observe(event: Record<string, unknown>) {
      const content = object(event.serverContent);
      if (content.inputTranscription || content.interimInputTranscription) pending = true;
      if (event.usageMetadata != null) { pending = true; usage = event.usageMetadata; }
      if (content.turnComplete !== true) return;
      const meter = object(usage);
      const { promptTokenCount: input, responseTokenCount: output, totalTokenCount: total } = meter;
      if (!count(input) || !count(output) || !count(total) || total !== input + output
          || [meter.cachedContentTokenCount, meter.toolUsePromptTokenCount, meter.thoughtsTokenCount].some(n => n != null && n !== 0)
          || !matches(meter.promptTokensDetails, 'AUDIO', input) || !matches(meter.responseTokensDetails, 'TEXT', output)) complete = false;
      else { cost += input * rates.input + output * rates.output; turns++; }
      usage = undefined;
      pending = false;
      drained ||= ended;
    },
    // Audio after the last completed turn (including silence) may still be billable.
    finish() { return drained && complete && !pending && turns > 0 && Number.isFinite(cost) && cost >= 0 ? cost : undefined; },
  };
}
