import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Tooltip, useColorScheme } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import type { AgentBackend, CatalogModel, Gateway, HostedAgent } from '@streaik/gateway';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { AgentEditor, ConfirmAgentChange } from './AgentEditor';
import { remoteAgentKey } from './agentCatalog';
import type { AgentEntry } from './agentCatalog';
import { isAgentDraftDefinition, isObject, primaryAgentModel } from './agentDefinition';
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

type Action = { kind: 'create'; seed?: AgentDefinition } | { kind: 'edit' | 'remove'; entry: AgentEntry }
  | { kind: 'duplicate-central'; id: string; copyName: string } | ManagedAgentAction;
type CardAction = { label: string; icon: IconName; action: Action; danger?: boolean };
type ImportFailure = { file: string; reason: string };

const noAgents: readonly AgentEntry[] = [];
type CatalogAgent = AgentEntry | (HostedAgent & { key: string; source: 'remote' });
type SourceTab = 'all' | 'favorites' | 'local' | 'central';
const invalidAgentFile = 'Could not import the agent JSON file. Check its fields and tool configuration.';

async function readAgentFile(file: File) {
  if (file.size > maxAgentFileBytes) throw new Error('Agent file is too large.');
  return importAgentFile(await file.text());
}

async function getCentralDefinition(backend: AgentBackend | undefined, id: string, signal: AbortSignal) {
  const value = await backend?.getAgent(id, signal);
  if (!isObject(value) || typeof value.name !== 'string' || !value.name.trim()) throw new Error('Missing agent definition.');
  return value;
}

