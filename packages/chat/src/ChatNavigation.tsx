import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Tooltip } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useAgents } from './AgentsProvider';
import { ChatHistorySearch } from './ChatHistorySearch';
import { ChatIcon } from './ChatIcon';
import { pinnableViews } from './chatPreferences';
import type { PinnableView } from './chatPreferences';
import { useAppTranslation } from './i18n';
import { ProviderMenu } from './ProviderMenu';
import type { ProviderMenuOptions } from './ProviderMenu';
import type { RouteMenu } from './routeMenu';
import { conversationTitle, newestFirst } from './conversations';
import type { Conversation } from './conversations';
import type { SearchHistory } from './conversationSearch';

export type ChatAccount = {
  name: string;
  busy?: boolean;
  onLogout?: () => void;
};

export type ChatView = 'chat' | 'images' | 'videos' | 'transcriptions' | 'speech' | 'agents' | 'skills' | 'mcp' | PinnableView;

export type ConversationTransferActions = {
  onExport: (id: string) => void;
  onImport?: (files: File[]) => void;
  importing: boolean;
  notice: string;
};

const pinnablePages = {
  models: { label: 'Models', icon: 'models' },
  providers: { label: 'Providers', icon: 'providers' },
  files: { label: 'Files', icon: 'attachment' },
  plugins: { label: 'Plugins', icon: 'plugins' },
  structure: { label: 'Structure', icon: 'structure' },
  usage: { label: 'Usage', icon: 'usage' },
} as const satisfies Record<PinnableView, { label: string; icon: IconName }>;

function MorePagesMenu({ view, pinnedViews, onView, onToggleViewPin, container }: {
  view: ChatView; pinnedViews: readonly PinnableView[]; onView: (view: ChatView) => void;
  onToggleViewPin: (view: PinnableView) => void; container: HTMLDivElement | null;
}) {
  const { t } = useAppTranslation();
  const label = t('More pages');
  const hasCurrentPage = pinnableViews.some(key => view === key && !pinnedViews.includes(key));
  return <Menu.Root modal={false}>
    <Tooltip content={label} side="right"><Menu.Trigger type="button" className="chat-rail-button chat-overflow-trigger"
      aria-label={label} data-current={hasCurrentPage || undefined}><ChatIcon name="more" /></Menu.Trigger></Tooltip>
    {container && <Menu.Portal container={container}>
      <Menu.Content className="chat-menu" side="right" align="start" sideOffset={8} collisionPadding={8} hideWhenDetached>
        {pinnableViews.map(key => {
          const { label, icon } = pinnablePages[key];
          const title = t(label);
          const pinned = pinnedViews.includes(key);
          const pinLabel = t(pinned ? 'Unpin {{title}}' : 'Pin {{title}}', { title });
          return <div key={key} className="chat-overflow-row" role="none">
            <Menu.Item className="chat-menu-item chat-overflow-page" aria-current={view === key ? 'page' : undefined} onSelect={() => onView(key)}>
              <ChatIcon name={icon} /> {title}
            </Menu.Item>
            <Menu.Item className="chat-row-button chat-overflow-pin" aria-label={pinLabel} title={pinLabel} textValue={pinLabel}
              onSelect={() => onToggleViewPin(key)}><ChatIcon name={pinned ? 'unpin' : 'pin'} /></Menu.Item>
          </div>;
        })}
      </Menu.Content>
    </Menu.Portal>}
  </Menu.Root>;
}

function initials(name: string) {
  const words = name.split('@')[0]?.match(/[\p{L}\p{N}]+/gu) ?? [];
  const first = Array.from(words[0] ?? '');
  const letters = words.length > 1 ? [first[0], Array.from(words.at(-1) ?? '')[0]] : first.slice(0, 2);
  return letters.join('').toLocaleUpperCase();
}

