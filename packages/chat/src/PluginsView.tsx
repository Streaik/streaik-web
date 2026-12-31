import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Tooltip } from '@streaik/themes';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { exportPluginZip, importPluginFolder, importPluginZip, matchesPlugin, pluginIconPath, pluginSchema, pluginTitle } from './agentPlugins';
import { PluginIcon } from './PluginIcon';
import type { InstalledPlugin } from './agentPlugins';
import { CatalogMark } from './CatalogMark';
import { ChatIcon } from './ChatIcon';
import { CatalogDownload, downloadBlob } from './CatalogDownload';
import { pluginsZip } from './catalogArchives';
import { publicWebUrl } from './favicons';
import { useAppTranslation } from './i18n';
import type { McpServerRecord } from './mcpConfiguration';
import { PluginEditor } from './PluginEditor';
import { ProtocolLinks } from './ProtocolLinks';
import { SkillDialog, skillError } from './SkillDialogs';
import type { LocalSkill } from './skillBundles';
import type { AgentPlugins } from './useAgentPlugins';
import './plugins.css';

type Action = { kind: 'new' } | { kind: 'edit' | 'delete'; plugin: InstalledPlugin };

function PluginCard({ plugin, busy, menuContainer, onEdit, onDelete, onDownload }: {
  plugin: InstalledPlugin; busy: boolean; menuContainer: HTMLDivElement | null;
  onEdit: (opener: HTMLElement) => void; onDelete: (opener: HTMLElement) => void; onDownload: () => void;
}) {
  const { t } = useAppTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const pendingDelete = useRef(false);
  const { version, description, homepage, repository, privacyPolicyUrl, termsOfServiceUrl } = plugin.manifest;
  const name = pluginTitle(plugin.manifest);
  const icon = plugin.manifest.$schema === pluginSchema ? plugin.files.find(file => file.path === pluginIconPath)?.data : undefined;
  const links = [[homepage, 'Homepage', 'website'], [repository, 'Repository', 'link'],
    [privacyPolicyUrl, 'Publisher privacy policy', 'link'], [termsOfServiceUrl, 'Publisher terms of service', 'docs']] as const;
  const unsupportedServers = plugin.servers.filter(([, server]) => server.type !== 'streamable-http');

  return <article className="catalog-card agent-card" aria-label={name}>
    <header className="plugin-card-header">
      <div className="agent-card-header">
        <div className="catalog-card-title"><PluginIcon data={icon} fallback={<CatalogMark provider="" name={name} />} />
          <div><h2>{name}</h2>{version && <p>{version}</p>}</div>
        </div>
        <div className="agent-card-actions"><Menu.Root modal={false}>
          <Tooltip content={t('More actions')}><Menu.Trigger ref={trigger} type="button" className="chat-row-button"
            aria-label={t('More actions for {{title}}', { title: name })}><ChatIcon name="moreVertical" /></Menu.Trigger></Tooltip>
          {menuContainer && <Menu.Portal container={menuContainer}>
            <Menu.Content className="chat-menu" align="end" sideOffset={4} collisionPadding={8} hideWhenDetached
              onCloseAutoFocus={event => {
                const button = trigger.current;
                if (!pendingDelete.current || !button) return;
                pendingDelete.current = false; event.preventDefault(); button.focus(); onDelete(button);
              }}>
              <Menu.Item className="chat-menu-item" data-danger aria-haspopup="dialog" onSelect={() => { pendingDelete.current = true; }}>
                <ChatIcon name="trash" />{t('Delete')}
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>}
        </Menu.Root></div>
      </div>
      <div className="catalog-badges">
        <span className="catalog-type-badge"><ChatIcon name="docs" />{t('{{count, number}} skills', { count: plugin.skills.length })}</span>
        <span className="catalog-type-badge"><ChatIcon name="mcp" />{t('{{count, number}} Model Context', { count: plugin.servers.length })}</span>
      </div>
    </header>
    {description && <p className="catalog-description">{description}</p>}
    {(plugin.diagnostics.length > 0 || unsupportedServers.length > 0) &&
      <details><summary>{t('Package diagnostics')}</summary><ul>{plugin.diagnostics.map((issue, index) => <li key={index}>{t(issue)}</li>)}
        {unsupportedServers.map(([name, server]) => <li key={name}>{t('{{name}}: {{transport}} is not supported in the browser.', { name, transport: server.type })}</li>)}
      </ul></details>}
    <footer className="catalog-links">
      <Tooltip content={t('Edit')}><button type="button" className="chat-row-button" aria-label={t('Edit')} onClick={event => onEdit(event.currentTarget)}><ChatIcon name="edit" /></button></Tooltip>
      <Tooltip content={t('Download ZIP')}><button type="button" className="chat-row-button" aria-label={t('Download ZIP')} disabled={busy}
        onClick={onDownload}><ChatIcon name="download" /></button></Tooltip>
      {links.map(([value, label, icon]) => {
        const url = value && publicWebUrl(value);
        return url && <Tooltip key={label} content={t(label)}><a href={url.href} target="_blank" rel="noopener noreferrer" aria-label={t(label)}>
          <ChatIcon name={icon} />
        </a></Tooltip>;
      })}
    </footer>
  </article>;
}

