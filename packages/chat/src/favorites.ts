import type { CatalogModel } from '@streaik/gateway';

// The directory can contain several capabilities for the same provider-qualified model ID.
export function modelFavoriteKey({ id, type }: Pick<CatalogModel, 'id' | 'type'>) {
  return JSON.stringify([id, type ?? null]);
}

// Local IDs are profile-scoped; central IDs are also scoped to their gateway.
export function skillFavoriteKey(id: string, gatewayScope?: string) {
  return JSON.stringify([id, gatewayScope ?? null]);
}

export function favoriteProviderSkillIds(keys: ReadonlySet<string>, gatewayScope: string) {
  return [...keys].flatMap(key => {
    try {
      const value: unknown = JSON.parse(key);
      return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && value[1] === gatewayScope ? [value[0]] : [];
    } catch { return []; }
  });
}

export function normalizeFavoriteKeys(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((key): key is string => typeof key === 'string' && !!key.trim()))] : [];
}

export function toggleFavorite(keys: string[], key: string) {
  return keys.includes(key) ? keys.filter(value => value !== key) : [...keys, key];
}
