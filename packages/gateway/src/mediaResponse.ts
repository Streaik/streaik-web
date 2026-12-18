export function isMediaHeader(name: string) {
  return !/(?:authorization|(?:^|[-_])cookies?$|(?:^|[-_])(?:key|token|secret|credential|password)s?$)/i.test(name);
}

/** Keep the provider's recorded headers, never credentials echoed by an upstream. */
export function mediaResponseDetails<T extends Record<string, unknown>>(value: T): T {
  const headers = value.headers;
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return value;
  return { ...value, headers: Object.fromEntries(Object.entries(headers).filter(([name]) => isMediaHeader(name))) };
}
