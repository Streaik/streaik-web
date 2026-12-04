import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Tooltip, useColorScheme } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import type { CatalogModel, Gateway, HostedAgent } from '@streaik/gateway';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { AgentEditor, ConfirmAgentChange } from './AgentEditor';
import { remoteAgentKey } from './agentCatalog';
import type { AgentEntry } from './agentCatalog';
import { primaryAgentModel } from './agentDefinition';
import type { AgentDefinition } from './agentDefinition';
import { agentIconSources } from './agentDraft';
import { importAgentFile, maxAgentFileBytes } from './agentFileImport';
import { AgentManagementDialog } from './AgentManagementDialog';
import type { ManagedAgentAction } from './AgentManagementDialog';
import { useAgents } from './AgentsProvider';
import { CatalogMark } from './CatalogMark';
import { CatalogSourceTabs } from './CatalogSourceTabs';
import { ChatIcon } from './ChatIcon';
import { agentLaunchHref } from './chatLocation';
import { FavoriteButton } from './FavoriteButton';
import { useAppTranslation } from './i18n';
import type { AgentDirectoryStatus, AgentManagement } from './useAgentChat';
import { useCatalogSearch } from './useCatalogSearch';

type Action = { kind: 'create'; seed?: AgentDefinition } | { kind: 'edit' | 'remove'; entry: AgentEntry } | ManagedAgentAction;
type CardAction = { label: string; icon: IconName; action: Action; danger?: boolean };

const noAgents: readonly AgentEntry[] = [];
type CatalogAgent = AgentEntry | (HostedAgent & { key: string; source: 'remote' });
type SourceTab = 'all' | 'favorites' | 'local' | 'central';

function agentSearchDocument(entry: CatalogAgent) {
  if (entry.source === 'remote') return { title: entry.name, text: [entry.description, entry.id, entry.owned_by, ...(entry.tags ?? [])].join('\n') };
  const { definition } = entry;
  return { title: definition.name, text: [definition.description, definition.model?.id,
    ...(definition.models?.map(({ id }) => id) ?? []), ...(definition.tags ?? [])].join('\n') };
}

