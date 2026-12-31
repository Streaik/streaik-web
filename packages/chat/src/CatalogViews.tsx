import { Button, TabList, Tooltip } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import { isRealtimeOnlySpeechModel, isSpeechCatalogModel, modelCatalogRows } from '@streaik/gateway';
import type { CatalogModel, Gateway } from '@streaik/gateway';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { directoryProviders, modelSearchDocument, providerCategories, providerName, providerSearchDocument } from './aiCatalog';
import type { CatalogProvider } from './aiCatalog';
import { CatalogMark } from './CatalogMark';
import { CatalogDownload } from './CatalogDownload';
import { catalogCsv } from './portableData';
import { CatalogSourceTabs } from './CatalogSourceTabs';
import { ProviderResults } from './ProviderResults';
import { ChatIcon } from './ChatIcon';
import { modelLaunchHref } from './chatLocation';
import { DialogTabs } from './DialogTabs';
import type { DialogTab } from './DialogTabs';
import { FavoriteButton } from './FavoriteButton';
import { modelFavoriteKey } from './favorites';
import { browserNumberFormat, useAppTranslation } from './i18n';
import { defaultSpeechPreview } from './speechPreview';
import { defaultSpeechPreferences } from './speechPreferences';
import { useCatalogSearch } from './useCatalogSearch';
import { useSpeechPlayback } from './useMessageSpeech';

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
  ['reranking', ['Reranking', 'ranking']], ['realtime', ['Realtime', 'realtime']], ['speech', ['Speech_modelType', 'mic']],
  ['transcription', ['Transcription', 'transcription']], ['video', ['Video', 'videos']], ['embedding', ['Retrieval', 'embedding']],
  ['audio', ['Audio', 'audio']], ['moderation', ['Moderation', 'moderation']], ['other', otherType],
]);
const modelTagTabs = [
  ['agent', ['Agent', 'agents']], ['voice', ['Voice', 'audio']],
] as const;
const modelTagBadges = new Map<string, readonly [label: string, icon: IconName]>([
  ...modelTagTabs,
  ['realtime', ['Realtime', 'realtime']], ['video', ['Video', 'videos']], ['steering', ['Steering', 'route']],
]);
const modelType = (model: CatalogModel) => model.type && types.has(model.type) ? model.type : 'other';
function groupModelCapabilities(models: readonly CatalogModel[]) {
  const groups = new Map<string, CatalogModel[]>();
  for (const model of models) {
    const type = modelType(model);
    const keys = type !== 'realtime' && model.tags.includes('realtime') ? [type, 'realtime'] : [type];
    for (const key of keys) {
      const group = groups.get(key);
      if (group) group.push(model);
      else groups.set(key, [model]);
    }
  }
  return groups;
}
const sortedValues = (values: string[], label = (value: string) => value, language?: string) =>
  [...new Set(values.filter(Boolean))].sort((a, b) => label(a).localeCompare(label(b), language));
const worldRegion = ['World'] as const;
const providerRegions = ({ regions }: CatalogProvider) => regions?.length ? regions : worldRegion;
const regionOptions = sortedValues(directoryProviders.flatMap(providerRegions));

