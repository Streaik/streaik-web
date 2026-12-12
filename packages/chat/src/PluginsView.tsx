import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Tooltip } from '@streaik/themes';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { exportPluginZip, importPluginFolder, importPluginZip, matchesPlugin } from './agentPlugins';
import type { InstalledPlugin } from './agentPlugins';
import { CatalogMark } from './CatalogMark';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import type { McpServerRecord } from './mcpConfiguration';
import { PluginEditor } from './PluginEditor';
import { ProtocolLinks } from './ProtocolLinks';
import { SkillDialog, skillError } from './SkillDialogs';
import type { LocalSkill } from './skillBundles';
import type { AgentPlugins } from './useAgentPlugins';
import './skills.css';
import './plugins.css';

type Action = { kind: 'new' } | { kind: 'edit' | 'delete'; plugin: InstalledPlugin };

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
        setNotice(t('Imported {{name}}. Review it before enabling it in chat.', { name: plugin.manifest.name }));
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
    {results.length > 0 && <div className="catalog-grid">{results.map(plugin => <article className="catalog-card agent-card" key={plugin.id} aria-label={plugin.manifest.name}>
      <header className="agent-card-header"><div className="catalog-card-title"><CatalogMark provider="" name={plugin.manifest.name} />
        <div><h2>{plugin.manifest.name}</h2>{plugin.manifest.version && <p>{plugin.manifest.version}</p>}</div></div>
        <div className="agent-card-actions">
          <Tooltip content={t('Edit')}><button type="button" className="chat-row-button" aria-label={t('Edit')} onClick={event => open({ kind: 'edit', plugin }, event.currentTarget)}><ChatIcon name="edit" /></button></Tooltip>
          <Tooltip content={t('Download ZIP')}><button type="button" className="chat-row-button" aria-label={t('Download ZIP')} disabled={busy} onClick={() => void run(async signal => {
            const blob = await exportPluginZip(plugin); signal.throwIfAborted();
            const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${plugin.manifest.name}.zip`;
            a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
          })}><ChatIcon name="download" /></button></Tooltip>
          <Tooltip content={t('Delete')}><button type="button" className="chat-row-button" aria-label={t('Delete')} onClick={event => open({ kind: 'delete', plugin }, event.currentTarget)}><ChatIcon name="trash" /></button></Tooltip>
        </div>
      </header>
      {plugin.manifest.description && <p className="skill-card-description">{plugin.manifest.description}</p>}
      <p className="agent-hint">{t('Skills')}: {plugin.skills.length} · {t('MCP servers')}: {plugin.servers.length}</p>
      {(plugin.diagnostics.length > 0 || plugin.servers.some(([, server]) => server.type !== 'streamable-http')) &&
        <details><summary>{t('Package diagnostics')}</summary><ul>{plugin.diagnostics.map((issue, index) => <li key={index}>{t(issue)}</li>)}
          {plugin.servers.filter(([, server]) => server.type !== 'streamable-http').map(([name, server]) => <li key={name}>{t('{{name}}: {{transport}} is not supported in the browser.', { name, transport: server.type })}</li>)}
        </ul></details>}
    </article>)}</div>}
    {(action?.kind === 'new' || action?.kind === 'edit') && <PluginEditor plugin={action.kind === 'edit' ? action.plugin : undefined}
      skills={skills} installedMcp={installedMcp} close={() => setAction(undefined)} save={async value => {
        const id = action.kind === 'edit' ? action.plugin.id : undefined;
        await store.save(value, id);
        if (id) onChanged(id);
        setNotice(t('Saved {{name}}.', { name: value.manifest.name }));
      }} />}
    {action?.kind === 'delete' && <SkillDialog title={t('Delete plugin')} onClose={() => setAction(undefined)}>
      <p className="skill-panel">{t('Delete {{name}} from this browser?', { name: action.plugin.manifest.name })}</p>
      {error && <p className="chat-error" role="alert">{t(error)}</p>}
      <div className="agent-actions"><Button onClick={() => setAction(undefined)}>{t('Cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => void run(async () => {
          await store.remove(action.plugin.id); onChanged(action.plugin.id); setAction(undefined);
        })}>{t('Delete')}</Button></div>
    </SkillDialog>}
  </section>;
}
