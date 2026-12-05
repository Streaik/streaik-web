export const providerTypes = ['language', 'realtime', 'image', 'video', 'speech', 'transcription', 'agent', 'skills'] as const;
export type ProviderType = typeof providerTypes[number];
export type MediaProviderType = Exclude<ProviderType, 'language' | 'realtime' | 'agent' | 'skills'>;
export type ProviderDefaults = Partial<Record<ProviderType, readonly string[]>>;
export type ProviderOverrides = Partial<Record<ProviderType, Readonly<Record<string, boolean>>>>;
export type IsProviderEnabled = (type: ProviderType, id: string) => boolean;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function parseProviderDefaults(json?: string): ProviderDefaults | undefined {
  if (!json?.trim()) return;
  try {
    const value = record(JSON.parse(json));
    return Object.fromEntries(providerTypes.flatMap(type => {
      const ids = value[type];
      return Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.trim())
        ? [[type, [...new Set(ids.map((id: string) => id.trim().toLowerCase()))]]] : [];
    }));
  } catch { return undefined; }
}

export function providerEnabled(defaults: ProviderDefaults | undefined, overrides: ProviderOverrides, type: ProviderType, id: string) {
  const choices = overrides[type];
  if (choices && Object.hasOwn(choices, id)) return choices[id];
  return defaults?.[type]?.includes(id) ?? true;
}

export function setProviderEnabled(overrides: ProviderOverrides, type: ProviderType, id: string, enabled: boolean): ProviderOverrides {
  return { ...overrides, [type]: { ...overrides[type], [id]: enabled } };
}

const preferenceKey = (scope: string) => `streaik.providers.v1:${scope}`;

export function loadProviderOverrides(scope?: string): ProviderOverrides {
  if (!scope) return {};
  try {
    const value = record(JSON.parse(localStorage.getItem(preferenceKey(scope)) ?? '{}'));
    return Object.fromEntries(providerTypes.flatMap(type => {
      const entries = Object.entries(record(value[type])).filter(([, checked]) => typeof checked === 'boolean');
      return entries.length ? [[type, Object.fromEntries(entries)]] : [];
    }));
  } catch { return {}; }
}

export function saveProviderOverrides(scope: string | undefined, overrides: ProviderOverrides) {
  if (scope) try { localStorage.setItem(preferenceKey(scope), JSON.stringify(overrides)); } catch { /* Retain the in-session value. */ }
}

export function remoteSkillProvider(id: string) {
  const slash = id.indexOf('/');
  return slash > 0 ? id.slice(0, slash) : undefined;
}

export function isRemoteSkillOff(enabled: IsProviderEnabled, id: string) {
  const provider = remoteSkillProvider(id);
  return provider !== undefined && !enabled('skills', provider);
}

// Keep selected rows visible so they can still be read and removed. Once removed, they are no longer choices.
export function visibleProviderChoices<T extends { id: string }>(choices: readonly T[], selectedIds: readonly string[], isOff: (choice: T) => boolean) {
  const selected = new Set(selectedIds);
  return choices.filter(choice => selected.has(choice.id) || !isOff(choice));
}