function RouteSubmenu({ routes, container }: { routes: RouteMenu; container: HTMLDivElement }) {
  const { t } = useAppTranslation();
  return <Menu.Sub>
    <Menu.SubTrigger className="chat-menu-item" disabled={routes.disabled}>
      <ChatIcon name="route" /> {t('Route')}<span className="chat-menu-arrow" aria-hidden="true">›</span>
    </Menu.SubTrigger>
    <Menu.Portal container={container}>
      <Menu.SubContent className="chat-menu" sideOffset={4} collisionPadding={8}>
        {!routes.disabled && routes.groups.map(({ id, selected, options, submenu }) => {
          const group = <Menu.RadioGroup key={id} value={selected}>
            {options.map(({ value, label, onSelect }) => <Menu.RadioItem key={value} value={value} className="chat-menu-item" onSelect={onSelect}>
              <span className="chat-route-check" aria-hidden="true"><Menu.ItemIndicator>✓</Menu.ItemIndicator></span>
              {t(label)}
            </Menu.RadioItem>)}
          </Menu.RadioGroup>;
          return submenu ? <Menu.Sub key={id}>
            <Menu.SubTrigger className="chat-menu-item" disabled={submenu.disabled}>{t(submenu.label)}<span className="chat-menu-arrow" aria-hidden="true">›</span></Menu.SubTrigger>
            <Menu.Portal container={container}>
              <Menu.SubContent className="chat-menu" sideOffset={4} collisionPadding={8}>{group}</Menu.SubContent>
            </Menu.Portal>
          </Menu.Sub> : group;
        })}
      </Menu.SubContent>
    </Menu.Portal>
  </Menu.Sub>;
}

function AccountMenu({ account, onSettings, container, routes, providers }: {
  account?: ChatAccount; onSettings: () => void; container: HTMLDivElement | null; routes?: RouteMenu; providers?: ProviderMenuOptions;
}) {
  const { t } = useAppTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const openSettings = useRef(false);
  const monogram = account && initials(account.name);
  return <Menu.Root modal={false}>
    <Tooltip content={account?.name || t('Account menu')}><Menu.Trigger ref={trigger} type="button" className="chat-avatar" aria-label={t('Account menu')}>
      {monogram ? <span aria-hidden="true">{monogram}</span> : <ChatIcon name="user" />}
    </Menu.Trigger></Tooltip>
    {container && <Menu.Portal container={container}>
      <Menu.Content className="chat-menu" side="top" align="start" sideOffset={8} collisionPadding={8}
        onCloseAutoFocus={(event) => {
          if (!openSettings.current) return;
          event.preventDefault();
          openSettings.current = false;
          // Return focus to the avatar before the native dialog takes focus.
          trigger.current?.focus();
          onSettings();
        }}>
        <Menu.Item className="chat-menu-item" onSelect={() => { openSettings.current = true; }}>
          <ChatIcon name="settings" /> {t('Settings')}
        </Menu.Item>
        {providers && <ProviderMenu options={providers} container={container} />}
        {routes && <RouteSubmenu routes={routes} container={container} />}
        {account?.onLogout && <Menu.Item className="chat-menu-item" disabled={account.busy} onSelect={account.onLogout}>
          <ChatIcon name="logout" /> {t('Log out')}
        </Menu.Item>}
      </Menu.Content>
    </Menu.Portal>}
  </Menu.Root>;
}

