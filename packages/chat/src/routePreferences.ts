export type RouteKind = 'direct' | 'gateway' | 'agents';
export type RouteOption = { id: RouteKind; url?: string; required?: boolean };
export type DisabledRoutes = readonly RouteKind[];

export function loadDisabledRoutes(key?: string): DisabledRoutes {
  if (key) try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Array.isArray(saved)) return saved.filter((id): id is RouteKind => id === 'direct' || id === 'gateway' || id === 'agents');
  } catch { /* Keep the defaults when storage is unavailable. */ }
  return [];
}

export function resolveRouteOptions(options: readonly RouteOption[], disabled: DisabledRoutes) {
  const primary = options.filter(({ id }) => id !== 'agents');
  if (!primary.length) return [];
  const enabled = options.filter(({ id, required }) => required || !disabled.includes(id));
  // A saved choice can become invalid if a deployment removes a route.
  const enabledPrimary = enabled.filter(({ id }) => id !== 'agents');
  if (!enabledPrimary.length) {
    const recovered = primary.find(({ id }) => id === 'gateway') ?? primary[0];
    enabled.push(recovered);
    enabledPrimary.push(recovered);
  }
  return options.map(option => ({ ...option, enabled: enabled.includes(option),
    locked: !!option.required || enabledPrimary.length === 1 && enabledPrimary[0] === option }));
}

export type ResolvedRouteOption = ReturnType<typeof resolveRouteOptions>[number];