function downloadDefinition(definition: object, name: string) {
  const filename = name.trim().replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 120).replace(/[. ]+$/, '');
  const url = URL.createObjectURL(new Blob([JSON.stringify(definition, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${filename || 'agent'}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function agentSearchDocument(entry: CatalogAgent) {
  if (entry.source === 'remote') return { title: entry.name, text: [entry.description, entry.id, entry.owned_by, ...(entry.tags ?? [])].join('\n') };
  const { definition } = entry;
  return { title: definition.name, text: [definition.description, definition.model?.id,
    ...(definition.models?.map(({ id }) => id) ?? []), ...(definition.tags ?? [])].join('\n') };
}

function agentFilterFields(entry: CatalogAgent) {
  const { owned_by, tags } = entry.source === 'remote' ? entry : entry.definition;
  return { owner: typeof owned_by === 'string' ? owned_by.trim() : '', tags: (tags ?? []).map(tag => tag.trim()) };
}

function AgentFilter({ label, all, options, selected, change, container }: {
  label: string; all: string; options: readonly string[]; selected: string[]; change: (value: string[]) => void;
  container: HTMLElement | null;
}) {
  const { t, i18n } = useAppTranslation();
  const id = useId();
  const values = [...new Set([...options, ...selected])].sort((a, b) => a.localeCompare(b, i18n.resolvedLanguage));
  const summary = selected.length > 1 ? t('{{count}} selected', { count: selected.length }) : selected[0] ?? all;
  return <div className="catalog-field">
    <label htmlFor={id}>{label}</label>
    <Menu.Root modal={false}>
      <Menu.Trigger id={id} type="button" className="catalog-filter-trigger" aria-describedby={`${id}-value`} disabled={!values.length}>
        <span id={`${id}-value`} title={summary}>{summary}</span>
      </Menu.Trigger>
      {container && <Menu.Portal container={container}>
        <Menu.Content className="chat-menu agent-filter-menu" aria-label={label} align="start" sideOffset={4} collisionPadding={8} hideWhenDetached>
          <Menu.Item className="chat-menu-item" disabled={!selected.length} onSelect={() => change([])}>{t('Clear selection')}</Menu.Item>
          {values.map(value => <Menu.CheckboxItem key={value} className="chat-menu-item agent-filter-option" checked={selected.includes(value)}
            textValue={value} onSelect={event => event.preventDefault()}
            onCheckedChange={checked => change(checked ? [...selected, value] : selected.filter(item => item !== value))}>
            <span className="agent-filter-check" aria-hidden="true"><Menu.ItemIndicator>✓</Menu.ItemIndicator></span>
            {value}
          </Menu.CheckboxItem>)}
        </Menu.Content>
      </Menu.Portal>}
    </Menu.Root>
  </div>;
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
import type { InstalledPlugin } from './agentPlugins';
import type { Structure } from './structure';

export function AgentsView({ catalog, catalogStatus, toolbar, menuContainer, mcpServers, mcpOptions, localSkills, remoteSkills, installedPlugins, structures, gateway,
  favorites, onToggleFavorite, central, centralStatus, management, centralBackend }: {
  catalog: readonly CatalogModel[]; catalogStatus?: string; toolbar: HTMLDivElement | null; menuContainer: HTMLDivElement | null;
  mcpServers: McpServers; mcpOptions?: McpOptions; localSkills: LocalSkills; remoteSkills: RemoteSkills; gateway: Gateway;
  installedPlugins: readonly InstalledPlugin[];
  structures: readonly Structure[];
  favorites: ReadonlySet<string>; onToggleFavorite: (key: string) => void;
  central?: readonly HostedAgent[]; centralStatus: AgentDirectoryStatus; management?: AgentManagement; centralBackend?: AgentBackend;
}) {
  const { t, i18n } = useAppTranslation();
  const store = useAgents();
  const scheme = useColorScheme();
  const [query, setQuery] = useState('');
  const [owners, setOwners] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [tab, setTab] = useState<SourceTab>('all');
  const [action, setAction] = useState<Action>();
  const [importError, setImportError] = useState(false);
  const [dropFailures, setDropFailures] = useState<ImportFailure[]>([]);
  const [transferError, setTransferError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const dropInProgress = useRef(false);
  const latestStore = useRef(store);
  const centralDownloads = useRef<AbortController | null>(null);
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
  const filterOptions = useMemo(() => {
    const fields = entries.map(agentFilterFields);
    return { owners: fields.map(({ owner }) => owner).filter(Boolean), tags: fields.flatMap(({ tags }) => tags).filter(Boolean) };
  }, [entries]);
  const { results, message: searchMessage } = useCatalogSearch(entries, query, agentSearchDocument);
  const visible = results.filter(entry => {
    if (!(tab === 'all' || (tab === 'favorites' ? favorites.has(entry.key)
      : tab === 'central' ? entry.source === 'remote' : entry.source !== 'remote'))) return false;
    const fields = agentFilterFields(entry);
    return (!owners.length || owners.includes(fields.owner)) && (!tags.length || fields.tags.some(tag => tags.includes(tag)));
  });
  useLayoutEffect(() => {
    latestStore.current = store;
    return () => { latestStore.current = undefined; };
  }, [store]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    centralDownloads.current = controller;
    return () => controller.abort();
  }, [centralBackend]);
  useEffect(() => {
    if (action?.kind !== 'duplicate-central') return;
    const controller = new AbortController();
    void getCentralDefinition(centralBackend, action.id, controller.signal).then(definition => {
      const seed = { ...definition, name: action.copyName, description: definition.description ?? '', instructions: definition.instructions ?? '' };
      if (!isAgentDraftDefinition(seed)) throw new Error('Invalid agent draft.');
      if (!controller.signal.aborted) setAction(current => current === action ? { kind: 'create', seed } : current);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setTransferError('Could not duplicate the agent.');
      setAction(current => current === action ? undefined : current);
    });
    return () => controller.abort();
  }, [action, centralBackend]);
  useLayoutEffect(() => {
    if (action || !opener.current) return;
    const target = opener.current;
    opener.current = null;
    if (target.isConnected) target.focus();
    if (document.activeElement !== target) search.current?.focus();
  }, [action]);
  if (!store) return null;

  const tagOptions = [...new Set(store.entries.flatMap(({ definition }) => definition.tags ?? []).map((tag) => tag.trim()).filter(Boolean))].sort();

  function start(next: Action, button: HTMLElement) { setTransferError(undefined); opener.current = button; setAction(next); }
  function end() { setAction(undefined); }

  async function download(entry: CatalogAgent) {
    setTransferError(undefined);
    const signal = centralDownloads.current?.signal;
    try {
      if (entry.source !== 'remote') downloadDefinition(entry.definition, entry.definition.name);
      else if (signal) {
        const definition = await getCentralDefinition(centralBackend, entry.id, signal);
        if (!signal.aborted) downloadDefinition(definition, entry.name);
      }
    } catch { if (!signal?.aborted) setTransferError('Could not download the agent.'); }
  }

  async function importFile(file: File) {
    setImportError(false);
    setDropFailures([]);
    try {
      const seed = await readAgentFile(file);
      if (addButton.current) start({ kind: 'create', seed }, addButton.current);
    } catch { setImportError(true); }
  }

  async function importDroppedFiles(files: readonly File[]) {
    if (!files.length || dropInProgress.current) return;
    dropInProgress.current = true;
    setImportError(false);
    setDropFailures([]);
    const valid: { file: string; definition: AgentDefinition }[] = [];
    const failures: ImportFailure[] = [];
    try {
      for (const file of files) {
        try { valid.push({ file: file.name, definition: await readAgentFile(file) }); }
        catch { failures.push({ file: file.name, reason: invalidAgentFile }); }
        if (!latestStore.current) return;
      }
      const saved = latestStore.current?.saveImported(valid.map(({ definition }) => definition));
      if (!saved) return;
      saved.forEach((reason, index) => { if (reason) failures.push({ file: valid[index].file, reason }); });
      setDropFailures(failures);
    } finally { dropInProgress.current = false; }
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

  return <main className="catalog-main agents-main" aria-labelledby="agents-title" data-file-drag={dragging || undefined}
    onDragEnter={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      if (!action && !dropInProgress.current) { dragDepth.current++; setDragging(true); }
    }} onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = action || dropInProgress.current ? 'none' : 'copy';
    }} onDragLeave={() => {
      if (dragDepth.current > 0 && --dragDepth.current === 0) setDragging(false);
    }} onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (!action) void importDroppedFiles(Array.from(event.dataTransfer.files));
    }}><section className="catalog-content" aria-labelledby="agents-title">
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
    {importError && <p className="chat-notice" role="alert">{t(invalidAgentFile)}</p>}
    {!!dropFailures.length && <ul className="chat-notice" role="alert">
      {dropFailures.map(({ file, reason }, index) => <li key={index}>{file}: {t(reason)}</li>)}
    </ul>}
    {transferError && <p className="chat-notice" role="alert">{t(transferError)}</p>}
    <div className="catalog-filters">
      {!toolbar && addMenu}
      <div className="catalog-field catalog-search-field">
        <input ref={search} aria-label={t('Search agents')} type="search" placeholder={t('Search...')}
          value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      </div>
      <AgentFilter label={t('Owner')} all={t('All owners')} options={filterOptions.owners} selected={owners} change={setOwners} container={menuContainer} />
      <AgentFilter label={t('Tags')} all={t('All tags')} options={filterOptions.tags} selected={tags} change={setTags} container={menuContainer} />
    </div>
    <CatalogSourceTabs label={t('Agent sources')} value={tab} onChange={setTab} tabs={[
      { value: 'all', label: t('All') }, { value: 'favorites', label: t('Favorites') },
      { value: 'local', label: t('Local') }, { value: 'central', label: t('Central') },
    ]}>
    {tab !== 'local' && centralStatus === 'loading' && <p role="status">{t('Loading central agents…')}</p>}
    {tab !== 'local' && centralStatus === 'error' && <p role="status">{t('Could not load central agents.')}</p>}
    {tab === 'central' && centralStatus === 'offline' && <p role="status">{t('Connect to an agent backend to browse central agents.')}</p>}
    {visible.length === 0 ? (tab === 'central' ? centralStatus === 'ready' : tab === 'local' || centralStatus !== 'loading') &&
      <p role="status">{t(searchMessage ?? (query.trim() || owners.length || tags.length ? 'No matching agents.' : tab === 'favorites' ? 'No favorite agents yet.'
        : tab === 'central' ? 'No central agents yet.' : 'No agents yet.'))}</p> :
      <div className="catalog-grid agent-grid">{visible.map((entry) => {
        const { source } = entry;
        const definition = source === 'remote' ? undefined : entry.definition;
        const { name, description, tags } = source === 'remote' ? entry : entry.definition;
        const chatLabel = t('Chat with {{name}}', { name });
        const model = definition && primaryAgentModel(definition, ({ id, type }) => (type ?? catalog.find((item) => item.id === id && item.type === 'language')?.type
          ?? catalog.find((item) => item.id === id)?.type) === 'decision');
        const provider = model?.id.includes('/') ? model.id.split('/')[0] : '';
        const copyName = t('{{name}} copy', { name });
        const actions: CardAction[] = [{ label: 'Duplicate', icon: 'copy', action: source === 'remote'
          ? { kind: 'duplicate-central', id: entry.id, copyName }
          : { kind: 'create', seed: { ...entry.definition, name: copyName } } }];
        if (source === 'remote') {
          if (management?.names.has(entry.id)) actions.push(
            { label: 'Update', icon: 'edit', action: { kind: 'update', name: entry.id } },
            { label: 'Delete', icon: 'trash', action: { kind: 'delete-central', name: entry.id }, danger: true },
          );
        } else if (source === 'local') {
          if (management) actions.push({ label: 'Upload', icon: 'upload', action: { kind: 'upload', definition: entry.definition } });
          actions.push({ label: 'Delete', icon: 'trash', action: { kind: 'remove', entry }, danger: true });
        } else {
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
          {!!tags?.length && <div className="catalog-badges">{tags.map((tag, index) => <span key={`${tag}:${index}`}>{tag}</span>)}</div>}
          <footer className="catalog-card-footer">
            <Tooltip content={chatLabel} visualOnly>
              <Link className="chat-row-button" to={agentLaunchHref(entry.key)} aria-label={chatLabel}><ChatIcon name="language" /></Link>
            </Tooltip>
            {source !== 'remote' && <Tooltip content={t('Edit')}><button type="button" className="chat-row-button" aria-label={t('Edit')}
              onClick={(event) => start({ kind: 'edit', entry }, event.currentTarget)}><ChatIcon name="edit" /></button></Tooltip>}
            <Tooltip content={t('Download')}><button type="button" className="chat-row-button" aria-label={t('Download')}
              onClick={() => void download(entry)}><ChatIcon name="download" /></button></Tooltip>
            <FavoriteButton item={{ key: entry.key, name }} pressed={favorites.has(entry.key)}
              onToggle={key => { if (tab === 'favorites') search.current?.focus(); onToggleFavorite(key); }} />
          </footer>
        </article>;
      })}</div>}
    </CatalogSourceTabs>
    {action?.kind === 'remove' ? <ConfirmAgentChange entry={action.entry} onConfirm={() => store.removeChange(action.entry)} onClose={end} />
      : action?.kind === 'upload' || action?.kind === 'update' || action?.kind === 'delete-central'
        ? <AgentManagementDialog action={action} management={management} local={local.filter(entry => entry.source === 'local')} onClose={end} />
       : (action?.kind === 'create' || action?.kind === 'edit') && <AgentEditor entry={action.kind === 'edit' ? action.entry : undefined} seed={action.kind === 'create' ? action.seed : undefined}
        {...{ catalog, catalogStatus, mcpServers, mcpOptions, localSkills, remoteSkills, installedPlugins, structures, gateway }} tags={tagOptions} onSave={store.save} onClose={end} />}
  </section></main>;
}
