import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Tooltip } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import type { Gateway, RemoteSkill } from '@streaik/gateway';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CatalogMark } from './CatalogMark';
import { CatalogSourceTabs } from './CatalogSourceTabs';
import { ChatIcon } from './ChatIcon';
import { CatalogDownload } from './CatalogDownload';
import { skillsZip } from './catalogArchives';
import { FavoriteButton } from './FavoriteButton';
import { skillFavoriteKey } from './favorites';
import { useAppTranslation } from './i18n';
import { ProtocolLinks } from './ProtocolLinks';
import { DeleteRemoteSkill, RemoteSkillDetails } from './RemoteSkillDetails';
import type { RemoteSkillStart } from './RemoteSkillDetails';
import { defaultSkillVersion, importSkillZip, saveSkillVersion } from './skillBundles';
import type { SkillBundle, SkillVersion } from './skillBundles';
import { SkillCardDownload } from './SkillCardDownload';
import { LocalSkillDetails, SkillDialog, SkillEditor, SkillUploadDialog, skillError } from './SkillDialogs';
import type { SkillProviderModels } from './SkillDialogs';
import { localSkillSearchDocument, remoteSkillSearchDocument } from './skillSearch';
import { useCatalogSearch } from './useCatalogSearch';
import type { LocalSkills } from './useLocalSkills';
import type { RemoteSkills } from './useRemoteSkills';
import { VersionBadge } from './VersionBadge';
import './skills.css';

type Action = { kind: 'create' } | { kind: 'edit' | 'details' | 'delete'; id: string }
  | { kind: 'remote-details'; skill: RemoteSkill; start: RemoteSkillStart }
  | { kind: 'remote-delete'; skill: RemoteSkill }
  | { kind: 'upload'; source: { local: SkillVersion } | { remote: RemoteSkill; version?: string } };
type SourceTab = 'all' | 'favorites' | 'local' | 'central';
type CardAction = { label: string; icon: IconName; action: Action; danger?: boolean };
type CardMenuItem = CardAction | { label: string; icon: IconName; actions: CardAction[] };

function RemoteSkillTitle({ skill }: { skill: RemoteSkill }) {
  const [logoLoaded, setLogoLoaded] = useState(false);
  const slash = skill.id.indexOf('/');
  const provider = slash > 0 ? skill.id.slice(0, slash) : undefined;
  const id = logoLoaded && provider ? skill.id.slice(slash + 1) || skill.id : skill.id;
  return <div className="catalog-card-title">
    <CatalogMark provider={provider} name={skill.name} onImageStatusChange={setLogoLoaded} />
    <div><h2>{skill.name}</h2><p>{id}</p></div>
  </div>;
}

function SkillCardMenu({ name, container, actions, onAction }: {
  name: string; container: HTMLDivElement | null; actions: CardMenuItem[];
  onAction: (action: Action, opener: HTMLElement) => void;
}) {
  const { t } = useAppTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef<Action | undefined>(undefined);
  function item({ label, action, icon, danger }: CardAction) {
    return <Menu.Item key={label} className="chat-menu-item" data-danger={danger || undefined}
      onSelect={() => { pending.current = action; }}><ChatIcon name={icon} />{label}</Menu.Item>;
  }
  return <Menu.Root modal={false}>
    <Tooltip content={t('More actions')}><Menu.Trigger ref={trigger} type="button" className="chat-row-button"
      aria-label={t('More actions for {{title}}', { title: name })}><ChatIcon name="moreVertical" /></Menu.Trigger></Tooltip>
    {container && <Menu.Portal container={container}><Menu.Content className="chat-menu" align="end" sideOffset={4} collisionPadding={8}
      onCloseAutoFocus={event => {
        if (!pending.current || !trigger.current) return;
        const action = pending.current; pending.current = undefined;
        event.preventDefault(); trigger.current.focus(); onAction(action, trigger.current);
      }}>
      {actions.map(entry => 'actions' in entry ? <Menu.Sub key={entry.label}>
        <Menu.SubTrigger className="chat-menu-item skill-menu-subtrigger"><ChatIcon name={entry.icon} />{entry.label}
          <ChatIcon name="chevronRight" /></Menu.SubTrigger>
        <Menu.Portal container={container}><Menu.SubContent className="chat-menu" sideOffset={4} collisionPadding={8}>
          {entry.actions.map(item)}
        </Menu.SubContent></Menu.Portal>
      </Menu.Sub> : item(entry))}
    </Menu.Content></Menu.Portal>}
  </Menu.Root>;
}

