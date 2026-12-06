import { Button, TabList, Tooltip } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import type { CatalogModel } from '@streaik/gateway';
import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { directoryProviders, modelSearchDocument, providerCategories, providerName, providerSearchDocument } from './aiCatalog';
import { CatalogMark } from './CatalogMark';
import { CatalogSourceTabs } from './CatalogSourceTabs';
import { ChatIcon } from './ChatIcon';
import { modelLaunchHref } from './chatLocation';
import { FavoriteButton } from './FavoriteButton';
import { modelFavoriteKey } from './favorites';
import { browserNumberFormat, useAppTranslation } from './i18n';
import { useCatalogSearch } from './useCatalogSearch';

const pageSize = 48;
const number = browserNumberFormat();
const noModels: readonly CatalogModel[] = [];
const providerLinks = [
  ['homepage', 'website', 'Website'], ['docs', 'docs', 'Docs'], ['pricing', 'pricing', 'Pricing'],
  ['termsOfService', 'terms', 'Terms'], ['privacyPolicy', 'privacy', 'Privacy'], ['console', 'console', 'Console'],
] as const;
const otherType = ['Other', 'shapes'] as const;
const types = new Map<string, readonly [label: string, icon: IconName]>([
  ['language', ['Language', 'language']], ['image', ['Image', 'images']], ['decision', ['Decision', 'decision']],
  ['reranking', ['Reranking', 'ranking']], ['realtime', ['Realtime', 'realtime']], ['speech', ['Speech', 'mic']],
  ['transcription', ['Transcription', 'transcription']], ['video', ['Video', 'videos']], ['embedding', ['Embedding', 'embedding']],
  ['audio', ['Audio', 'audio']], ['moderation', ['Moderation', 'moderation']], ['other', otherType],
]);
const modelType = (model: CatalogModel) => model.type && types.has(model.type) ? model.type : 'other';
const sortedValues = (values: string[], label = (value: string) => value, language?: string) =>
  [...new Set(values.filter(Boolean))].sort((a, b) => label(a).localeCompare(label(b), language));
const regionOptions = sortedValues(directoryProviders.flatMap(p => p.regions ?? []));

