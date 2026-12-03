import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Tooltip, useColorScheme } from '@streaik/themes';
import type { CatalogModel, Gateway, HostedAgent } from '@streaik/gateway';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AgentEditor, ConfirmAgentChange } from './AgentEditor';
import { remoteAgentKey } from './agentCatalog';
import type { AgentEntry } from './agentCatalog';
import { primaryAgentModel } from './agentDefinition';
import type { AgentDefinition } from './agentDefinition';
import { agentIconSources } from './agentDraft';
import { importAgentFile } from './agentFileImport';
import { useAgents } from './AgentsProvider';
import { CatalogMark } from './CatalogMark';
import { CatalogSourceTabs } from './CatalogSourceTabs';
import { ChatIcon } from './ChatIcon';
import { FavoriteButton } from './FavoriteButton';
import { useAppTranslation } from './i18n';
import type { AgentDirectoryStatus } from './useAgentChat';
import { useCatalogSearch } from './useCatalogSearch';

type Action = { kind: 'create'; seed?: AgentDefinition } | { kind: 'edit' | 'remove'; entry: AgentEntry };

const noAgents: readonly AgentEntry[] = [];
type CatalogAgent = AgentEntry | (HostedAgent & { key: string; source: 'remote' });
type SourceTab = 'all' | 'favorites' | 'local' | 'central';

function agentSearchDocument(entry: CatalogAgent) {
  if (entry.source === 'remote') return { title: entry.name, text: [entry.description, entry.id, entry.owned_by, ...(entry.tags ?? [])].join('\n') };
  const { definition } = entry;
  return { title: definition.name, text: [definition.description, definition.model?.id,
    ...(definition.models?.map(({ id }) => id) ?? []), ...(definition.tags ?? [])].join('\n') };
}

function AgentCardMenu({ entry, container, onAction }: {
  entry: AgentEntry; container: HTMLDivElement | null; onAction: (action: Action, opener: HTMLElement) => void;
}) {
  const { t } = useAppTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef<Action | undefined>(undefined);
  const { definition, source } = entry;
  return <div className="agent-card-actions">
    <Menu.Root modal={false}>
      <Tooltip content={t('More actions')}><Menu.Trigger ref={trigger} type="button" className="chat-row-button"
        aria-label={t('More actions for {{title}}', { title: definition.name })}><ChatIcon name="moreVertical" /></Menu.Trigger></Tooltip>
      {container && <Menu.Portal container={container}>
        <Menu.Content className="chat-menu" align="end" sideOffset={4} collisionPadding={8} hideWhenDetached
          onCloseAutoFocus={(event) => {
            const action = pending.current;
            const button = trigger.current;
            if (!action || !button) return;
            pending.current = undefined;
            event.preventDefault();
            // Let the menu finish closing before the native dialog takes focus.
            button.focus();
            onAction(action, button);
          }}>
          {source === 'sample' && <Menu.Item className="chat-menu-item" onSelect={() => {
            pending.current = { kind: 'create', seed: { ...definition, name: t('{{name}} copy', { name: definition.name }) } };
          }}><ChatIcon name="copy" /> {t('Duplicate')}</Menu.Item>}
          {(source === 'local' || entry.overridden) && <Menu.Item className="chat-menu-item" data-danger={source === 'local' || undefined}
            onSelect={() => { pending.current = { kind: 'remove', entry }; }}>
            <ChatIcon name={source === 'local' ? 'trash' : 'back'} /> {t(source === 'local' ? 'Delete' : 'Reset to sample default')}
          </Menu.Item>}
        </Menu.Content>
      </Menu.Portal>}
    </Menu.Root>
  </div>;
}

import type { McpServers } from './useMcpServers';
import type { McpOptions } from './mcp';
import type { LocalSkills } from './useLocalSkills';
import type { RemoteSkills } from './useRemoteSkills';