function AgentCardMenu({ name, actions, container, onAction }: {
  name: string; actions: CardAction[]; container: HTMLDivElement | null; onAction: (action: Action, opener: HTMLElement) => void;
}) {
  const { t } = useAppTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef<Action | undefined>(undefined);
  return <div className="agent-card-actions">
    <Menu.Root modal={false}>
      <Tooltip content={t('More actions')}><Menu.Trigger ref={trigger} type="button" className="chat-row-button"
        aria-label={t('More actions for {{title}}', { title: name })}><ChatIcon name="moreVertical" /></Menu.Trigger></Tooltip>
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
          {actions.map(({ action, label, icon, danger }) => <Menu.Item key={action.kind} className="chat-menu-item"
            data-danger={danger || undefined} onSelect={() => { pending.current = action; }}><ChatIcon name={icon} /> {t(label)}</Menu.Item>)}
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
  favorites, onToggleFavorite, central, centralStatus, management }: {
  catalog: readonly CatalogModel[]; catalogStatus?: string; toolbar: HTMLDivElement | null; menuContainer: HTMLDivElement | null;
  mcpServers: McpServers; mcpOptions?: McpOptions; localSkills: LocalSkills; remoteSkills: RemoteSkills; gateway: Gateway;
  favorites: ReadonlySet<string>; onToggleFavorite: (key: string) => void;
  central?: readonly HostedAgent[]; centralStatus: AgentDirectoryStatus; management?: AgentManagement;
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
  const addButton = useRef<HTMLButtonElement>(null);
  const createOnMenuClose = useRef(false);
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
      if (file.size > maxAgentFileBytes) throw new Error('Agent file is too large.');
      const seed = importAgentFile(await file.text());
      if (addButton.current) start({ kind: 'create', seed }, addButton.current);
    } catch { setImportError(true); }
  }

  const addMenu = <Menu.Root modal={false}>
    <Menu.Trigger asChild><Button ref={addButton} className="agent-create" variant="primary" aria-label={t('Add agent')} title={t('Add agent')}>
      <ChatIcon name="add" />
    </Button></Menu.Trigger>
    {menuContainer && <Menu.Portal container={menuContainer}>
      <Menu.Content className="chat-menu" align="end" sideOffset={4} collisionPadding={8} onCloseAutoFocus={event => {
        if (!createOnMenuClose.current) return;
        createOnMenuClose.current = false;
        if (!addButton.current) return;
        event.preventDefault(); addButton.current.focus(); start({ kind: 'create' }, addButton.current);
      }}>
        <Menu.Item className="chat-menu-item" onSelect={() => { createOnMenuClose.current = true; }}>
          <ChatIcon name="add" />{t('New')}
        </Menu.Item>
        <Menu.Item className="chat-menu-item" onSelect={() => importInput.current?.click()}>
          <ChatIcon name="attachment" />{t('Import')}
        </Menu.Item>
      </Menu.Content>
    </Menu.Portal>}
  </Menu.Root>;

  return <section className="catalog-content" aria-labelledby="agents-title">
    {toolbar && createPortal(addMenu, toolbar)}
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
      {!toolbar && addMenu}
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
        const chatLabel = t('Chat with {{name}}', { name });
        const model = definition && primaryAgentModel(definition, ({ id, type }) => (type ?? catalog.find((item) => item.id === id && item.type === 'language')?.type
          ?? catalog.find((item) => item.id === id)?.type) === 'decision');
        const provider = model?.id.includes('/') ? model.id.split('/')[0] : '';
        const actions: CardAction[] = [];
        if (source === 'remote') {
          if (management?.names.has(entry.id)) actions.push(
            { label: 'Update', icon: 'edit', action: { kind: 'update', name: entry.id } },
            { label: 'Delete', icon: 'trash', action: { kind: 'delete-central', name: entry.id }, danger: true },
          );
        } else if (source === 'local') {
          if (management) actions.push({ label: 'Upload', icon: 'upload', action: { kind: 'upload', definition: entry.definition } });
          actions.push({ label: 'Delete', icon: 'trash', action: { kind: 'remove', entry }, danger: true });
        } else {
          actions.push({ label: 'Duplicate', icon: 'copy', action: { kind: 'create', seed: { ...entry.definition, name: t('{{name}} copy', { name }) } } });
          if (entry.overridden) actions.push({ label: 'Reset to sample default', icon: 'back', action: { kind: 'remove', entry } });
        }
        return <article className="catalog-card agent-card" aria-label={name} key={entry.key}>
          <header className="agent-card-header">
            <div className="catalog-card-title">
              <CatalogMark provider={provider} name={name} icons={definition && agentIconSources(definition.icons, scheme)} />
              <div><h2>{name}</h2>
                <p>{t(source === 'sample' ? entry.overridden ? 'Sample agent · Local override' : 'Sample agent' : source === 'local' ? 'Local agent' : 'Central agent')}</p>
              </div>
            </div>
            {!!actions.length && <AgentCardMenu name={name} actions={actions} container={menuContainer} onAction={start} />}
          </header>
          {description && <p className="catalog-description">{description}</p>}
          {model && <p className="agent-hint">{model.id}</p>}
          {!!tags?.length && <div className="catalog-badges">{tags.map((tag, index) => <span key={`${tag}:${index}`}>{tag}</span>)}</div>}
          <footer className="catalog-card-footer">
            <Tooltip content={chatLabel} visualOnly>
              <Link className="chat-row-button" to={agentLaunchHref(entry.key)} aria-label={chatLabel}><ChatIcon name="language" /></Link>
            </Tooltip>
            {source !== 'remote' && <Tooltip content={t('Edit')}><button type="button" className="chat-row-button" aria-label={t('Edit')}
              onClick={(event) => start({ kind: 'edit', entry }, event.currentTarget)}><ChatIcon name="edit" /></button></Tooltip>}
            <FavoriteButton item={{ key: entry.key, name }} pressed={favorites.has(entry.key)}
              onToggle={key => { if (tab === 'favorites') search.current?.focus(); onToggleFavorite(key); }} />
          </footer>
        </article>;
      })}</div>}
    </CatalogSourceTabs>
    {action?.kind === 'remove' ? <ConfirmAgentChange entry={action.entry} onConfirm={() => store.removeChange(action.entry)} onClose={end} />
      : action?.kind === 'upload' || action?.kind === 'update' || action?.kind === 'delete-central'
        ? <AgentManagementDialog action={action} management={management} local={local.filter(entry => entry.source === 'local')} onClose={end} />
      : action && <AgentEditor entry={action.kind === 'edit' ? action.entry : undefined} seed={action.kind === 'create' ? action.seed : undefined}
        {...{ catalog, catalogStatus, mcpServers, mcpOptions, localSkills, remoteSkills, gateway }} tags={tagOptions} onSave={store.save} onClose={end} />}
  </section>;
}