export function PluginsView({ store, skills, installedMcp, toolbar, menuContainer, onChanged }: {
  store: AgentPlugins; skills: readonly LocalSkill[]; installedMcp: readonly McpServerRecord[];
  toolbar: HTMLDivElement | null; menuContainer: HTMLDivElement | null; onChanged: (id: string) => void;
}) {
  const { t } = useAppTranslation();
  const [query, setQuery] = useState('');
  const [action, setAction] = useState<Action>();
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const dragDepth = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const pendingCreate = useRef(false);
  const add = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const zip = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const job = useRef<AbortController | null>(null);
  const hasPlugins = store.items.length > 0;
  if (!hasPlugins && query) setQuery('');

  useEffect(() => () => { job.current?.abort(); job.current = null; }, []);
  useLayoutEffect(() => {
    if (action || !opener.current) return;
    const target = opener.current; opener.current = null;
    if (target.isConnected) target.focus();
    else (search.current ?? add.current)?.focus();
  }, [action]);

  function open(next: Action, target: HTMLElement) { opener.current = target; setAction(next); setError(''); }
  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (job.current) return;
    const controller = new AbortController(); job.current = controller;
    setBusy(true); setError(''); setNotice('');
    try { await work(controller.signal); }
    catch (issue) { if (!controller.signal.aborted) setError(skillError(issue)); }
    finally { if (job.current === controller) { job.current = null; setBusy(false); } }
  }
  function ingest(files: File[], directory = false) {
    if (!store.ready || !files.length) return;
    void run(async signal => {
      for (const file of directory ? [undefined] : files) {
        const plugin = file ? await importPluginZip(file, signal) : await importPluginFolder(files);
        signal.throwIfAborted();
        await store.save(plugin);
        setNotice(t('Imported {{name}}. Review it before enabling it in chat.', { name: pluginTitle(plugin.manifest) }));
      }
    });
  }

  const plus = <Menu.Root modal={false}>
    <Menu.Trigger asChild><Button ref={add} variant="primary" className="agent-create" disabled={!store.ready || busy}
      aria-label={t('Add plugin')} title={t('Add plugin')}><ChatIcon name="add" /></Button></Menu.Trigger>
    {menuContainer && <Menu.Portal container={menuContainer}><Menu.Content className="chat-menu" align="end" sideOffset={4}
      onCloseAutoFocus={event => {
        if (!pendingCreate.current || !add.current) return;
        pendingCreate.current = false; event.preventDefault(); add.current.focus(); open({ kind: 'new' }, add.current);
      }}>
      <Menu.Item className="chat-menu-item" onSelect={() => { pendingCreate.current = true; }}><ChatIcon name="add" />{t('New')}</Menu.Item>
      <Menu.Item className="chat-menu-item" onSelect={() => zip.current?.click()}><ChatIcon name="attachment" />{t('Import ZIP')}</Menu.Item>
      <Menu.Item className="chat-menu-item" onSelect={() => folder.current?.click()}>{t('Import folder')}</Menu.Item>
    </Menu.Content></Menu.Portal>}
  </Menu.Root>;
  const results = store.items.filter(plugin => matchesPlugin(plugin, query));
  return <section className="catalog-content plugin-library" aria-labelledby="plugins-title" data-dragging={dragging || undefined}
    onDragEnter={event => {
      if (action || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); dragDepth.current++; setDragging(true);
    }} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = action ? 'none' : 'copy'; } }}
    onDragLeave={() => { if (dragDepth.current > 0 && --dragDepth.current === 0) setDragging(false); }}
    onDrop={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); dragDepth.current = 0; setDragging(false); if (!action) ingest(Array.from(event.dataTransfer.files)); } }}>
    {toolbar && createPortal(plus, toolbar)}
    <header className="catalog-overview-header"><h1 id="plugins-title">{t('Plugins')}</h1><ProtocolLinks protocol="plugins" /></header>
    {(!toolbar || hasPlugins) && <div className="catalog-search-toolbar">{!toolbar && plus}
      {hasPlugins && <input ref={search} className="ui-input agent-input" type="search" aria-label={t('Search plugins')} placeholder={t('Search...')}
        value={query} onChange={event => setQuery(event.currentTarget.value)} />}
      {hasPlugins && <CatalogDownload filename="plugins.zip" disabled={!store.ready || busy} build={() => pluginsZip(store.items)} />}
    </div>}
    <input ref={zip} hidden type="file" accept=".zip,application/zip" multiple aria-label={t('Plugin ZIP')} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; ingest(files);
    }} />
    <input ref={folder} hidden type="file" {...{ webkitdirectory: '' }} aria-label={t('Plugin folder')} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; ingest(files, true);
    }} />
    {(store.notice || notice || busy) && <p role="status" className="chat-notice">{busy ? t('Working…') : [store.notice && t(store.notice), notice].filter(Boolean).join(' ')}</p>}
    {error && <p className="chat-error" role="alert">{t(error)}</p>}
    {!store.ready && !store.notice && <p role="status">{t('Loading local plugins…')}</p>}
    {store.ready && hasPlugins && !results.length && <p>{t('No matching plugins.')}</p>}
    {results.length > 0 && <div className="catalog-grid">{results.map(plugin => <PluginCard key={plugin.id} plugin={plugin} busy={busy} menuContainer={menuContainer}
      onEdit={target => open({ kind: 'edit', plugin }, target)} onDelete={target => open({ kind: 'delete', plugin }, target)}
      onDownload={() => void run(async signal => {
        const blob = await exportPluginZip(plugin); signal.throwIfAborted();
        downloadBlob(blob, `${plugin.manifest.name}.zip`);
      })} />)}</div>}
    {(action?.kind === 'new' || action?.kind === 'edit') && <PluginEditor plugin={action.kind === 'edit' ? action.plugin : undefined}
      skills={skills} installedMcp={installedMcp} close={() => setAction(undefined)} save={async value => {
        const id = action.kind === 'edit' ? action.plugin.id : undefined;
        await store.save(value, id);
        if (id) onChanged(id);
        setNotice(t('Saved {{name}}.', { name: pluginTitle(value.manifest) }));
      }} />}
    {action?.kind === 'delete' && <SkillDialog title={t('Delete plugin')} onClose={() => setAction(undefined)}>
      <p className="skill-panel">{t('Delete {{name}} from this browser?', { name: pluginTitle(action.plugin.manifest) })}</p>
      {error && <p className="chat-error" role="alert">{t(error)}</p>}
      <div className="agent-actions"><Button onClick={() => setAction(undefined)}>{t('Cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => void run(async () => {
          await store.remove(action.plugin.id); onChanged(action.plugin.id); setAction(undefined);
        })}>{t('Delete')}</Button></div>
    </SkillDialog>}
  </section>;
}