function Search({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  const { t } = useAppTranslation();
  return <div className="catalog-field catalog-search-field">
    <input aria-label={label} type="search" value={value} placeholder={t('Search...')} onChange={event => change(event.currentTarget.value)} />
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

function ModelCard({ model, actions, preview }: {
  model: CatalogModel; actions?: { directChat?: boolean; favoriteKey: string; favorite: boolean; onToggleFavorite: (key: string) => void };
  preview?: { active: boolean; busy: boolean; play?: () => void };
}) {
  const { t } = useAppTranslation();
  const provider = providerName(model.provider);
  const [label, icon] = types.get(modelType(model)) ?? otherType;
  const href = actions && actions.directChat !== false ? modelLaunchHref(model, actions.directChat) : undefined;
  const useLabel = t('Use {{model}}', { model: model.name });
  const previewLabel = t(preview?.active ? 'Stop preview of {{model}}' : 'Play preview of {{model}}', { model: model.name });
  return <article className="catalog-card">
    <header className="catalog-card-title">
      <CatalogMark provider={model.provider} name={provider} />
      <div><h2>{model.name}</h2><p>{provider}</p></div>
    </header>
    <div className="catalog-id">{model.id}</div>
    {model.description && <p className="catalog-description">{model.description}</p>}
    <div className="catalog-badges">
      <span className="catalog-type-badge"><ChatIcon name={icon} />{t(label)}</span>
      {model.tags.map(tag => {
        const badge = modelTagBadges.get(tag);
        return badge ? <span key={tag} className="catalog-type-badge"><ChatIcon name={badge[1]} />{t(badge[0])}</span>
          : <span key={tag}>{tag}</span>;
      })}
      {model.contextWindow ? <TokenBadge icon="contextWindow" count={model.contextWindow}
        label={t('Context window: {{count, number}} tokens', { count: model.contextWindow })} /> : null}
      {model.maxTokens ? <TokenBadge icon="outputLimit" count={model.maxTokens}
        label={t('Maximum output: {{count, number}} tokens', { count: model.maxTokens })} /> : null}
    </div>
    {actions && <footer className="catalog-card-footer">
      {href && <Tooltip content={useLabel} visualOnly>
        <Link className="chat-row-button" to={href} aria-label={useLabel}><ChatIcon name="language" /></Link>
      </Tooltip>}
      {preview && <Tooltip content={previewLabel} visualOnly>
        <Button className="chat-row-button" type="button" variant="subtle" aria-label={previewLabel}
          aria-busy={preview.busy || undefined} disabled={!preview.play} onClick={preview.play}>
          <ChatIcon name={preview.active ? 'stop' : 'play'} />
        </Button>
      </Tooltip>}
      <FavoriteButton item={{ key: actions.favoriteKey, name: model.name }} pressed={actions.favorite} onToggle={actions.onToggleFavorite} />
    </footer>}
  </article>;
}

export function ModelsView({ models, status, refresh, supportsDirect, favorites, onToggleFavorite, speechGateway, scope, speechPreviewText }: {
  models?: CatalogModel[]; status?: string; refresh?: () => void; supportsDirect?: (model: CatalogModel) => boolean;
  favorites: ReadonlySet<string>; onToggleFavorite: (key: string) => void;
  speechGateway?: Gateway; scope?: string; speechPreviewText?: string;
}) {
  const { t } = useAppTranslation();
  const speech = useSpeechPlayback(speechGateway, scope, 'Could not play this speech preview.');
  const [search, setSearch] = useState('');
  const [provider, setProvider] = useState('');
  const [tab, setTab] = useState('all');
  const id = useId();
  const { results, message: searchMessage } = useCatalogSearch(models ?? noModels, search, modelSearchDocument);
  const rows = modelCatalogRows(models ?? noModels);
  const options = sortedValues((models ?? []).map(model => model.provider), providerName);
  const selectedProvider = options.includes(provider) ? provider : '';
  const matching = results.filter(model => !selectedProvider || model.provider === selectedProvider);
  const groups = groupModelCapabilities(matching);
  groups.set('all', matching);
  groups.set('agent', matching.filter(model => model.tags.includes('agent')));
  groups.set('voice', matching.filter(model => model.type === 'speech' && model.tags.includes('voice')));
  const available = new Set((models ?? []).map(modelType));
  // Keep the realtime tab discoverable even if the current provider has none.
  available.add('realtime');
  const tabs = [['all', ['All', 'grid']] as const, ...modelTagTabs, ...[...types].filter(([key]) => available.has(key))];
  const selected = tabs.some(([key]) => key === tab) ? tab : 'all';
  return <div className="catalog-content">
    <header className="catalog-overview-header"><h1>{t('Models')}</h1></header>
    {status && <p className="catalog-empty" role="status">{status}</p>}
    {speech.state?.phase === 'error' && <p className="chat-attachment-notice" role="alert">{t(speech.state.message)}</p>}
    <div className="catalog-filters">
      <Search label={t('Search models')} value={search} change={setSearch} />
      <Filter label={t('Provider')} all={t('All providers')} value={selectedProvider} options={options} display={providerName} change={setProvider} />
      {refresh && <Tooltip content={t('Refresh models')} visualOnly>
        <Button className="catalog-refresh" type="button" variant="subtle" aria-label={t('Refresh models')} onClick={refresh}>
          <ChatIcon name="refresh" />
        </Button>
      </Tooltip>}
      <CatalogDownload filename="models.csv" disabled={!rows.length} build={() => catalogCsv(rows)} />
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
              const phase = speech.state?.id === key ? speech.state.phase : undefined;
              const preview = isSpeechCatalogModel(model) && model.tags.includes('voice') ? {
                active: phase === 'playing' || phase === 'generating', busy: phase === 'generating',
                // Let the catalog ID select the voice; synthesis preferences apply to the Speech workspace.
                play: speechGateway && (() => void speech.toggle(key, model, isRealtimeOnlySpeechModel(model.id) ? 'websocket' : '/api/speech',
                  speechPreviewText?.trim() || t(defaultSpeechPreview), defaultSpeechPreferences)),
              } : undefined;
              return <ModelCard key={key} model={model} actions={{ directChat: supportsDirect?.(model),
                favoriteKey: key, favorite: favorites.has(key), onToggleFavorite }} preview={preview} />;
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

function ProviderBadges({ provider }: { provider: CatalogProvider }) {
  const { t } = useAppTranslation();
  const category = providerCategories.get(provider.category ?? '');
  return <div className="catalog-badges">
    {category && <span className="catalog-type-badge"><ChatIcon name={category.icon} />{t(category.label, { context: 'providerCategory' })}</span>}
    {providerRegions(provider).map(area => <Tooltip key={area} content={t('AI region')}>
      <span className="catalog-region-badge"><ChatIcon name="website" />{t(area)}</span>
    </Tooltip>)}
  </div>;
}

function ProviderLinks({ provider }: { provider: CatalogProvider }) {
  const { t } = useAppTranslation();
  return providerLinks.map(([key, icon, label]) => {
    const href = publicLink(provider.urls?.[key]);
    const name = t(label);
    return href && <Tooltip key={key} content={name} visualOnly><a href={href} target="_blank" rel="noopener noreferrer" aria-label={name}><ChatIcon name={icon} /></a></Tooltip>;
  });
}

function ProviderDetailsDialog({ provider, country, models, status, onClose }: {
  provider: CatalogProvider; country?: string; models: readonly CatalogModel[]; status?: string; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState('general');
  const groups = groupModelCapabilities(models.filter(model => model.provider.toLowerCase() === provider.id));
  const tabs: DialogTab<string>[] = [['general', t('General')]];
  for (const [key, [label, icon]] of types) {
    const group = groups.get(key);
    if (group?.length) tabs.push([key, `${t(label)} (${number.format(group.length)})`, icon]);
  }
  const active = groups.has(tab) ? tab : 'general';
  useLayoutEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);

  return <dialog ref={dialog} className="chat-settings provider-details-dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
    <header className="chat-settings-header">
      <div className="catalog-card-title"><CatalogMark provider={provider.id} name={provider.name} /><h2 id={`${id}-title`}>{provider.name}</h2></div>
      <Button type="button" variant="subtle" className="chat-close" aria-label={t('Close')} onClick={() => dialog.current?.close()}>
        <ChatIcon name="close" />
      </Button>
    </header>
    <DialogTabs id={id} label={t('Provider details')} tabs={tabs} value={active} onChange={setTab} className="catalog-tabs" />
    {tabs.map(([key]) => <section key={key} className="provider-details-panel" id={`${id}-${key}-panel`}
      role="tabpanel" aria-labelledby={`${id}-${key}-tab`} tabIndex={0} hidden={active !== key}>
      {active === key && (key === 'general' ? <div className="provider-details-general">
        <div className="catalog-id">{provider.id}</div>
        {provider.description && <p>{provider.description}</p>}
        {country && <p>{t('Country of origin')}: {country}</p>}
        <ProviderBadges provider={provider} />
        <div className="catalog-links"><ProviderLinks provider={provider} /></div>
        {!groups.size && <p className="catalog-empty" role="status">{status || t('No models available for this provider.')}</p>}
      </div> : <CardGrid items={groups.get(key) ?? []} render={model => <ModelCard key={modelFavoriteKey(model)} model={model} />}
        empty={t('No models available for this provider.')} />)}
    </section>)}
  </dialog>;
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
  const [tab, setTab] = useState('all');
  const [details, setDetails] = useState<CatalogProvider>();
  const { results, message: searchMessage } = useCatalogSearch(directoryProviders, search, providerSearchDocument);
  const availableIds = new Set(models.map(model => model.provider.toLowerCase()));
  const matching = results.filter(provider => (!country || provider.country === country) && (!region || providerRegions(provider).includes(region)));
  const enabled = matching.filter(provider => availableIds.has(provider.id));
  const byCategory = new Map<string, CatalogProvider[]>();
  for (const provider of matching) {
    const category = provider.category;
    if (!category || !providerCategories.has(category)) continue;
    const group = byCategory.get(category);
    if (group) group.push(provider);
    else byCategory.set(category, [provider]);
  }
  const countedLabel = (label: string, count: number) => `${label} (${number.format(count)})`;
  const tabs = [
    { value: 'all', label: countedLabel(t('All'), matching.length) },
    { value: 'available', label: countedLabel(t('Enabled'), enabled.length) },
    ...Array.from(providerCategories, ([value, { label, icon }]) => ({
      value, icon, label: countedLabel(t(label, { context: 'providerCategory' }), byCategory.get(value)?.length ?? 0),
    })),
  ];
  const visible = tab === 'all' ? matching : tab === 'available' ? enabled : byCategory.get(tab) ?? [];
  const message = (tab === 'available' && status) || (searchMessage && t(searchMessage));
  const empty = tab === 'available' && !search.trim() && !country && !region
    ? t('No providers have available models.') : t('No providers match these filters.');
  return <div className="catalog-content">
    <header className="catalog-overview-header"><h1>{t('Providers')}</h1></header>
    <div className="catalog-filters">
      <Search label={t('Search providers')} value={search} change={setSearch} />
      <Filter label={t('Country of origin')} all={t('All countries')} value={country} options={countryOptions} display={countryName} change={setCountry} />
      <Filter label={t('AI region')} all={t('All regions')} value={region} options={regionOptions} display={value => t(value)} change={setRegion} />
      <CatalogDownload filename="providers.csv" build={() => catalogCsv(directoryProviders)} />
    </div>
    <CatalogSourceTabs label={t('Provider availability')} value={tab} onChange={setTab} tabs={tabs}>
      <ProviderResults providers={visible} countryName={countryName} countries={countryOptions} onCountry={setCountry}>
      {message ? <p className="catalog-empty" role="status">{message}</p> :
        <CardGrid key={JSON.stringify([tab, search.trim(), country, region])} items={visible} empty={empty} render={provider =>
          <article className="catalog-card" key={provider.id}>
            <div className="catalog-card-title"><CatalogMark provider={provider.id} name={provider.name} /><div>
              <h2>{provider.name}</h2>{provider.country && <p>{countryName(provider.country)}</p>}
            </div></div>
            {provider.description && <p className="catalog-description">{provider.description}</p>}
            <ProviderBadges provider={provider} />
            <div className="catalog-links">
              <Tooltip content={t('Details')} visualOnly>
                <button type="button" className="chat-row-button" aria-label={t('Details: {{provider}}', { provider: provider.name })}
                  aria-haspopup="dialog" onClick={() => setDetails(provider)}><ChatIcon name="info" /></button>
              </Tooltip>
              <ProviderLinks provider={provider} />
            </div>
          </article>} />}
      </ProviderResults>
    </CatalogSourceTabs>
    {details && <ProviderDetailsDialog key={details.id} provider={details} country={details.country && countryName(details.country)}
      models={models} status={status} onClose={() => setDetails(undefined)} />}
  </div>;
}
