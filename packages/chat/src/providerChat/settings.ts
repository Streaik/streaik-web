import type { ChatModel } from '@streaik/gateway';
import { normalizeOpenAIOptions, openAIChatHeaders, openAIChatOptions, persistOpenAIOptions } from './openai/options.ts';
import { anthropicChatHeaders, anthropicChatOptions } from './anthropic/options.ts';
import { googleChatOptions } from './google/options.ts';

export type NativeValue = string | number | boolean | null | NativeOptions | readonly NativeValue[];
export type NativeOptions = { readonly [key: string]: NativeValue | undefined };

type ProviderAdapter = { label: string;
  options: (value: NativeOptions, modelId: string, allowClientSearch: boolean, onTool?: (index: number) => void) => NativeOptions;
  headers?: (value: NativeOptions, body: NativeOptions) => Record<string, string> | undefined;
  persist?: (value: NativeOptions) => NativeOptions };

export const supportsGptOssEffort = (id: string) => /(?:^|\/)gpt-oss-(?:20b|120b)(?:-|$)/i.test(id);
export const isGoogleAgentModel = (id: string) => /^google\/(?:agents\/|deep-research|antigravity|code-mender)/i.test(id);

function optionForModel(options: NativeOptions, key: string, supported: boolean): NativeOptions {
  if (supported || !(key in options)) return options;
  const { [key]: _unsupported, ...rest } = options;
  return rest;
}

// Keep provider-native field names and values here and in the forms. Restrictions
// apply both when editing and when a saved preference is replayed for another model.
export const chatProviders = {
  aderra: { label: 'Aderra', options: (value, id) => /^aderra\/(aderra-music(?:-|$)|lyria-3[.-]|ace-step-)/.test(id) ? value
    : Object.fromEntries(Object.entries(value).filter(([key]) => !['lyrics', 'style', 'instrumental', 'duration', 'extras'].includes(key))) },
  ditfa: { label: 'Ditfa', options: value => value },
  openrouter: { label: 'OpenRouter', options: value => value },
  speko: { label: 'Speko', options: value => value },
  openai: { label: 'OpenAI', options: ({ modalities, audio, ...value }, id, allowClientSearch, onTool) => id === 'openai/gpt-audio-1.5'
    ? { modalities, ...(Array.isArray(modalities) && modalities.includes('audio') && { audio }) }
    : openAIChatOptions(value, allowClientSearch, onTool),
    headers: (_value, body) => openAIChatHeaders(body), persist: persistOpenAIOptions },
  anthropic: { label: 'Anthropic', options: anthropicChatOptions, headers: anthropicChatHeaders },
  google: { label: 'Google', options: (value, id) => googleChatOptions(optionForModel(value, 'agent_config', isGoogleAgentModel(id))) },
  cerebras: { label: 'Cerebras', options: (value, id) => optionForModel(value, 'reasoning_effort', supportsGptOssEffort(id)) },
  together: { label: 'Together AI', options: (value, id) => optionForModel(value, 'reasoning_effort', supportsGptOssEffort(id)) },
} satisfies Record<string, ProviderAdapter>;

export type ChatProviderId = string;
export type ProviderChatSettings = Readonly<Partial<Record<ChatProviderId, NativeOptions>>>;

// Only scope the saved form. Explicit model metadata and raw request options stay native.
export function scopedChatPreferences(settings: ProviderChatSettings, models: readonly ChatModel[], route: string): ProviderChatSettings {
  if (!settings.perplexity) return settings;
  const targets = models.filter(model => model.provider === 'perplexity');
  if (route === '/api/chat' && targets.length && targets.every(model => model.tags?.includes('agent'))) return settings;
  const { perplexity: _, ...rest } = settings;
  return rest;
}

const adapterFor = (id: string): ProviderAdapter | undefined => Object.hasOwn(chatProviders, id) ? chatProviders[id as keyof typeof chatProviders] : undefined;
export const chatProviderLabel = (id: string) => adapterFor(id)?.label;
export function chatProviderForModel(modelId: string): ChatProviderId | undefined {
  const separator = modelId.indexOf('/');
  if (separator < 1 || separator === modelId.length - 1) return;
  const provider = modelId.slice(0, separator);
  if (/^[a-z0-9][a-z0-9_-]*$/.test(provider)) return provider;
}

export const nativeObject = (value: unknown): NativeOptions | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as NativeOptions : undefined;

export function normalizeProviderChatSettings(value: unknown): ProviderChatSettings {
  const settings: [string, NativeOptions][] = [];
  for (const [id, config] of Object.entries(nativeObject(value) ?? {})) {
    const options = nativeObject(config);
    if (!options) continue;
    const native = id === 'openai' ? normalizeOpenAIOptions(options) : options;
    // An empty document is an explicit override, not a missing provider preference.
    settings.push([id, native]);
  }
  return Object.fromEntries(settings);
}

export function persistentProviderChatSettings(value: unknown): ProviderChatSettings {
  const settings = normalizeProviderChatSettings(value);
  return Object.fromEntries(Object.entries(settings).map(([id, options]) => [id, options && (adapterFor(id)?.persist?.(options) ?? options)]));
}

export function activeChatProviders(models: readonly ChatModel[]) {
  const groups = new Map<ChatProviderId, ChatModel[]>();
  for (const model of models) {
    const { provider, id } = model;
    const supported = chatProviderForModel(id);
    if (!supported || supported !== provider) continue;
    const group = groups.get(supported);
    if (group) group.push(model);
    else groups.set(supported, [model]);
  }
  return groups;
}

export function chatProviderRequest(settings: ProviderChatSettings | undefined, modelId: string | undefined, allowClientSearch = false,
  onTool?: (index: number) => void, gateway = true): { providerMetadata: Partial<Record<ChatProviderId, NativeOptions>>; headers?: Record<string, string> } | undefined {
  if (!modelId) return;
  const provider = chatProviderForModel(modelId);
  if (!provider) return;
  const saved = (settings && Object.hasOwn(settings, provider) ? settings[provider] : undefined) ?? (provider === 'anthropic' || provider === 'openai' ? {} : undefined);
  if (!saved) return;
  if (gateway && provider === 'openai') {
    const agent = nativeObject(saved.agent);
    const environment = nativeObject(saved.environment);
    if (agent || /^openai\/agent\//.test(modelId) && environment)
      return { providerMetadata: { openai: { ...(agent && { agent }), ...(environment && { environment }) } }, headers: undefined };
  }
  const adapter = adapterFor(provider);
  const options = adapter?.options(saved, modelId, allowClientSearch, onTool) ?? saved;
  // Raw pass-through lists retain their source indexes. Adapters that transform
  // a list report the original index for each entry they forward.
  if (onTool && options.tools === saved.tools && Array.isArray(options.tools)) options.tools.forEach((_, index) => onTool(index));
  if (Object.values(options).some(value => value !== undefined)) return {
    providerMetadata: { [provider]: options }, headers: adapter?.headers?.(saved, options),
  };
}