export function SkillsView({ store, gateway, remote, providerKeyIds, models, toolbar, menuContainer, favorites, onToggleFavorite }: {
  store: LocalSkills; gateway: Gateway; remote: RemoteSkills; providerKeyIds?: readonly string[];
  models: SkillProviderModels;
  toolbar: HTMLDivElement | null; menuContainer: HTMLDivElement | null;
  favorites: ReadonlySet<string>; onToggleFavorite: (key: string) => void;
}) {
  const { t } = useAppTranslation();
  const { online, needsLoad, load } = remote;
  const [query, setQuery] = useState('');
  const [sourceTab, setSourceTab] = useState<SourceTab>('all');
  const hasLocalSkills = store.ready && store.skills.length > 0;
  const hasRemoteSkills = online && remote.skills.length > 0;
  const hasSkills = hasLocalSkills || hasRemoteSkills;
  if (!hasSkills && query) setQuery('');
  if (!hasSkills && sourceTab !== 'all') setSourceTab('all');

  const showLocal = sourceTab !== 'central';
  const showRemote = sourceTab !== 'local' && online;
  const favoritesOnly = sourceTab === 'favorites';
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [action, setAction] = useState<Action>();
  const file = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const createOnMenuClose = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const active = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    if (action || !opener.current) return;
    const target = opener.current; opener.current = null;
    if (target.isConnected) target.focus();
    if (document.activeElement !== target) (search.current ?? addButton.current)?.focus();
  }, [action]);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  useEffect(() => {
    if (showRemote && needsLoad) load();
  }, [showRemote, needsLoad, load]);

  function open(next: Action, button: HTMLElement) { opener.current = button; setAction(next); setError(''); }
  const close = () => setAction(undefined);
  function save(bundle: SkillBundle, id?: string, imported = false) {
    store.update(skills => {
      const result = saveSkillVersion(skills, bundle, id);
      return imported ? result.map((skill, index) => index === result.length - 1 ? { ...skill, enabled: false } : skill) : result;
    });
    setError('');
    setMessage(t(imported ? 'Imported {{name}}. Review it before enabling it in chat.' : 'Saved {{name}}.', { name: bundle.metadata.name }));
  }

  async function importZip(zip: File) {
    if (active.current) return;
    const request = new AbortController(); active.current = request;
    setImporting(true); setError(''); setMessage('');
    try { const bundle = await importSkillZip(zip); request.signal.throwIfAborted(); save(bundle, undefined, true); }
    catch (error) { if (!request.signal.aborted) setError(skillError(error)); }
    finally { if (active.current === request) { active.current = null; setImporting(false); } }
  }

  const localSearch = useCatalogSearch(store.skills, showLocal ? query : '', localSkillSearchDocument);
  const remoteSearch = useCatalogSearch(remote.skills, showRemote ? query : '', remoteSkillSearchDocument);
  const term = query.trim();
  const centralKey = (id: string) => skillFavoriteKey(id, gateway.historyScope);
  const showFavorite = (key: string) => !favoritesOnly || favorites.has(key);
  const favoriteButton = (key: string, name: string) => <FavoriteButton item={{ key, name }} pressed={favorites.has(key)}
    onToggle={key => { if (favoritesOnly) search.current?.focus(); onToggleFavorite(key); }} />;
  const localCards = (showLocal && store.ready ? localSearch.results : []).filter(skill => showFavorite(skillFavoriteKey(skill.id))).map(skill => {
    const version = defaultSkillVersion(skill);
    const { name, description } = version.metadata;
    return <article className="catalog-card agent-card" aria-label={name} key={`local:${skill.id}`}>
      <header className="agent-card-header"><div className="catalog-card-title"><CatalogMark provider="" name={name} />
        <div><h2>{name}</h2><VersionBadge version={version.version} /></div></div></header>
      <p className="skill-card-description">{description}</p>
      <footer className="catalog-card-footer">
        <Tooltip content={t('Details')} visualOnly><button type="button" className="chat-row-button" aria-label={t('Details')} aria-haspopup="dialog"
          onClick={event => open({ kind: 'details', id: skill.id }, event.currentTarget)}><ChatIcon name="info" /></button></Tooltip>
        <SkillCardDownload source={{ skill }} container={menuContainer} />
        {favoriteButton(skillFavoriteKey(skill.id), name)}
        <Tooltip content={t('Edit')} visualOnly><button type="button" className="chat-row-button" aria-label={t('Edit')} aria-haspopup="dialog"
          onClick={event => open({ kind: 'edit', id: skill.id }, event.currentTarget)}><ChatIcon name="edit" /></button></Tooltip>
        <SkillCardMenu name={name} container={menuContainer} onAction={open} actions={[
          ...(online ? [{ label: t('Upload to…'), icon: 'upload' as const, action: { kind: 'upload' as const, source: { local: version } } }] : []),
          { label: t('Delete'), icon: 'trash', action: { kind: 'delete', id: skill.id }, danger: true },
        ]} />
      </footer>
    </article>;
  });
  const remoteCards = (showRemote ? remoteSearch.results : []).filter(skill => showFavorite(centralKey(skill.id))).map(skill =>
    <article className="catalog-card agent-card" aria-label={skill.name} key={`central:${skill.id}`}>
      <header className="agent-card-header"><RemoteSkillTitle skill={skill} /></header>
      <p className="skill-card-description">{skill.description}</p>
      <footer className="catalog-card-footer">
        <Tooltip content={t('Details')} visualOnly><button type="button" className="chat-row-button" aria-label={t('Details')} aria-haspopup="dialog"
          onClick={event => open({ kind: 'remote-details', skill, start: 'general' }, event.currentTarget)}><ChatIcon name="info" /></button></Tooltip>
        <SkillCardDownload source={{ skill, gateway }} container={menuContainer} />
        {favoriteButton(centralKey(skill.id), skill.name)}
        <SkillCardMenu name={skill.name} container={menuContainer} onAction={open} actions={[
          { label: t('Versions'), icon: 'tag', action: { kind: 'remote-details', skill, start: 'versions' } },
          { label: t('Upload'), icon: 'upload', actions: [
            { label: t('New copy'), icon: 'copy', action: { kind: 'upload', source: { remote: skill } } },
            { label: t('New version'), icon: 'add', action: { kind: 'remote-details', skill, start: 'upload' } },
          ] },
          { label: t('Delete skill'), icon: 'trash', action: { kind: 'remote-delete', skill }, danger: true },
        ]} />
      </footer>
    </article>);
  const searchStatus = (showLocal && localSearch.message) || (showRemote && remoteSearch.message);
  const loadingLocal = showLocal && !store.ready;
  const loadingRemote = showRemote && (needsLoad || remote.busy);
  const remoteError = showRemote && remote.error !== undefined;
  const hasSourceSkills = (showLocal && hasLocalSkills) || (showRemote && hasRemoteSkills);
  const noResults = !localCards.length && !remoteCards.length && !loadingLocal && !loadingRemote && !remoteError && !searchStatus;
  const emptyMessage = term && hasSourceSkills ? 'No matching skills.'
    : favoritesOnly ? 'No favorite skills yet.'
    : sourceTab === 'central' && online && hasLocalSkills ? 'No provider skills found.' : undefined;
  const selected = action && 'id' in action ? store.skills.find(skill => skill.id === action.id) : undefined;
  const addMenu = <Menu.Root modal={false}>
    <Menu.Trigger asChild><Button ref={addButton} className="agent-create" variant="primary" disabled={!store.ready}
      aria-label={t('Add skill')} title={t('Add skill')}><ChatIcon name="add" /></Button></Menu.Trigger>
    {menuContainer && <Menu.Portal container={menuContainer}><Menu.Content className="chat-menu" align="end" sideOffset={4} collisionPadding={8}
      onCloseAutoFocus={event => {
        if (!createOnMenuClose.current) return;
        createOnMenuClose.current = false;
        if (!addButton.current) return;
        event.preventDefault(); addButton.current.focus(); open({ kind: 'create' }, addButton.current);
      }}>
      <Menu.Item className="chat-menu-item" onSelect={() => { createOnMenuClose.current = true; }}>
        <ChatIcon name="add" />{t('New')}
      </Menu.Item>
      <Menu.Item className="chat-menu-item" disabled={importing} onSelect={() => file.current?.click()}>
        <ChatIcon name="attachment" />{t('Import')}
      </Menu.Item>
    </Menu.Content></Menu.Portal>}
  </Menu.Root>;
  const results = <>
    {sourceTab === 'central' && !online && <p>{t('Connect to a gateway to browse provider skills.')}</p>}
    {loadingLocal && <p role="status">{t('Loading local skills…')}</p>}
    {loadingRemote && <p role="status">{t('Loading provider skills…')}</p>}
    {remoteError && <p role="alert" className="chat-error">{t(remote.error || 'Could not load provider skills.')}</p>}
    {searchStatus && <p role="status">{t(searchStatus)}</p>}
    {!!(localCards.length || remoteCards.length) && <div className="catalog-grid agent-grid">{localCards}{remoteCards}</div>}
    {noResults && emptyMessage && <p role="status">{t(emptyMessage)}</p>}
    {showRemote && (remoteError ? <Button onClick={() => load(remote.cursor)}>{t('Retry')}</Button>
      : remote.cursor && <Button disabled={remote.busy} onClick={() => load(remote.cursor)}>{t('Load more')}</Button>)}
  </>;
  return <section className="catalog-content" aria-labelledby="skills-title">
    {toolbar && createPortal(addMenu, toolbar)}
    <header className="catalog-overview-header">
      <h1 id="skills-title">{t('Skills')}</h1><ProtocolLinks protocol="skills" />
    </header>
    {(!toolbar || hasSkills) && <div className="catalog-search-toolbar">
      {!toolbar && addMenu}
      {hasSkills && <input ref={search} className="ui-input agent-input" type="search" aria-label={t('Search skills')} placeholder={t('Search...')}
        value={query} onChange={event => setQuery(event.currentTarget.value)} />}
      {hasSkills && <CatalogDownload filename="skills.zip" disabled={!hasLocalSkills || importing} build={() => skillsZip(store.skills)} />}
    </div>}
    <input ref={file} type="file" hidden accept=".zip,application/zip" aria-label={t('Skill ZIP')} onChange={event => {
      const zip = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (zip) void importZip(zip);
    }} />
    {(store.notice || message || importing) && <p role="status" className="chat-notice">
      {importing ? t('Importing…') : [store.notice && t(store.notice), message].filter(Boolean).join(' ')}</p>}
    {error && <p role="alert" className="chat-error">{t(error)}</p>}
    {hasSkills ? <CatalogSourceTabs label={t('Skill sources')} value={sourceTab} onChange={setSourceTab} tabs={[
      { value: 'all', label: t('All') }, { value: 'favorites', label: t('Favorites') },
      { value: 'local', label: t('Local') }, { value: 'central', label: t('Central') },
    ]}>{results}</CatalogSourceTabs> : results}
    {(action?.kind === 'create' || (action?.kind === 'edit' && selected)) && <SkillEditor key={selected?.id ?? 'new'} skill={selected}
      onSave={bundle => save(bundle, selected?.id)} onClose={close} />}
    {action?.kind === 'details' && selected && <LocalSkillDetails key={selected.id} skill={selected} onClose={close}
      onUpload={online ? local => setAction({ kind: 'upload', source: { local } }) : undefined} onDefault={version => {
        store.update(items => {
          if (items.some(item => item.id !== selected.id && defaultSkillVersion(item).metadata.name === version.metadata.name)) {
            throw new Error('Another skill already uses this version’s name.');
          }
          return items.map(item => item.id === selected.id ? { ...item, defaultVersion: version.version } : item);
        });
      }} />}
    {action?.kind === 'delete' && selected && <SkillDialog title={t('Delete skill')} onClose={close}>
      <p className="skill-panel">{t('Delete the local skill {{name}} and all its versions?', { name: defaultSkillVersion(selected).metadata.name })}</p>
      <div className="agent-actions skill-dialog-actions"><Button onClick={close}>{t('Cancel')}</Button><Button variant="primary" onClick={() => {
        store.update(items => items.filter(skill => skill.id !== selected.id)); setMessage(''); close();
      }}>{t('Delete')}</Button></div>
    </SkillDialog>}
    {action?.kind === 'remote-details' && online && <RemoteSkillDetails key={action.skill.id} skill={action.skill} gateway={gateway} start={action.start}
      onClose={close} onChange={remote.upsert} onImport={bundle => { save(bundle, undefined, true); close(); }}
      onUpload={version => setAction({ kind: 'upload', source: { remote: action.skill, version } })} />}
    {action?.kind === 'remote-delete' && online && <DeleteRemoteSkill skill={action.skill} gateway={gateway} onClose={close} onDelete={() => {
      remote.remove(action.skill.id); setMessage(t('Deleted {{name}}.', { name: action.skill.name })); close();
    }} />}
    {action?.kind === 'upload' && online && <SkillUploadDialog source={action.source} gateway={gateway} providerKeyIds={providerKeyIds} models={models} onClose={close} onUploaded={skill => {
      setMessage(t('Uploaded {{name}} as {{id}}.', { name: skill.name, id: skill.id }));
      remote.upsert(skill); close();
    }} />}
  </section>;
}