function HistoryRow({ item, active, phase, container, pinButtonId, onOpen, onPin, onDelete, onExport }: {
  item: Conversation; active: boolean; phase?: 'running' | 'input'; container: HTMLDivElement | null; pinButtonId: string;
  onOpen: () => void; onPin: () => void; onDelete: () => void; onExport: () => void;
}) {
  const { t } = useAppTranslation();
  const title = conversationTitle(item, t('Conversation'));
  const indicator = phase ?? (item.metadata?.schedule ? 'scheduled' : undefined);
  const pinned = item.metadata?.pinned === true;
  const action = t(pinned ? 'Unpin' : 'Pin');
  const icon = pinned ? 'unpin' : 'pin';
  return <li className="chat-history-row" data-current={active || undefined}>
    <Button variant="subtle" className="chat-history-link" aria-current={active ? 'true' : undefined}
      title={title} aria-description={indicator === 'scheduled' ? t('Scheduled') : undefined} onClick={onOpen}>{title}</Button>
    {indicator && <span className="chat-history-run" aria-hidden="true" data-phase={indicator}>
      {indicator === 'running' ? <span className="chat-spinner" /> : <ChatIcon name={indicator === 'input' ? 'attention' : 'timer'} />}
    </span>}
    <div className="chat-row-actions">
      <Tooltip content={action}><button id={pinButtonId} type="button" className="chat-row-button" aria-label={t(pinned ? 'Unpin {{title}}' : 'Pin {{title}}', { title })} onClick={onPin}>
        <ChatIcon name={icon} />
      </button></Tooltip>
      <Menu.Root modal={false}>
        <Tooltip content={t('More actions')}><Menu.Trigger type="button" className="chat-row-button chat-menu-trigger" aria-label={t('More actions for {{title}}', { title })}>
          <ChatIcon name="more" />
        </Menu.Trigger></Tooltip>
        {container && <Menu.Portal container={container}>
          <Menu.Content className="chat-menu" align="end" sideOffset={4} collisionPadding={8} hideWhenDetached>
            <Menu.Item className="chat-menu-item" onSelect={onExport}><ChatIcon name="download" /> {t('Export')}</Menu.Item>
            <Menu.Item className="chat-menu-item" onSelect={onPin}><ChatIcon name={icon} /> {action}</Menu.Item>
            <Menu.Item className="chat-menu-item" data-danger disabled={!!phase} onSelect={onDelete}><ChatIcon name="trash" /> {t('Delete')}</Menu.Item>
          </Menu.Content>
        </Menu.Portal>}
      </Menu.Root>
    </div>
  </li>;
}

