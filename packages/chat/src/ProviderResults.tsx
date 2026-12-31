import { TabList, Tooltip, useThemeName } from '@streaik/themes';
import type { FeatureCollection } from 'geojson';
import { useId, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { ComposableMap, Geographies, Geography, Marker } from 'react-simple-maps/core';
import type { CatalogProvider } from './aiCatalog';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import world from './provider-world.json';

type MapProps = {
  providers: readonly CatalogProvider[];
  countryName: (code: string) => string;
  countries: readonly string[];
  onCountry: (code: string) => void;
};

export function ProviderResults({ children, onCountry, ...map }: MapProps & { children: ReactNode }) {
  const { t } = useAppTranslation();
  const id = useId();
  const [view, setView] = useState('cards');
  const label = t('Providers');
  const items = [
    { value: 'cards', title: t('Cards'), icon: <ChatIcon name="grid" /> },
    { value: 'map', title: t('Map'), icon: <ChatIcon name="website" /> },
  ].map(item => ({ ...item, label: '', ariaLabel: item.title, id: `${id}-${item.value}`, panelId: `${id}-panel` }));

  return <div className="provider-results">
    <TabList vertical className="provider-views" label={label} moreLabel={t('More tabs')} items={items} value={view} onValueChange={setView}
      fallback={<div className="provider-views" role="tablist" aria-label={label} aria-orientation="vertical">
        {items.map((item, index) => <Tooltip key={item.id} content={item.title} visualOnly side="right">
          <button type="button" className="chat-row-button" role="tab" id={item.id} aria-controls={item.panelId} aria-label={item.title}
            aria-selected={view === item.value} tabIndex={view === item.value ? 0 : -1} onClick={() => setView(item.value)}
            onKeyDown={event => {
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1
                : event.key === 'ArrowUp' || event.key === 'ArrowDown' ? 1 - index : -1;
              if (next < 0) return;
              event.preventDefault();
              setView(items[next].value);
              document.getElementById(items[next].id)?.focus();
            }}>{item.icon}</button>
        </Tooltip>)}
      </div>} />
    <div className="catalog-source-panel" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${view}`} tabIndex={0}>
      {view === 'cards' ? children : <ProviderMap {...map} onCountry={code => {
        onCountry(code);
        setView('cards');
        document.getElementById(items[0].id)?.focus();
      }} />}
    </div>
  </div>;
}

function ProviderMap({ providers, countryName, countries, onCountry }: MapProps) {
  const { t } = useAppTranslation();
  const nativeHints = useThemeName() === 'HTML';
  const [hint, setHint] = useState<{ code: string; left: number; top: number }>();
  const counts = new Map<string, number>();
  for (const { country } of providers) {
    if (country) counts.set(country, (counts.get(country) ?? 0) + 1);
  }
  // Log scaling keeps single-provider countries distinguishable from empty land.
  const maximum = Math.log1p(Math.max(1, ...counts.values()));
  const label = (code: string) => `${countryName(code)}: ${t('{{count, number}} providers', { count: counts.get(code) ?? 0 })}`;

  function showHint(code: string, shape: SVGElement, pointer?: PointerEvent<SVGElement>) {
    if (nativeHints) return;
    const map = shape.ownerSVGElement!.getBoundingClientRect();
    const bounds = shape.getBoundingClientRect();
    const x = pointer?.clientX ?? bounds.left + bounds.width / 2;
    const y = pointer?.clientY ?? bounds.top;
    setHint({ code, left: (x - map.left) / map.width * 100, top: (y - map.top) / map.height * 100 });
  }

  function appearance(code: string) {
    const count = counts.get(code) ?? 0;
    const title = label(code);
    const selectable = countries.includes(code);
    return {
      fill: count ? 'var(--focus)' : 'var(--foreground)',
      fillOpacity: count ? 0.32 + 0.68 * Math.log1p(count) / maximum : 0.13,
      'aria-label': title, role: selectable ? 'button' : 'img', tabIndex: selectable ? 0 : -1,
      children: nativeHints ? <title>{title}</title> : undefined,
      onPointerEnter: (event: PointerEvent<SVGElement>) => showHint(code, event.currentTarget, event),
      onPointerLeave: () => setHint(undefined),
      onFocus: (event: FocusEvent<SVGElement>) => {
        if (event.currentTarget.matches(':focus-visible')) showHint(code, event.currentTarget);
      },
      onBlur: () => setHint(undefined), onClick: selectable ? () => onCountry(code) : undefined,
      onKeyDown: (event: KeyboardEvent<SVGElement>) => {
        if (event.key === 'Escape') setHint(undefined);
        if (!selectable || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        onCountry(code);
      },
    };
  }

  return <div className="provider-map">
    <ComposableMap className="provider-world" width={1000} height={490} projection="geoEqualEarth" projectionConfig={{ scale: 183 }}
      aria-label={t('Map')} stroke="var(--background)" strokeWidth={0.65} strokeLinejoin="round">
      <Geographies geography={world.land as FeatureCollection}>
        {({ geographies }) => geographies.map(geo => <Geography key={geo.rsmKey} geography={geo} {...appearance(String(geo.id))} />)}
      </Geographies>
      {world.points.map(({ code, x, y }) => counts.has(code) && <Marker key={code} coordinates={[x, y]}>
        <circle r={3} {...appearance(code)} />
      </Marker>)}
    </ComposableMap>
    {hint && !nativeHints && <Tooltip key={hint.code} content={label(hint.code)} defaultOpen visualOnly>
      <span className="provider-hint" style={{ left: `${hint.left}%`, top: `${hint.top}%` }} />
    </Tooltip>}
  </div>;
}
