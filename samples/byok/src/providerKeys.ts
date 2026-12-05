import type { CredentialRequest } from '@streaik/gateway';

// Keep the existing direct-to-provider credential scope independent of the picker.
export const directKeyProviderIds: readonly string[] = [
  'openai', 'anthropic', 'openrouter', 'deepseek', 'groq', 'together', 'cerebras',
  'google', 'spacexsi', 'assemblyai', 'gladia', 'deepgram',
];
export type ProviderKeys = Partial<Record<string, string>>;

export function validProviderId(id: string) {
  return id.length > 0 && !/[^a-z0-9_-]/.test(id) && id !== 'echo';
}

export function activeKeyProviderId(id: string) {
  return validProviderId(id) && id !== 'xai' && id !== 'spacexai';
}

export function catalogKeyProviders(catalog: readonly { id: string; name: string }[]) {
  const providers = new Map<string, string>();
  for (const { id, name } of catalog) {
    if (activeKeyProviderId(id) && !providers.has(id)) providers.set(id, name);
  }
  return providers;
}

export function validProviderKey(value: string) {
  return value.length <= 4096 && /^[!-~]+$/.test(value);
}

export function providerHeaders(keys: ProviderKeys, request: CredentialRequest, enableKeylessEcho = false) {
  const headers = selectHeaders(keys, id => request.kind === 'models' || request.provider === id);
  // Echo's public fixture opt-in is not a provider credential and is never persisted.
  if (enableKeylessEcho && request.kind === 'models' && request.resource === undefined) headers.set('X-Echo-Key', 'demo');
  return headers;
}

export function agentProviderHeaders(keys: ProviderKeys, modelIds: readonly string[]) {
  const requested = new Set(modelIds.flatMap(id => id.includes('/') ? [id.slice(0, id.indexOf('/')).toLowerCase()] : []));
  return selectHeaders(keys, id => requested.has(id));
}

export function agentKeyProviderIds(keys: ProviderKeys) {
  return Object.keys(keys).filter(id => activeKeyProviderId(id) && !!keys[id]).sort();
}

function selectHeaders(keys: ProviderKeys, include: (id: string) => boolean) {
  const headers = new Headers();
  for (const [id, key] of Object.entries(keys)) {
    if (key && activeKeyProviderId(id) && include(id)) headers.set(`X-${id}-Key`, key);
  }
  return headers;
}