export function AgentsView({ catalog, catalogStatus, toolbar, menuContainer, mcpServers, mcpOptions, localSkills, remoteSkills, gateway,
  favorites, onToggleFavorite, central, centralStatus }: {
  catalog: readonly CatalogModel[]; catalogStatus?: string; toolbar: HTMLDivElement | null; menuContainer: HTMLDivElement | null;
  mcpServers: McpServers; mcpOptions?: McpOptions; localSkills: LocalSkills; remoteSkills: RemoteSkills; gateway: Gateway;
  favorites: ReadonlySet<string>; onToggleFavorite: (key: string) => void;
  central?: readonly HostedAgent[]; centralStatus: AgentDirectoryStatus;
}) {
  const { t, i18n } = useAppTranslation();
  const store = useAgents();
  const scheme = useColorScheme();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<SourceTab>('all');
  const [action, setAction] = useState<Action>();
  const [importError, setImportError] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const local = store?.entries ?? noAgents;
  const entries = useMemo(() => {
    const hosted = (central ?? []).map((agent): CatalogAgent => ({ ...agent, key: remoteAgentKey(agent.id), source: 'remote' }));
    const label = (entry: CatalogAgent) => entry.source === 'remote' ? entry.name : entry.definition.name;
    return [...local, ...hosted].sort((a, b) => label(a).localeCompare(label(b), i18n.resolvedLanguage));
  }, [local, central, i18n.resolvedLanguage]);
  const { results, message: searchMessage } = useCatalogSearch(entries, query, agentSearchDocument);
  const visible = results.filter(entry => tab === 'all' || (tab === 'favorites' ? favorites.has(entry.key)
    : tab === 'central' ? entry.source === 'remote' : entry.source !== 'remote'));
  useLayoutEffect(() => {
    if (action || !opener.current) return;
    const target = opener.current;
    opener.current = null;
    if (target.isConnected) target.focus();
    if (document.activeElement !== target) search.current?.focus();
  }, [action]);
  if (!store) return null;

  const tagOptions = [...new Set(store.entries.flatMap(({ definition }) => definition.tags ?? []).map((tag) => tag.trim()).filter(Boolean))].sort();

  function start(next: Action, button: HTMLElement) { opener.current = button; setAction(next); }
  function end() { setAction(undefined); }

  async function importFile(file: File) {
    setImportError(false);
    try {
      if (file.size > 80 * 1024 * 1024) throw new Error('Agent file is too large.');
      const seed = importAgentFile(await file.text());
      if (importButton.current) start({ kind: 'create', seed }, importButton.current);
    } catch { setImportError(true); }
  }

  return <section className="catalog-content" aria-labelledby="agents-title">
    {toolbar && createPortal(<>
      <Button ref={importButton} variant="subtle" aria-label={t('Import agent')} title={t('Import agent')}
        onClick={() => importInput.current?.click()}>{t('Import agent')}</Button>
      <Button className="agent-create" variant="primary" aria-label={t('Create agent')} title={t('Create agent')}
        onClick={(event) => start({ kind: 'create' }, event.currentTarget)}><ChatIcon name="add" /></Button>
    </>, toolbar)}
    <input hidden ref={importInput} type="file" accept=".json,application/json" aria-label={t('Agent JSON file')} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void importFile(file);
    }} />
    <header className="catalog-overview-header">
      <h1 id="agents-title">{t('Agents')}</h1>
    </header>
    {store.notice && <p className="chat-notice" role="status">{t(store.notice)}</p>}
    {importError && <p className="chat-notice" role="alert">{t('Could not import the agent JSON file. Check its fields and tool configuration.')}</p>}
    <div className="catalog-search-toolbar">
      <input ref={search} className="ui-input agent-input" aria-label={t('Search agents')} type="search" placeholder={t('Search...')}
        value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
    </div>
    <CatalogSourceTabs label={t('Agent sources')} value={tab} onChange={setTab} tabs={[
      { value: 'all', label: t('All') }, { value: 'favorites', label: t('Favorites') },
      { value: 'local', label: t('Local') }, { value: 'central', label: t('Central') },
    ]}>
    {tab !== 'local' && centralStatus === 'loading' && <p role="status">{t('Loading central agents…')}</p>}
    {tab !== 'local' && centralStatus === 'error' && <p role="status">{t('Could not load central agents.')}</p>}
    {tab === 'central' && centralStatus === 'offline' && <p role="status">{t('Connect to an agent backend to browse central agents.')}</p>}
    {visible.length === 0 ? (tab === 'central' ? centralStatus === 'ready' : tab === 'local' || centralStatus !== 'loading') &&
      <p role="status">{t(searchMessage ?? (query.trim() ? 'No matching agents.' : tab === 'favorites' ? 'No favorite agents yet.'
        : tab === 'central' ? 'No central agents yet.' : 'No agents yet.'))}</p> :
      <div className="catalog-grid agent-grid">{visible.map((entry) => {
        const { source } = entry;
        const definition = source === 'remote' ? undefined : entry.definition;
        const { name, description, tags } = source === 'remote' ? entry : entry.definition;
        const model = definition && primaryAgentModel(definition, ({ id, type }) => (type ?? catalog.find((item) => item.id === id && item.type === 'language')?.type
          ?? catalog.find((item) => item.id === id)?.type) === 'decision');
        const provider = model?.id.includes('/') ? model.id.split('/')[0] : '';
        return <article className="catalog-card agent-card" aria-label={name} key={entry.key}>
          <header className="agent-card-header">
            <div className="catalog-card-title">
              <CatalogMark provider={provider} name={name} icons={definition && agentIconSources(definition.icons, scheme)} />
              <div><h2>{name}</h2>
                <p>{t(source === 'sample' ? entry.overridden ? 'Sample agent · Local override' : 'Sample agent' : source === 'local' ? 'Local agent' : 'Central agent')}</p>
              </div>
            </div>
            {source !== 'remote' && <AgentCardMenu entry={entry} container={menuContainer} onAction={start} />}
          </header>
          {description && <p>{description}</p>}
          {model && <p className="agent-hint">{model.id}</p>}
          {!!tags?.length && <div className="catalog-badges">{tags.map((tag, index) => <span key={`${tag}:${index}`}>{tag}</span>)}</div>}
          <footer className="catalog-card-footer">
            {source !== 'remote' && <Tooltip content={t('Edit')}><button type="button" className="chat-row-button" aria-label={t('Edit')}
              onClick={(event) => start({ kind: 'edit', entry }, event.currentTarget)}><ChatIcon name="edit" /></button></Tooltip>}
            <FavoriteButton item={{ key: entry.key, name }} pressed={favorites.has(entry.key)}
              onToggle={key => { if (tab === 'favorites') search.current?.focus(); onToggleFavorite(key); }} />
          </footer>
        </article>;
      })}</div>}
    </CatalogSourceTabs>
    {action?.kind === 'remove' ? <ConfirmAgentChange entry={action.entry} onConfirm={() => store.removeChange(action.entry)} onClose={end} />
      : action && <AgentEditor entry={action.kind === 'edit' ? action.entry : undefined} seed={action.kind === 'create' ? action.seed : undefined}
        {...{ catalog, catalogStatus, mcpServers, mcpOptions, localSkills, remoteSkills, gateway }} tags={tagOptions} onSave={store.save} onClose={end} />}
  </section>;
}