function Search({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  const { t } = useAppTranslation();
  const id = useId();
  return <div className="catalog-field"><label htmlFor={id}>{label}</label>
    <input id={id} type="search" value={value} placeholder={t('Search...')} onChange={event => change(event.currentTarget.value)} />
  </div>;
}

function Filter({ label, all, value, options, change, display = (value: string) => value }: {
  label: string; all: string; value: string; options: string[]; change: (value: string) => void; display?: (value: string) => string;
}) {
  const id = useId();
  return <div className="catalog-field"><label htmlFor={id}>{label}</label>
    <select id={id} value={value} onChange={event => change(event.currentTarget.value)}>
      <option value="">{all}</option>
      {options.map(item => <option key={item} value={item}>{display(item)}</option>)}
    </select>
  </div>;
}

function CardGrid<T>({ items, render, empty }: { items: T[]; render: (item: T) => ReactNode; empty: string }) {
  const { t } = useAppTranslation();
  const [limit, setLimit] = useState(pageSize);
  return items.length ? <>
    <div className="catalog-grid">{items.slice(0, limit).map(render)}</div>
    {items.length > limit && <Button className="catalog-more" onClick={() => setLimit(n => n + pageSize)}>{t('Show more')}</Button>}
  </> : <p className="catalog-empty" role="status">{empty}</p>;
}

function TokenBadge({ icon, count, label }: { icon: IconName; count: number; label: string }) {
  return <Tooltip content={label} visualOnly><span className="catalog-token-badge" role="img" aria-label={label} tabIndex={0}>
    <ChatIcon name={icon} />{number.format(count)}
  </span></Tooltip>;
}

function ModelCard({ model, directChat, favoriteKey, favorite, onToggleFavorite }: {
  model: CatalogModel; directChat?: boolean; favoriteKey: string; favorite: boolean; onToggleFavorite: (key: string) => void;
}) {
  const { t } = useAppTranslation();
  const provider = providerName(model.provider);
  const [label, icon] = types.get(modelType(model)) ?? otherType;
  const href = directChat === false ? undefined : modelLaunchHref(model, directChat);
  const useLabel = t('Use {{model}}', { model: model.name });
  return <article className="catalog-card">
    <header className="catalog-card-title">
      <CatalogMark provider={model.provider} name={provider} />
      <div><h2>{model.name}</h2><p>{provider}</p></div>
    </header>
    <div className="catalog-id">{model.id}</div>
    {model.description && <p className="catalog-description">{model.description}</p>}
    <div className="catalog-badges">
      <span className="catalog-type-badge"><ChatIcon name={icon} />{t(label)}</span>
      {model.tags.map(tag => <span key={tag} data-realtime={tag === 'realtime' || undefined}>{tag === 'realtime' ? t('Realtime') : tag}</span>)}
      {model.contextWindow ? <TokenBadge icon="contextWindow" count={model.contextWindow}
        label={t('Context window: {{count, number}} tokens', { count: model.contextWindow })} /> : null}
      {model.maxTokens ? <TokenBadge icon="outputLimit" count={model.maxTokens}
        label={t('Maximum output: {{count, number}} tokens', { count: model.maxTokens })} /> : null}
    </div>
    <footer className="catalog-card-footer">
      {href && <Tooltip content={useLabel} visualOnly>
        <Link className="chat-row-button" to={href} aria-label={useLabel}><ChatIcon name="language" /></Link>
      </Tooltip>}
      <FavoriteButton item={{ key: favoriteKey, name: model.name }} pressed={favorite} onToggle={onToggleFavorite} />
    </footer>
  </article>;
}

export function ModelsView({ models, status, refresh, supportsDirect, favorites, onToggleFavorite }: {
  models?: CatalogModel[]; status?: string; refresh?: () => void; supportsDirect?: (model: CatalogModel) => boolean;
  favorites: ReadonlySet<string>; onToggleFavorite: (key: string) => void;
}) {
  const { t } = useAppTranslation();
  const [search, setSearch] = useState('');
  const [provider, setProvider] = useState('');
  const [tab, setTab] = useState('all');
  const id = useId();
  const { results, message: searchMessage } = useCatalogSearch(models ?? noModels, search, modelSearchDocument);
  const options = sortedValues((models ?? []).map(model => model.provider), providerName);
  const selectedProvider = options.includes(provider) ? provider : '';
  const matching = results.filter(model => !selectedProvider || model.provider === selectedProvider);
  const groups = new Map<string, CatalogModel[]>([['all', matching]]);
  for (const model of matching) {
    const type = modelType(model);
    const keys = type !== 'realtime' && model.tags.includes('realtime') ? [type, 'realtime'] : [type];
    for (const key of keys) {
      const group = groups.get(key);
      if (group) group.push(model);
      else groups.set(key, [model]);
    }
  }
  const available = new Set((models ?? []).map(modelType));
  // Keep the realtime tab discoverable even if the current provider has none.
  available.add('realtime');
  const tabs = [['all', ['All', 'grid']] as const, ...[...types].filter(([key]) => available.has(key))];
  const selected = tabs.some(([key]) => key === tab) ? tab : 'all';
  return <div className="catalog-content">
    <header className="catalog-overview-header"><h1>{t('Models')}</h1></header>
    {status && <p className="catalog-empty" role="status">{status}</p>}
    <div className="catalog-filters">
      <Search label={t('Search models')} value={search} change={setSearch} />
      <Filter label={t('Provider')} all={t('All providers')} value={selectedProvider} options={options} display={providerName} change={setProvider} />
      {refresh && <Tooltip content={t('Refresh models')} visualOnly>
        <Button className="catalog-refresh" type="button" variant="subtle" aria-label={t('Refresh models')} onClick={refresh}>
          <ChatIcon name="refresh" />
        </Button>
      </Tooltip>}
    </div>
    {models && <>
      <TabList className="catalog-tabs catalog-model-tabs" label={t('Model capabilities')} moreLabel={t('More tabs')}
        value={selected} onValueChange={setTab} items={tabs.map(([key, [label, icon]]) => ({
          value: key, id: `${id}-${key}`, panelId: `${id}-results`, icon: <ChatIcon name={icon} />,
          label: `${t(label)} (${number.format(groups.get(key)?.length ?? 0)})`,
        }))} />
      <section id={`${id}-results`} role="tabpanel" aria-labelledby={`${id}-${selected}`} tabIndex={0}>
        {searchMessage ? <p className="catalog-empty" role="status">{t(searchMessage)}</p> :
          <CardGrid key={JSON.stringify([selected, search.trim(), selectedProvider])} items={groups.get(selected) ?? []}
            render={model => {
              const key = modelFavoriteKey(model);
              return <ModelCard key={key} model={model} directChat={supportsDirect?.(model)}
                favoriteKey={key} favorite={favorites.has(key)} onToggleFavorite={onToggleFavorite} />;
            }}
            empty={t(models.length ? 'No models match these filters.' : 'The gateway did not return any models.')} />}
      </section>
    </>}
  </div>;
}

function publicLink(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Not an absolute URL. */ }
  return undefined;
}