export function ChatNavigation({ appName, expanded, history, searchHistory, active, runs, account, container, view, onView, pinnedViews, onToggleViewPin, toggle, onNew, onOpen, onPin, onDelete, onSettings, routes, providers, transfer }: {
  appName: string; expanded: boolean; history: Conversation[]; active: string; account?: ChatAccount; container: HTMLDivElement | null;
  runs: ReadonlyMap<string, { phase: 'running' | 'input' }>;
  searchHistory: SearchHistory;
  view: ChatView; onView: (view: ChatView) => void;
  pinnedViews: readonly PinnableView[]; onToggleViewPin: (view: PinnableView) => void;
  toggle: () => void; onNew: () => void; onOpen: (item: Conversation) => void; onPin: (id: string) => void;
  onDelete: (id: string) => void; onSettings: () => void; routes?: RouteMenu; providers?: ProviderMenuOptions;
  transfer: ConversationTransferActions;
}) {
  const { t } = useAppTranslation();
  const agentsEnabled = !!useAgents();
  const panelId = useId();
  const searchId = useId();
  const [searchOpen, setSearchOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const canImport = !!transfer.onImport && !transfer.importing;
  const toggleButton = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    document.getElementById(pendingFocus.current)?.focus();
    pendingFocus.current = undefined;
  }, [history]);

  const ordered = expanded ? [...history].sort(newestFirst) : [];
  const searchLabel = t('Search chats');
  function group(label: string, records: Conversation[]) {
    if (!records.length) return null;
    return <section className="chat-history-group">
      <h3>{label}</h3>
      <ul aria-label={label}>
        {records.map((item) => {
          const pinButtonId = `${panelId}-pin-${item.id}`;
          return <HistoryRow key={item.id} item={item} active={item.id === active} phase={runs.get(item.id)?.phase} container={container}
            pinButtonId={pinButtonId} onOpen={() => onOpen(item)} onExport={() => transfer.onExport(item.id)} onPin={() => {
              pendingFocus.current = pinButtonId;
              onPin(item.id);
            }} onDelete={() => { onDelete(item.id); toggleButton.current?.focus(); }} />;
        })}
      </ul>
    </section>;
  }

  return <>
    <nav className="chat-nav" aria-label={t('Chat navigation')}>
      <Tooltip content={t(expanded ? 'Hide chat history' : 'Show chat history')}><button ref={toggleButton} type="button" className="chat-rail-button" aria-label={t('Toggle navigation')} aria-expanded={expanded}
        aria-controls={panelId} onClick={toggle}>
        <ChatIcon name="sidebar" />
      </button></Tooltip>
      <Tooltip content={t('New chat')}><button type="button" className="chat-rail-button" aria-label={t('New chat')} onClick={onNew}>
        <ChatIcon name="compose" />
      </button></Tooltip>
      {([['images', 'Images', 'images'], ['videos', 'Videos', 'videos'], ['transcriptions', 'Transcriptions', 'mic'], ['speech', 'Speech', 'audio'],
        ['agents', 'Agents', 'agents'], ['skills', 'Skills', 'docs'], ['mcp', 'Model Context', 'mcp']] as const)
        .filter(([key]) => key !== 'agents' || agentsEnabled).map(([key, label, icon]) =>
        <Tooltip key={key} content={t(label)}><button type="button" className="chat-rail-button" aria-label={t(label)} aria-current={view === key ? 'page' : undefined}
          onClick={() => onView(key)}><ChatIcon name={icon} /></button></Tooltip>)}
      <MorePagesMenu view={view} pinnedViews={pinnedViews} onView={onView} onToggleViewPin={onToggleViewPin} container={container} />
      {pinnableViews.filter(key => pinnedViews.includes(key)).map(key => {
        const { label, icon } = pinnablePages[key];
        return <Tooltip key={key} content={t(label)}><button type="button" className="chat-rail-button" aria-label={t(label)}
          aria-current={view === key ? 'page' : undefined} onClick={() => onView(key)}><ChatIcon name={icon} /></button></Tooltip>;
      })}
      <AccountMenu account={account} onSettings={onSettings} container={container} routes={routes} providers={providers} />
    </nav>
    <aside id={panelId} className="chat-history-panel" aria-label={t('Chat history')} hidden={!expanded}
      data-drop-active={dragging && canImport || undefined}
      onDragEnter={event => {
        if (!canImport || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dragDepth.current++;
        setDragging(true);
      }} onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = canImport ? 'copy' : 'none';
      }} onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }} onDrop={event => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        if (canImport) transfer.onImport?.(Array.from(event.dataTransfer.files));
      }}>
      <header className="chat-history-header">
        <h2>{appName}</h2>
        {expanded && <Tooltip content={searchLabel} side="bottom">
          <button type="button" className="chat-rail-button" aria-label={searchLabel} aria-haspopup="dialog"
            aria-controls={searchOpen ? searchId : undefined} onClick={event => {
              // Set the return focus target even on browsers that don't focus clicked buttons.
              event.currentTarget.focus();
              setSearchOpen(true);
            }}><ChatIcon name="search" /></button>
        </Tooltip>}
      </header>
      <p className="chat-history-transfer-status" role="status">{transfer.notice}</p>
      <div className="chat-history-scroll" onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as HTMLElement).closest('[role=menu]')) {
          toggle();
          toggleButton.current?.focus();
        }
      }}>
        {group(t('Pinned'), ordered.filter(item => item.metadata?.pinned === true))}
        {group(t('Recent'), ordered.filter(item => item.metadata?.pinned !== true))}
        {!history.length && <p>{t('No conversations yet.')}</p>}
      </div>
    </aside>
    {searchOpen && <ChatHistorySearch id={searchId} history={history} active={active} search={searchHistory}
      onOpen={onOpen} onClose={() => setSearchOpen(false)} />}
  </>;
}
