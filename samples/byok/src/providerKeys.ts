import type { CredentialRequest } from '@streaik/gateway';
import { activeKeyProviderId } from '@streaik/chat/credential-vault';
import type { ProviderKeys } from '@streaik/chat/credential-vault';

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