export function ProvidersView({ models, status }: { models: readonly CatalogModel[]; status?: string }) {
  const { t, i18n } = useAppTranslation();
  const language = i18n.resolvedLanguage ?? 'en';
  const countryNames = new Intl.DisplayNames([language], { type: 'region' });
  const countryName = (code: string) => /^[A-Z]{2}$/.test(code) ? countryNames.of(code) ?? code : code;
  const countryOptions = sortedValues(directoryProviders.map(p => p.country ?? ''), countryName, language);
  const [search, setSearch] = useState('');
  const [country, setCountry] = useState('');
  const [region, setRegion] = useState('');
  const [tab, setTab] = useState<'all' | 'available'>('all');
  const { results, message: searchMessage } = useCatalogSearch(directoryProviders, search, providerSearchDocument);
  const available = tab === 'available' ? new Set(models.map(model => model.provider.toLowerCase())) : undefined;
  const filtered = results.filter(provider => (!available || available.has(provider.id))
    && (!country || provider.country === country) && (!region || provider.regions?.includes(region)));
  const message = (tab === 'available' && status) || (searchMessage && t(searchMessage));
  const empty = tab === 'available' && !search.trim() && !country && !region
    ? t('No providers have available models.') : t('No providers match these filters.');
  return <div className="catalog-content">
    <header className="catalog-overview-header"><h1>{t('Providers')}</h1></header>
    <div className="catalog-filters">
      <Search label={t('Search providers')} value={search} change={setSearch} />
      <Filter label={t('Country of origin')} all={t('All countries')} value={country} options={countryOptions} display={countryName} change={setCountry} />
      <Filter label={t('AI region')} all={t('All regions')} value={region} options={regionOptions} display={value => t(value)} change={setRegion} />
    </div>
    <CatalogSourceTabs label={t('Provider availability')} value={tab} onChange={setTab}
      tabs={[{ value: 'all', label: t('All') }, { value: 'available', label: t('Available') }]}>
      {message ? <p className="catalog-empty" role="status">{message}</p> :
        <CardGrid key={JSON.stringify([tab, search.trim(), country, region])} items={filtered} empty={empty} render={provider =>
          <article className="catalog-card" key={provider.id}>
            <div className="catalog-card-title"><CatalogMark provider={provider.id} name={provider.name} /><div>
              <h2>{provider.name}</h2>{provider.country && <p>{countryName(provider.country)}</p>}
            </div></div>
            {provider.description && <p className="catalog-description">{provider.description}</p>}
            <div className="catalog-badges">
              {provider.category && providerCategories.has(provider.category) && <span>{t(providerCategories.get(provider.category)!)}</span>}
              {provider.regions?.map(area => <Tooltip key={area} content={t('AI region')}><span>{t(area)}</span></Tooltip>)}
            </div>
            <div className="catalog-links">{providerLinks.map(([key, icon, label]) => {
              const href = publicLink(provider.urls?.[key]);
              const name = t('{{provider}} {{link}}', { provider: provider.name, link: t(label).toLocaleLowerCase(language) });
              return href && <Tooltip key={key} content={name}><a href={href} target="_blank" rel="noopener noreferrer" aria-label={name}><ChatIcon name={icon} /></a></Tooltip>;
            })}</div>
          </article>} />}
    </CatalogSourceTabs>
  </div>;
}
