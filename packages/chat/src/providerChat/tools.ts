import { activeChatProviders, chatProviderRequest, nativeObject } from './settings.ts';
import type { ChatModel } from '@streaik/gateway';
import type { NativeOptions, NativeValue, ProviderChatSettings } from './settings.ts';

function nativeToolLabel(value: NativeValue) {
  const tool = nativeObject(value);
  const keys = Object.keys(tool ?? {});
  const label = [value, tool?.name, nativeObject(tool?.function)?.name, tool?.server_label, tool?.type,
    keys.length === 1 ? keys[0] : undefined].find(item => typeof item === 'string' && item.trim());
  if (typeof label !== 'string') return;
  const words = label.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : undefined;
}

export function chatProviderTools(settings: ProviderChatSettings, models: readonly ChatModel[], allowClientSearch = false) {
  return [...activeChatProviders(models)].flatMap(([provider, models]) => {
    const tools = settings[provider]?.tools;
    if (!Array.isArray(tools)) return [];
    const active = new Set<number>();
    for (const { id } of models) chatProviderRequest(settings, id, allowClientSearch, index => active.add(index));
    return tools.flatMap((value: NativeValue, index) => active.has(index) && (nativeObject(value) || typeof value === 'string' && value.trim())
      ? [{ provider, index, value, label: nativeToolLabel(value) }] : []);
  });
}

export function removeNativeTool<Provider extends string>(settings: Readonly<Partial<Record<Provider, NativeOptions>>>,
  { provider, index, value }: { provider: Provider; index: number; value: NativeValue }) {
  const { tools, ...rest } = settings[provider] ?? {};
  if (!Array.isArray(tools) || tools[index] !== value) return settings;
  const next = tools.filter((_, current) => current !== index);
  const updated: Partial<Record<Provider, NativeOptions>> = { ...settings };
  if (next.length || Object.keys(rest).length) updated[provider] = next.length ? { ...rest, tools: next } : rest;
  else delete updated[provider];
  return updated;
}
