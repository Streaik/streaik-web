import type { ChatMessageMetadata } from './index.ts';
import type { TokenRates } from './tokenPricing.ts';

type Wire = Record<string, unknown>;
export const usageObject = (value: unknown): Wire => value && typeof value === 'object' && !Array.isArray(value) ? value as Wire : {};
export const usageCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const seconds = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

// Copy usage only, not the surrounding event (which can include audio, prompts or tool outputs).
export function usageSnapshot(value: unknown): Wire | undefined {
  const native = usageObject(value);
  return Object.keys(native).length ? native : undefined;
}

export function realtimeTokenCost(input: number | undefined, output: number | undefined, cached: number | undefined, rates?: TokenRates) {
  if (!rates || input === undefined || output === undefined || cached === undefined || cached > input || (cached > 0 && rates.cacheRead === undefined)) return;
  const cost = (input - cached) * rates.input + cached * (rates.cacheRead ?? 0) + output * rates.output;
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

export function mergeRealtimeUsage(previous: Wire | undefined, next: Wire): Wire {
  // Snapshots may omit unrelated counters (notably duration during a token update).
  return { ...previous, ...Object.fromEntries(Object.entries(next).filter(([, value]) => value != null)) };
}

export function sumRealtimeUsage(samples: Iterable<NonNullable<ChatMessageMetadata['usage']> | undefined>) {
  const total: NonNullable<ChatMessageMetadata['usage']> = {};
  for (const sample of samples) {
    for (const key of ['promptTokens', 'completionTokens', 'totalTokens', 'durationInSeconds'] as const) {
      const count = sample?.[key];
      if (count != null) total[key] = (total[key] ?? 0) + count;
    }
  }
  return total;
}

/** Live Interactions reports interaction-wide usage, not transcript-level totals. */
export function googleInteractionUsage() {
  const seen = new Set<string>();
  const steps: Record<string, Wire> = {};
  let usage: Wire | undefined, confirmed = false;
  return {
    observe(raw: unknown) {
      const event = usageObject(raw), kind = event.event_type;
      const id = typeof event.event_id === 'string' ? event.event_id : undefined;
      if (id && seen.has(id)) return;
      const terminal = kind === 'interaction.completed' || kind === 'interaction.cancelled' || kind === 'interaction.canceled';
      const sample = usageSnapshot(kind === 'step.delta' ? usageObject(event.metadata).total_usage
        : terminal || kind === 'interaction.status_update' || kind === 'step.stop' ? event.usage : undefined);
      const index = usageCount(event.index);
      const step = kind === 'step.stop' && index !== undefined ? usageSnapshot(event.step_usage) : undefined;
      if (!sample && !step) return;
      if (id) seen.add(id);
      if (step) steps[String(index)] = step;
      if (sample) usage = mergeRealtimeUsage(usage, sample);
      confirmed ||= terminal && !!sample;
    },
    metadata(model?: string) {
      if (usage || Object.keys(steps).length) return realtimeUsageMetadata('google', usage ?? {}, {
        shape: 'google-interaction', scope: 'session', model, confirmed, steps });
    },
  };
}

export function realtimeUsageMetadata(provider: 'openai' | 'google', native: Wire, options: {
  shape: 'openai' | 'google-live' | 'google-interaction';
  model?: string; scope: 'response' | 'transcription' | 'turn' | 'session'; confirmed?: boolean;
  rates?: TokenRates; durationRate?: number; contextWindow?: Wire; steps?: Readonly<Record<string, Wire>>;
}): ChatMessageMetadata {
  const { shape, model, scope, confirmed, rates, durationRate, contextWindow, steps } = options;
  let promptTokens: number | undefined, completionTokens: number | undefined, totalTokens: number | undefined;
  let durationInSeconds: number | undefined;
  let cost: number | undefined;
  if (shape === 'openai') {
    promptTokens = usageCount(native.input_tokens);
    completionTokens = usageCount(native.output_tokens);
    totalTokens = usageCount(native.total_tokens);
    durationInSeconds = seconds(native.seconds);
    const input = usageObject(native.input_token_details ?? native.input_tokens_details);
    const output = usageObject(native.output_token_details ?? native.output_tokens_details);
    const textOnly = (details: Wire, total?: number) => total === 0 || usageCount(details.text_tokens) === total && total !== undefined &&
      ![details.audio_tokens, details.image_tokens, details.video_tokens].some(n => (usageCount(n) ?? 0) > 0);
    const responses = native.input_tokens_details != null && native.output_tokens_details != null;
    // Responses uses its catalog token rates; Realtime uses those rates only for a proven text-only breakdown.
    if (scope === 'response' && (responses || textOnly(input, promptTokens) && textOnly(output, completionTokens))) {
      cost = realtimeTokenCost(promptTokens, completionTokens, usageCount(input.cached_tokens), rates);
    } else if (durationInSeconds !== undefined && durationRate !== undefined) {
      cost = seconds(durationInSeconds * durationRate);
    }
  } else if (shape === 'google-live') {
    const prompt = usageCount(native.promptTokenCount), output = usageCount(native.responseTokenCount);
    const tools = usageCount(native.toolUsePromptTokenCount) ?? 0, thoughts = usageCount(native.thoughtsTokenCount) ?? 0;
    totalTokens = usageCount(native.totalTokenCount);
    // The SDK defines the additional tool and thinking counters as separate; retain the
    // reported total rather than synthesizing a conflicting total from a legacy payload.
    const additive = totalTokens === undefined || prompt !== undefined && output !== undefined && totalTokens === prompt + output + tools + thoughts;
    promptTokens = prompt === undefined ? undefined : prompt + (additive ? tools : 0);
    completionTokens = output === undefined ? undefined : output + (additive ? thoughts : 0);
    const textOnly = (details: unknown, total: number | undefined) => total === 0 || total !== undefined && Array.isArray(details) &&
      details.every(entry => usageObject(entry).modality === 'TEXT' && usageCount(usageObject(entry).tokenCount) !== undefined) &&
      details.reduce((sum, entry) => sum + (usageCount(usageObject(entry).tokenCount) ?? 0), 0) === total;
    if (scope === 'turn' && additive && textOnly(native.promptTokensDetails, prompt) && textOnly(native.responseTokensDetails, output) &&
        textOnly(native.toolUsePromptTokensDetails, tools))
      cost = realtimeTokenCost(promptTokens, completionTokens, usageCount(native.cachedContentTokenCount) ?? 0, rates);
  } else {
    promptTokens = usageCount(native.total_input_tokens);
    completionTokens = usageCount(native.total_output_tokens);
    totalTokens = usageCount(native.total_tokens);
    const durations = [native.total_audio_seconds, native.total_audio_video_seconds, native.total_standby_seconds].map(seconds);
    if (durations.some(n => n !== undefined)) durationInSeconds = durations.reduce<number>((sum, n) => sum + (n ?? 0), 0);
  }
  const usage = { promptTokens, completionTokens, totalTokens, durationInSeconds };
  return {
    ...(model && { model }),
    ...(Object.values(usage).some(n => n !== undefined) && { usage }),
    providerMetadata: {
      [provider]: { usage: native, usageScope: scope, ...(confirmed !== undefined && { usageFinal: confirmed }),
        ...(contextWindow && { context_window: contextWindow }), ...(steps && Object.keys(steps).length && { stepUsage: { ...steps } }) },
      ...(cost !== undefined && { gateway: { cost } }),
    },
  };
}
