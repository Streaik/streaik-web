import { createContext, useContext, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { loadProviderOverrides, providerEnabled, saveProviderOverrides, setProviderEnabled } from './providerSelection';
import type { IsProviderEnabled, ProviderDefaults, ProviderType } from './providerSelection';

type Filters = { enabled: IsProviderEnabled; setEnabled: (type: ProviderType, id: string, checked: boolean) => void };
const FiltersContext = createContext<Filters>({ enabled: () => true, setEnabled: () => {} });

// Mount once per profile, above conversation and content storage remounts.
export function ProviderFilters({ scope, defaults, children }: { scope?: string; defaults?: ProviderDefaults; children: ReactNode }) {
  const [overrides, setOverrides] = useState(() => loadProviderOverrides(scope));
  const latest = useRef(overrides);
  const filters = useMemo<Filters>(() => ({
    enabled: (type, id) => providerEnabled(defaults, overrides, type, id),
    setEnabled(type, id, checked) {
      const next = setProviderEnabled(latest.current, type, id, checked);
      latest.current = next;
      setOverrides(next);
      saveProviderOverrides(scope, next);
    },
  }), [defaults, overrides, scope]);
  return <FiltersContext.Provider value={filters}>{children}</FiltersContext.Provider>;
}

export const useProviderFilters = () => useContext(FiltersContext);
