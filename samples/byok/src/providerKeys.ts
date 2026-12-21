import type { CredentialRequest } from '@streaik/gateway';
import { activeKeyProviderId, validProviderSettings } from '@streaik/chat/credential-vault';
import type { ProviderKeys, ProviderSettings } from '@streaik/chat/credential-vault';
import directory from '../../../packages/chat/src/provider-directory.json' with { type: 'json' };

const profiles: readonly { id: string; headers?: Readonly<Record<string, string | undefined>> }[] = directory.providers;
const settingFields = new Map(profiles.filter(p => p.headers).map(p => [p.id, p.headers!]));
export const providerFields = (id: string) => settingFields.get(id) ?? {};
export const providerFieldNames = (id: string) => Object.keys(providerFields(id));
const providerReady = (id: string, settings: ProviderSettings) =>
  providerFieldNames(id).every(name => Object.hasOwn(settings[id] ?? {}, name) && !!settings[id]?.[name]);

// Keep the existing direct-to-provider credential scope independent of the picker.
export const directKeyProviderIds: readonly string[] = [
  'openai', 'anthropic', 'openrouter', 'deepseek', 'groq', 'together', 'cerebras',
  'google', 'spacexsi', 'assemblyai', 'gladia', 'deepgram',
];

export function catalogKeyProviders(catalog: readonly { id: string; name: string }[]) {
  const providers = new Map<string, string>();
  for (const { id, name } of catalog) {
    if (activeKeyProviderId(id) && !providers.has(id)) providers.set(id, name);
  }
  return providers;
}

export function providerHeaders(keys: ProviderKeys, request: CredentialRequest, enableKeylessEcho = false, settings: ProviderSettings = {}) {
  const headers = selectHeaders(keys, settings, id => request.kind === 'models' || request.provider === id);
  // Echo's public fixture opt-in is not a provider credential and is never persisted.
  if (enableKeylessEcho && request.kind === 'models' && request.resource === undefined) headers.set('X-Echo-Key', 'demo');
  return headers;
}

export function agentProviderHeaders(keys: ProviderKeys, modelIds: readonly string[], settings: ProviderSettings = {}) {
  const requested = new Set(modelIds.flatMap(id => id.includes('/') ? [id.slice(0, id.indexOf('/')).toLowerCase()] : []));
  return selectHeaders(keys, settings, id => requested.has(id));
}

export function agentKeyProviderIds(keys: ProviderKeys, settings: ProviderSettings = {}) {
  return Object.keys(keys).filter(id => activeKeyProviderId(id) && !!keys[id] && providerReady(id, settings)).sort();
}

function selectHeaders(keys: ProviderKeys, settings: ProviderSettings, include: (id: string) => boolean) {
  const headers = new Headers();
  for (const [id, key] of Object.entries(keys)) {
    if (!key || !activeKeyProviderId(id) || !include(id) || !providerReady(id, settings)) continue;
    const fields = Object.fromEntries(providerFieldNames(id).map(name => [name, settings[id]?.[name]]));
    if (!validProviderSettings(fields)) continue;
    headers.set(`X-${id}-Key`, key);
    for (const [name, value] of Object.entries(fields)) headers.set(`X-${id}-${name}`, value);
  }
  return headers;
}
