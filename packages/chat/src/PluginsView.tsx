import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Tooltip } from '@streaik/themes';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { editPlugin, exportPluginZip, importPluginFolder, importPluginZip, matchesPlugin, pluginMcpSchema, pluginSchema } from './agentPlugins';
import type { AgentPlugin, InstalledPlugin } from './agentPlugins';
import { CatalogMark } from './CatalogMark';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import type { McpServerRecord } from './mcpConfiguration';
import { ProtocolLinks } from './ProtocolLinks';
import { SkillDialog, skillError } from './SkillDialogs';
import { defaultSkillVersion } from './skillBundles';
import type { LocalSkill, SkillBundle } from './skillBundles';
import type { AgentPlugins } from './useAgentPlugins';
import './skills.css';
import './plugins.css';

function PluginEditor({ plugin, skills, installedMcp, save, close }: {
  plugin?: InstalledPlugin; skills: readonly LocalSkill[]; installedMcp: readonly McpServerRecord[];
  save: (value: AgentPlugin) => Promise<void>; close: () => void;
}) {
  const { t } = useAppTranslation();
  const [name, setName] = useState(plugin?.manifest.name ?? '');
  const [description, setDescription] = useState(plugin?.manifest.description ?? '');
  const [version, setVersion] = useState(plugin?.manifest.version ?? '');
  const [bundles, setBundles] = useState<SkillBundle[]>(plugin?.skills ?? []);
  const [skillId, setSkillId] = useState('');
  const [skillVersion, setSkillVersion] = useState<number>();
  const [config, setConfig] = useState(() => plugin?.servers.length ? JSON.stringify(Object.fromEntries(plugin.servers), null, 2) : '');
  const [serverName, setServerName] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const selected = skills.find(skill => skill.id === skillId);

  function servers() {
    const value: unknown = config.trim() ? JSON.parse(config) : {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('MCP servers must be a JSON object.');
    return value as Record<string, unknown>;
  }

  function addServer(title: string, url: string) {
    try {
      const entries = servers();
      const key = title.trim() || 'server';
      if (Object.hasOwn(entries, key)) throw new Error('An MCP server with this name already exists.');
      setConfig(JSON.stringify({ ...entries, [key]: { type: 'streamable-http', url: url.trim() } }, null, 2));
      setServerName(''); setServerUrl(''); setError('');
    } catch (issue) { setError(skillError(issue)); }
  }

  return <SkillDialog title={t(plugin ? 'Edit plugin' : 'Create plugin')} onClose={close}>
    <form className="agent-form" noValidate onSubmit={event => {
      event.preventDefault();
      if (saving) return;
      setError(''); setSaving(true);
      void (async () => {
        const pending = serverUrl.trim();
        const entries = servers();
        if (pending) {
          const key = serverName.trim() || 'server';
          if (Object.hasOwn(entries, key)) throw new Error('An MCP server with this name already exists.');
          Object.defineProperty(entries, key, { enumerable: true, value: { type: 'streamable-http', url: pending } });
        }
        const manifest = { ...plugin?.manifest, $schema: pluginSchema, name: name.trim() } as AgentPlugin['manifest'];
        if (description !== '') manifest.description = description;
        else delete manifest.description;
        if (version !== '') manifest.version = version;
        else delete manifest.version;
        await save(await editPlugin(manifest, bundles, config.trim() || pending ? { $schema: pluginMcpSchema, mcpServers: entries } : undefined, plugin));
        close();
      })().catch(issue => { setError(skillError(issue)); setSaving(false); });
    }}>
      <fieldset className="skill-fields plugin-fields" disabled={saving}>
        <label>{t('Name')}<input value={name} maxLength={64} placeholder="weekly-digest" onChange={event => setName(event.currentTarget.value)} /></label>
        <label>{t('Description')}<textarea rows={2} value={description} onChange={event => setDescription(event.currentTarget.value)} /></label>
        <label>{t('Version')}<input value={version} placeholder="1.0.0" onChange={event => setVersion(event.currentTarget.value)} /></label>
        <h3>{t('Skills')}</h3>
        <p className="agent-hint">{t('Selected skill versions are copied into this plugin, including their files.')}</p>
        {bundles.length > 0 && <ul className="skill-file-list">{bundles.map(bundle => <li key={bundle.metadata.name}>
          <span>{bundle.metadata.name}</span><Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: bundle.metadata.name })}
            onClick={() => setBundles(bundles.filter(item => item !== bundle))}><ChatIcon name="trash" /></Button>
        </li>)}</ul>}
        {skills.length > 0 && <div className="plugin-inline">
          <label>{t('Local skill')}<select value={skillId} onChange={event => {
            const id = event.currentTarget.value; setSkillId(id); setSkillVersion(skills.find(skill => skill.id === id)?.defaultVersion);
          }}><option value="">{t('Select a skill')}</option>{skills.map(skill => <option key={skill.id} value={skill.id}>{defaultSkillVersion(skill).metadata.name}</option>)}</select></label>
          {selected && <label>{t('Skill version')}<select value={skillVersion} onChange={event => setSkillVersion(Number(event.currentTarget.value))}>
            {selected.versions.map(item => <option key={item.version} value={item.version}>{item.version}</option>)}
          </select></label>}
          <Button type="button" disabled={!selected} onClick={() => {
            const bundle = selected?.versions.find(item => item.version === skillVersion);
            if (!bundle) return;
            setBundles([...bundles.filter(item => item.metadata.name !== bundle.metadata.name), bundle]); setSkillId('');
          }}>{t('Add skill')}</Button>
        </div>}
        {skills.length === 0 && bundles.length === 0 && <p className="agent-hint">{t('Create or import a skill in Skills to add it here.')}</p>}
        <h3>{t('MCP servers')}</h3>
        <p className="agent-hint">{t('Add an endpoint without credentials. Streaik connects when you enable the plugin in Chat Settings.')}</p>
        {installedMcp.length > 0 && <label>{t('Use an installed MCP endpoint')}<select value="" onChange={event => {
          const record = installedMcp.find(item => item.id === event.currentTarget.value);
          if (record) { setServerUrl(record.endpoint); setServerName(record.title); }
        }}><option value="">{t('Select a server')}</option>{installedMcp.map(record => <option key={record.id} value={record.id}>{record.title}</option>)}</select></label>}
        <div className="plugin-inline">
          <label>{t('Server name')}<input value={serverName} onChange={event => setServerName(event.currentTarget.value)} /></label>
          <label>{t('Endpoint URL')}<input type="url" value={serverUrl} placeholder="https://example.com/mcp" onChange={event => setServerUrl(event.currentTarget.value)} /></label>
          <Button type="button" disabled={!serverUrl.trim()} onClick={() => addServer(serverName, serverUrl)}>{t('Add server')}</Button>
        </div>
        {(() => {
          try {
            const list = Object.keys(servers());
            return list.length > 0 && <ul className="skill-file-list">{list.map(key => <li key={key}><span>{key}</span>
              <Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: key })} onClick={() => {
                const next = servers(); delete next[key]; setConfig(Object.keys(next).length ? JSON.stringify(next, null, 2) : '');
              }}><ChatIcon name="trash" /></Button></li>)}</ul>;
          } catch { return null; }
        })()}
        <details><summary>{t('Advanced MCP configuration')}</summary>
          <label>{t('MCP servers JSON')}<textarea className="skill-markdown-input" rows={5} spellCheck={false} value={config}
            placeholder="{}" onChange={event => setConfig(event.currentTarget.value)} /></label>
        </details>
      </fieldset>
      {error && <p className="chat-error agent-save-error" role="alert">{t(error)}</p>}
      <div className="agent-actions"><Button type="button" disabled={saving} onClick={close}>{t('Cancel')}</Button>
        <Button type="submit" disabled={saving} variant="primary">{t(plugin ? 'Save' : 'Create')}</Button></div>
    </form>
  </SkillDialog>;
}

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
  useEffect(() => () => { job.current?.abort(); job.current = null; }, []);
  useLayoutEffect(() => {
    if (action || !opener.current) return;
    const target = opener.current; opener.current = null;
    if (target.isConnected) target.focus();
    else search.current?.focus();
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
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); dragDepth.current++; setDragging(true);
    }} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } }}
    onDragLeave={() => { if (dragDepth.current > 0 && --dragDepth.current === 0) setDragging(false); }}
    onDrop={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); dragDepth.current = 0; setDragging(false); ingest(Array.from(event.dataTransfer.files)); } }}>
    {toolbar && createPortal(plus, toolbar)}
    <header className="catalog-overview-header"><h1 id="plugins-title">{t('Plugins')}</h1><ProtocolLinks protocol="plugins" /></header>
    <div className="catalog-search-toolbar">{!toolbar && plus}
      <input ref={search} className="ui-input agent-input" type="search" aria-label={t('Search plugins')} placeholder={t('Search...')}
        value={query} onChange={event => setQuery(event.currentTarget.value)} />
      <input ref={zip} hidden type="file" accept=".zip,application/zip" multiple aria-label={t('Plugin ZIP')} onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; ingest(files);
      }} />
      <input ref={folder} hidden type="file" {...{ webkitdirectory: '' }} aria-label={t('Plugin folder')} onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; ingest(files, true);
      }} />
    </div>
    <p className="agent-hint">{t('Drop a plugin ZIP here or use the add menu.')}</p>
    {(store.notice || notice || busy) && <p role="status" className="chat-notice">{busy ? t('Working…') : [store.notice && t(store.notice), notice].filter(Boolean).join(' ')}</p>}
    {error && <p className="chat-error" role="alert">{t(error)}</p>}
    {!store.ready && !store.notice && <p role="status">{t('Loading local plugins…')}</p>}
    {store.ready && !results.length && <p>{t(query.trim() ? 'No matching plugins.' : 'No plugins installed.')}</p>}
    <div className="catalog-grid">{results.map(plugin => <article className="catalog-card agent-card" key={plugin.id} aria-label={plugin.manifest.name}>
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
    </article>)}</div>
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
