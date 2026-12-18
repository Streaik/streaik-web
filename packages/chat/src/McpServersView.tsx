import { Button, Switch, Tooltip, useColorScheme } from '@streaik/themes';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CatalogMark } from './CatalogMark';
import { ChatIcon } from './ChatIcon';
import { DialogTabs } from './DialogTabs';
import { websiteFavicon } from './favicons';
import { useAppTranslation } from './i18n';
import { mcpAppAuth, mcpOAuthEligible, mcpRegistryAuth, preferredMcpRemote } from './mcp';
import type { McpCatalogServer, McpOptions } from './mcp';
import { mcpEndpoint, mcpHasSecretHeaders, mcpHeaderFields, resolveMcpHeaders } from './mcpConfiguration';
import type { McpHeaderRow, McpServerRecord } from './mcpConfiguration';
import { ProtocolLinks } from './ProtocolLinks';
import { useCatalogSearch } from './useCatalogSearch';
import { backgroundMcpLookupPageLimit, mcpArtworkUrls, useMcpRegistry } from './useMcpRegistry';
import type { McpSelection, McpServers } from './useMcpServers';
import { VersionBadge } from './VersionBadge';
import './mcpServers.css';

export type McpEditorTarget = { record?: McpServerRecord; installing?: boolean };

function McpDialog({ title, close, wide, children }: { title: string; close: () => void; wide?: boolean; children: (closeDialog: () => void) => ReactNode }) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeDialog = () => dialog.current?.close();
  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  return <dialog ref={dialog} className={wide ? 'chat-settings mcp-dialog mcp-catalog-dialog' : 'chat-settings mcp-dialog'} aria-labelledby={id}
    onClose={event => { event.stopPropagation(); close(); }}>
    <header className="chat-settings-header"><h2 id={id}>{title}</h2>
      <Button type="button" variant="subtle" className="chat-close" aria-label={t('Close')} onClick={closeDialog}><ChatIcon name="close" /></Button>
    </header>
    {children(closeDialog)}
  </dialog>;
}

const invalidMcpUrl = 'Enter an HTTPS MCP URL, or an HTTP URL on localhost, without credentials, a query, or a fragment.';

function McpEndpointFields({ name, url, onName, onUrl }: { name: string; url: string; onName?: (value: string) => void; onUrl?: (value: string) => void }) {
  const { t } = useAppTranslation();
  return <>
    {onName && <label>{t('Name')}<input value={name} onChange={event => onName(event.currentTarget.value)} maxLength={160} /></label>}
    <label>{t('URL')}<input type="url" required value={url} readOnly={!onUrl} onChange={event => onUrl?.(event.currentTarget.value)} maxLength={2048} /></label>
  </>;
}

/** Edit an agent declaration without installing the endpoint or handling credentials. */
export function McpEndpointEditor({ initial, save, close }: {
  initial?: { name: string; url: string }; save: (name: string, endpoint: string) => void; close: () => void;
}) {
  const { t } = useAppTranslation();
  const [name, setName] = useState(initial?.name ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [error, setError] = useState('');
  return <McpDialog title={t(initial ? 'Edit MCP URL' : 'Add MCP server')} close={close}>{closeDialog =>
    <form className="chat-settings-section mcp-form" autoComplete="off" onSubmit={event => {
      event.preventDefault(); event.stopPropagation();
      const endpoint = mcpEndpoint(url);
      if (!endpoint) { setError(invalidMcpUrl); return; }
      try { save(name.trim() || new URL(endpoint).host, endpoint); closeDialog(); }
      catch (error) { setError(error instanceof Error ? error.message : 'Could not save the MCP server.'); }
    }}>
      <McpEndpointFields name={name} url={url} onName={initial ? undefined : setName} onUrl={setUrl} />
      {error && <p role="alert" className="chat-error">{t(error)}</p>}
      <div className="mcp-actions"><Button type="button" onClick={closeDialog}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary">{t(initial ? 'Save' : 'Add MCP server')}</Button></div>
    </form>}
  </McpDialog>;
}

export function McpServerEditor({ target, options, store, close }: { target: McpEditorTarget; options?: McpOptions; store: McpServers; close: () => void }) {
  const { t } = useAppTranslation();
  const { record, installing } = target;
  const existing = record && store.credentials(record);
  const declarations = record?.declarations ?? [];
  const [selectedAuth, setAuth] = useState<McpServerRecord['auth'] | undefined>(record &&
    (record.auth === 'oauth' ? 'oauth' : store.auth(record) === 'app' ? 'app' : 'manual'));
  const [title, setTitle] = useState(record?.title ?? '');
  const [url, setUrl] = useState(record?.endpoint ?? '');
  const [fields, setFields] = useState(existing?.fields ?? new Map<string, string>());
  const [rows, setRows] = useState<readonly McpHeaderRow[]>(existing?.rows ?? (record?.extraNames ?? []).map(name => ({ name, value: '' })));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const endpoint = mcpEndpoint(url);
  const appAuth = endpoint ? mcpAppAuth(options, { source: record?.source ?? 'manual', endpoint, declarations }) : undefined;
  const oauth = endpoint && mcpOAuthEligible(options, { source: record?.source ?? 'manual', endpoint, declarations, requiresEntra: record?.requiresEntra });
  const auth = record?.requiresEntra ? 'app' : selectedAuth ?? (appAuth?.ready ? 'app' : 'manual');
  const vaultRequired = auth === 'manual' && (mcpHasSecretHeaders(declarations) || rows.length > 0);
  const canEditSecret = store.vault?.state === 'unlocked';
  const id = useId();

  async function submit(event: FormEvent<HTMLFormElement>, closeDialog: () => void) {
    event.preventDefault(); event.stopPropagation();
    if (saving) return;
    setSaving(true); setError('');
    try {
      if (!endpoint) throw new Error(invalidMcpUrl);
      const extra = rows.filter(row => row.name.trim() || row.value).map(row => ({ ...row, name: row.name.trim() }));
      const defaults = new Map(mcpHeaderFields(declarations, new Map()).map(field => [field.id, field.value]));
      const savedFields = new Map([...fields].filter(([key, value]) => defaults.has(key) && value !== defaults.get(key)));
      if (auth === 'manual') resolveMcpHeaders(declarations, savedFields, extra);
      else if (auth === 'app' && !appAuth?.ready) throw new Error('App credentials are unavailable. Choose manual headers or update your app credentials.');
      const needsSession = auth === 'manual' && (savedFields.size > 0 || extra.length > 0);
      await store.save({ id: record?.id ?? crypto.randomUUID().slice(0, 12), title: title.trim() || new URL(endpoint).host,
        endpoint, source: record?.source ?? 'manual', registryName: record?.registryName, auth, declarations,
        requiresEntra: record?.requiresEntra, extraNames: auth === 'manual' ? extra.map(row => row.name) : [], needsSession },
      needsSession ? { fields: savedFields, rows: extra } : undefined);
      closeDialog();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save the MCP server.'); }
    finally { setSaving(false); }
  }

  function changeRow(index: number, key: keyof McpHeaderRow, value: string) {
    setRows(rows.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: value } : row));
  }

  return <McpDialog title={t(installing ? 'Install MCP server' : record ? 'Model Context Server' : 'Add MCP server')} close={close}>{closeDialog =>
    <form className="chat-settings-section mcp-form" onSubmit={event => { void submit(event, closeDialog); }} autoComplete="off">
      <McpEndpointFields name={title} url={url} onName={setTitle} onUrl={record ? undefined : setUrl} />
      {!record?.requiresEntra && (appAuth || oauth || auth !== 'manual') && <label>{t('Authentication')}<select value={auth} onChange={event =>
        setAuth(event.target.value === 'oauth' ? 'oauth' : event.target.value === 'app' ? 'app' : 'manual')}>
        {(appAuth || auth === 'app') && <option value="app">{t('Use app credentials')}</option>}
        <option value="manual">{t('Enter headers manually')}</option>
        {(oauth || auth === 'oauth') && <option value="oauth" disabled={!oauth}>{t('OAuth sign-in')}</option>}
      </select></label>}
      {auth === 'app' && !appAuth?.ready && <p role="status">{t('App credentials are unavailable for this server.')}</p>}
      {vaultRequired && !canEditSecret && <p role="status">{t('Enable or unlock the vault in API keys to configure this MCP server.')}</p>}
      {auth === 'manual' && (!vaultRequired || canEditSecret) && <fieldset className="mcp-fields" disabled={saving}>
        <legend>{t('Headers')}</legend>
        {mcpHeaderFields(declarations, fields).map(field => <label key={field.id}>
          {field.label}{field.description && <small>{field.description}</small>}
          {field.choices && !field.fixed ? <select value={field.value} required={field.isRequired} onChange={event => setFields(new Map(fields).set(field.id, event.target.value))}>
            <option value="">{t('Choose a value')}</option>{field.choices.map(value => <option key={value}>{value}</option>)}
          </select> : <input type={field.isSecret ? 'password' : 'text'} autoComplete={field.isSecret ? 'new-password' : 'off'}
            spellCheck={false} required={field.isRequired} readOnly={field.fixed} maxLength={8192} value={field.value}
            onChange={event => setFields(new Map(fields).set(field.id, event.target.value))} />}
        </label>)}
        {rows.map((row, index) => <div className="mcp-header-row" key={index}>
          <label htmlFor={`${id}-name-${index}`}>{t('Header name')}<input id={`${id}-name-${index}`} value={row.name} maxLength={128}
            spellCheck={false} onChange={event => changeRow(index, 'name', event.target.value)} /></label>
          <label htmlFor={`${id}-value-${index}`}>{t('Header value')}<input id={`${id}-value-${index}`} type="password" autoComplete="new-password"
            value={row.value} maxLength={8192} onChange={event => changeRow(index, 'value', event.target.value)} /></label>
          <Button type="button" variant="subtle" aria-label={t('Remove header {{index, number}}', { index: index + 1 })}
            onClick={() => setRows(rows.filter((_, rowIndex) => rowIndex !== index))}><ChatIcon name="trash" /></Button>
        </div>)}
        <Button className="mcp-add-header" variant="subtle" type="button" disabled={!canEditSecret || rows.length >= 24}
          title={!canEditSecret ? t('Enable or unlock the vault in API keys to configure this MCP server.') : undefined} onClick={() => setRows([...rows, { name: '', value: '' }])}>
          <ChatIcon name="add" />{t('Add header')}
        </Button>
      </fieldset>}
      {error && <p role="alert" className="chat-error">{t(error)}</p>}
      <div className="mcp-actions"><Button type="button" onClick={closeDialog}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={saving || store.vault?.busy || (vaultRequired && !canEditSecret) || (auth === 'app' && !appAuth?.ready) ||
          (auth === 'oauth' && !oauth)}>{t(installing ? 'Install server' : 'Save')}</Button>
      </div>
    </form>}
  </McpDialog>;
}

function Configure({ record, disabled, onConfigure }: { record: McpServerRecord; disabled?: boolean; onConfigure: () => void }) {
  const { t } = useAppTranslation();
  const label = t('Configure {{name}}', { name: record.title });
  return <Tooltip content={label}><Button type="button" variant="subtle" className="chat-composer-icon" aria-label={label}
    aria-haspopup="dialog" disabled={disabled} onClick={onConfigure}><ChatIcon name="edit" /></Button></Tooltip>;
}

function OAuthConnection({ record, store, disabled }: { record: McpServerRecord; store: McpServers; disabled: boolean }) {
  const { t } = useAppTranslation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const connected = store.oauthConnected(record);
  return <>
    {error && <small role="alert" className="chat-error">{t(error)}</small>}
    <Button type="button" variant="subtle" disabled={pending || disabled} onClick={async () => {
      setError('');
      if (connected) { store.disconnectOAuth(record); return; }
      setPending(true);
      try { await store.connectOAuth(record); }
      catch (error) { setError(error instanceof Error ? error.message : 'MCP sign-in failed.'); }
      finally { setPending(false); }
    }}>{t(pending ? 'Signing in…' : connected ? 'Disconnect OAuth' : 'Sign in with OAuth')}</Button>
  </>;
}

type ServerSectionsProps = { store: McpServers; options?: McpOptions; locked: boolean; onEdit: (target: McpEditorTarget) => void; onVaultSettings?: () => void };


function installedSearchDocument({ title, endpoint }: McpServerRecord) {
  return { title, text: endpoint };
}

function registrySearchDocument({ title, name, description, remotes }: McpCatalogServer) {
  return { title, text: [name, description, ...remotes.map(remote => remote.endpoint)].join('\n') };
}

function McpCardLink({ href, label, icon }: { href: string; label: string; icon: 'website' | 'link' }) {
  return <Tooltip content={label}><a className="mcp-card-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={label}>
    <ChatIcon name={icon} />
  </a></Tooltip>;
}

export function McpServerCard({ title, version, registryEntry, description = registryEntry?.description, headerAction, endpoint, footerStatus, actions, inDialog, children }: {
  title: string; version?: string; registryEntry?: McpCatalogServer;
  description?: string | null; headerAction?: ReactNode; endpoint?: ReactNode; footerStatus?: ReactNode; actions?: ReactNode; inDialog?: boolean; children?: ReactNode;
}) {
  const { t } = useAppTranslation();
  const scheme = useColorScheme();
  const { websiteUrl, repositoryUrl } = registryEntry ?? {};
  const icons = mcpArtworkUrls(registryEntry, scheme);
  const favicon = websiteFavicon(websiteUrl);
  if (favicon) icons.push(favicon);
  const Heading = inDialog ? 'h3' : 'h2';
  return <article className="catalog-card mcp-card">
    <div className="mcp-card-header">
      <div className="catalog-card-title"><CatalogMark name={title} icons={icons} fallback={<ChatIcon name="mcp" />} />
        <div className="mcp-card-title-details"><Heading>{title}</Heading>
          {version && <VersionBadge version={version} />}
        </div></div>
      {headerAction}
    </div>
    {description && <p>{description}</p>}
    {children}
    {(endpoint || footerStatus || actions || websiteUrl || repositoryUrl) && <div className="mcp-card-footer">
      {endpoint}
      <div className="mcp-card-footer-row">
        {footerStatus}
        <div className="mcp-actions">
          {actions}
          {websiteUrl && <McpCardLink href={websiteUrl} label={t('Website')} icon="website" />}
          {repositoryUrl && <McpCardLink href={repositoryUrl} label={t('Repository')} icon="link" />}
        </div>
      </div>
    </div>}
  </article>;
}

function McpSelectionSwitch({ record, selection, disabled, statusId }: {
  record: McpServerRecord; selection: McpSelection; disabled: boolean; statusId?: string;
}) {
  return <Switch className="mcp-card-toggle" label={record.title} hideLabel checked={selection.entries.some(entry => entry.record === record)}
    aria-describedby={statusId} disabled={disabled || !selection.ready(record)}
    onCheckedChange={checked => selection.set(record, checked)} />;
}

function InstalledServers({ store, options, selection, locked, onEdit, active, byEndpoint, query }: ServerSectionsProps & {
  selection?: McpSelection; active: boolean; byEndpoint: ReadonlyMap<string, McpCatalogServer>; query: string;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const [error, setError] = useState(false);
  const enrichedSearchDocument = useCallback((record: McpServerRecord) => {
    const item = byEndpoint.get(record.endpoint);
    return item ? { title: record.title, text: [record.endpoint, item.title, item.name, item.description].join('\n') }
      : installedSearchDocument(record);
  }, [byEndpoint]);
  const { results, message: searchMessage } = useCatalogSearch(store.records, active ? query : '',
    selection ? enrichedSearchDocument : installedSearchDocument);
  const disabled = locked || !store.available;
  const servers = results.map(record => {
    const entry = selection?.entries.find(entry => entry.record === record);
    const mode = selection?.mode(record) ?? 'client';
    const browserOnly = record.auth === 'oauth' && mode !== 'client';
    const ready = selection ? selection.ready(record) : !!store.connection(record);
    const connecting = ready && mode === 'client' && entry?.state === 'loading';
    const hostname = new URL(record.endpoint).hostname.replace(/\.$/, '');
    const loopback = hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
    const status = browserOnly ? t('OAuth connections use Client mode.') : !ready ? t('Credentials needed') : entry && mode === 'hosted'
      ? t('Selected for Hosted. The Gateway connects when you send a message.') : entry && mode === 'provider' ? loopback
      ? t('Selected for Provider. A remote provider cannot reach localhost; use Client or a local Gateway with Hosted.')
      : t('Selected for Provider. The provider connects when you send a message.')
      : connecting ? t('Connecting…')
      : entry?.state === 'error' ? t('Could not connect. Turn the server off and back on to retry.')
      : entry?.state === 'ready' && !entry.discovery.tools.length && !entry.discovery.hasPrompts && !entry.discovery.hasResources
        ? t('No compatible tools') : undefined;
    const removeLabel = t('Remove {{name}}', { name: record.title });
    const copyUrl = <CopyServerUrl key={record.endpoint} endpoint={record.endpoint} />;
    const vaultLocked = store.auth(record) === 'vault' && store.vault?.state === 'locked';
    const actions = <>
      {record.auth === 'oauth' && mcpOAuthEligible(options, record) && <OAuthConnection record={record} store={store} disabled={disabled} />}
      <Configure record={record} disabled={disabled || vaultLocked} onConfigure={() => onEdit({ record })} />
      <Tooltip content={removeLabel}><Button className="chat-composer-icon" variant="subtle" type="button" disabled={disabled || vaultLocked}
        aria-label={removeLabel} onClick={() => {
          setError(false);
          void store.remove(record.id).catch(() => setError(true));
      }}><ChatIcon name="trash" /></Button></Tooltip>
    </>;
    const statusId = `${id}-${record.id}`;
    const statusText = status && <small id={statusId} className={selection ? 'mcp-card-connection' : undefined} role="status">
      {connecting && <span className="chat-spinner" aria-hidden="true" />}{status}
    </small>;
    const registryEntry = byEndpoint.get(record.endpoint);
    if (!selection) return <McpServerCard key={record.id} title={record.title} registryEntry={registryEntry}
      actions={<>{statusText}{copyUrl}{actions}</>} />;
    return <McpServerCard key={record.id} title={record.title} registryEntry={registryEntry} inDialog
      headerAction={<McpSelectionSwitch record={record} selection={selection} disabled={disabled} statusId={status ? statusId : undefined} />}
      footerStatus={statusText} actions={<>{copyUrl}{actions}</>} />;
  });
  const emptyMessage = searchMessage ?? (query.trim() && (!selection || store.records.length)
    ? 'No matching MCP servers.' : 'No MCP servers installed yet.');
  return <section aria-label={t('Installed')}>
    {error && <p role="alert" className="chat-error">{t('Could not remove this MCP server.')}</p>}
    {servers.length === 0 ? <p role="status">{t(emptyMessage)}</p> : <div className="catalog-grid">{servers}</div>}
  </section>;
}

export function CopyServerUrl({ endpoint }: { endpoint: string }) {
  const { t } = useAppTranslation();
  const [status, setStatus] = useState<'Copied' | 'Copy failed'>();
  return <>
    <small role="status">{status && t(status)}</small>
    <Tooltip content={endpoint}><Button type="button" variant="subtle" className="chat-composer-icon" aria-label={t('Copy server URL')}
      onClick={async () => {
        try { await navigator.clipboard.writeText(endpoint); setStatus('Copied'); }
        catch { setStatus('Copy failed'); }
      }}><ChatIcon name={status === 'Copied' ? 'check' : 'copy'} /></Button></Tooltip>
  </>;
}

type AgentMcpCatalogPicker = { endpoints: ReadonlySet<string>; add: (item: McpCatalogServer, endpoint: string) => void };

function CatalogCard({ item, installed, selection, disabled, options, install, remove, picker, inDialog, vaultState, onVaultSettings }: {
  item: McpCatalogServer; installed: ReadonlyMap<string, McpServerRecord>; selection?: McpSelection; disabled: boolean; options?: McpOptions;
  vaultState?: 'session' | 'locked' | 'unlocked'; onVaultSettings?: () => void;
  install: (item: McpCatalogServer, remote: McpCatalogServer['remotes'][number]) => void; remove: (id: string) => void; picker?: AgentMcpCatalogPicker; inDialog: boolean }) {
  const { t } = useAppTranslation();
  const [selected, setSelected] = useState('');
  const remote = item.remotes.find(choice => choice.endpoint === selected) ?? preferredMcpRemote(item.remotes, options);
  const installedRecord = remote && installed.get(remote.endpoint);
  const installedId = installedRecord?.id;
  const added = remote && picker?.endpoints.has(remote.endpoint);
  const manualSecret = remote && mcpRegistryAuth(options, remote) === 'vault';
  const blocked = manualSecret && vaultState !== 'unlocked' && !(!installedId && remote && mcpOAuthEligible(options, { ...remote, source: 'registry' }));
  const badgeLabel = t('Requires MCP credentials');
  const vaultLabel = t('Enable vault');
  const badge = manualSecret && (vaultState === 'session' && onVaultSettings && !picker
    ? <Tooltip content={vaultLabel}><Button type="button" variant="subtle" className="chat-composer-icon" aria-label={vaultLabel} onClick={onVaultSettings}><ChatIcon name="lock" /></Button></Tooltip>
    : <span className="mcp-credential-badge" role="img" aria-label={badgeLabel} title={badgeLabel}><ChatIcon name="lock" /></span>);
  const actionLabel = t(picker ? added ? 'Already on this agent' : 'Add {{name}} to agent' : installedId ? 'Remove {{name}}' : 'Install {{name}}', { name: item.title });
  const endpoint = item.remotes.length > 1 ? <label className="mcp-endpoint">{t('Server URL')} <select value={remote?.endpoint} onChange={event => setSelected(event.target.value)}>
      {item.remotes.map(choice => <option key={choice.endpoint}>{choice.endpoint}</option>)}
    </select></label> : undefined;
  const actions = !remote ? <small>{t('No compatible Streamable HTTP endpoint')}</small>
    : <Tooltip content={actionLabel}><Button type="button" variant="subtle" className="chat-composer-icon" aria-label={actionLabel}
      disabled={disabled || added || (!picker && blocked && (!installedId || vaultState === 'locked'))}
      onClick={() => picker ? picker.add(item, remote.endpoint) : installedId ? remove(installedId) : install(item, remote)}>
      <ChatIcon name={picker ? added ? 'check' : 'add' : installedId ? 'trash' : 'download'} /></Button></Tooltip>;
  const headerAction = installedRecord && selection
    ? <McpSelectionSwitch record={installedRecord} selection={selection} disabled={disabled} /> : badge;
  return <McpServerCard title={item.title} version={item.version} registryEntry={item}
    headerAction={headerAction} endpoint={endpoint} actions={<>{remote && <CopyServerUrl key={remote.endpoint} endpoint={remote.endpoint} />}{actions}</>} inDialog={inDialog} />;
}

function RefreshRegistry({ registry }: { registry: ReturnType<typeof useMcpRegistry> }) {
  const { t } = useAppTranslation();
  const label = t('Refresh registry');
  return <Tooltip content={label}>
    <Button type="button" variant="subtle" className="chat-composer-icon" aria-label={label}
      disabled={registry.loading} onClick={registry.refresh}><ChatIcon name="refresh" /></Button>
  </Tooltip>;
}

function McpRegistry({ management, picker, selection, options, inDialog, active, registry, sharedQuery }: {
  management?: ServerSectionsProps; picker?: AgentMcpCatalogPicker; selection?: McpSelection; options?: McpOptions;
  inDialog: boolean; active: boolean; registry: ReturnType<typeof useMcpRegistry>; sharedQuery?: string;
}) {
  const { t } = useAppTranslation();
  const [error, setError] = useState('');
  const [localQuery, setLocalQuery] = useState('');
  const query = sharedQuery ?? localQuery;
  const installed = new Map(management?.store.records.map(record => [record.endpoint, record]));
  const { results, message: searchMessage } = useCatalogSearch(registry.servers, active && registry.configured ? query : '', registrySearchDocument);
  const disabled = !!management && (management.locked || !management.store.available);

  async function install(item: McpCatalogServer, remote: McpCatalogServer['remotes'][number]) {
    if (!management || disabled) return;
    const { store, onEdit } = management;
    setError('');
    const slug = item.name.split('/').at(-1)?.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 22);
    const id = slug && !store.records.some(record => record.id === slug) ? slug : crypto.randomUUID().slice(0, 12);
    const record: McpServerRecord = { ...remote, id, title: item.title, registryName: item.name, source: 'registry', auth: 'manual', extraNames: [] };
    const mode = mcpRegistryAuth(options, remote);
    if (mode === 'vault' && mcpOAuthEligible(options, record)) { onEdit({ record, installing: true }); return; }
    if (mode === 'vault' && store.vault?.state !== 'unlocked') return;
    if (mode === 'app') record.auth = 'app';
    else if (mcpHeaderFields(record.declarations, new Map()).some(field => !field.fixed)) { onEdit({ record, installing: true }); return; }
    try {
      if (record.auth === 'manual') resolveMcpHeaders(record.declarations, new Map(), []);
      await store.save(record);
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not install this MCP server.'); }
  }

  async function remove(id: string) {
    setError('');
    try { await management?.store.remove(id); }
    catch { setError('Could not remove this MCP server.'); }
  }

  const refresh = registry.configured && <RefreshRegistry registry={registry} />;
  return <section aria-label={t('MCP registry')}>
    {picker && <div className="mcp-section-heading"><h2>{t('Registry')}</h2>{refresh}</div>}
    {error && <p role="alert" className="chat-error">{t(error)}</p>}
      {!registry.configured ? <p>{t('No MCP registry is configured. You can still add servers by URL.')}</p> : <>
        {sharedQuery === undefined && <div className="catalog-filters">
          <input type="search" aria-label={t('Search MCP servers')} placeholder={t('Search...')}
            value={query} onChange={event => setLocalQuery(event.currentTarget.value)} />
        </div>}
        {registry.loading && <p role="status">{t('Loading MCP servers…')}</p>}
        {registry.error && <p role="alert" className="chat-error">{t('Could not load the MCP registry.')}</p>}
        {results.length ? <div className="catalog-grid">{results.map(item => <CatalogCard key={JSON.stringify([item.name, item.remotes[0]?.endpoint])} item={item} installed={installed} selection={selection}
          disabled={disabled} options={options} install={(item, remote) => { void install(item, remote); }} remove={id => { void remove(id); }}
          vaultState={management?.store.vault?.state} onVaultSettings={management?.onVaultSettings} picker={picker} inDialog={inDialog} />)}</div>
          : !registry.loading && !registry.error && <p role="status">{t(searchMessage ?? (query.trim() ? 'No matching MCP servers.' : 'No MCP servers found in the registry.'))}</p>}
        {registry.hasMore && <Button type="button" className="catalog-more" disabled={registry.loading} onClick={registry.loadMore}>{t('Load more servers')}</Button>}
      </>}
  </section>;
}

function McpServerTabs({ selection, ...props }: ServerSectionsProps & { selection?: McpSelection }) {
  const { t } = useAppTranslation();
  const id = useId();
  const [tab, setTab] = useState<'installed' | 'registry'>(selection ? 'registry' : 'installed');
  const [registryOpened, setRegistryOpened] = useState(tab === 'registry');
  const [query, setQuery] = useState('');
  const [registryQuery, setRegistryQuery] = useState('');
  const searchRegistry = !selection && tab === 'registry';
  const registry = useMcpRegistry(props.options, registryOpened, tab === 'installed' && props.store.available ? props.store.records : undefined,
    selection ? backgroundMcpLookupPageLimit : undefined);
  const tabs = <DialogTabs id={id} label={t('Model Context')} tabs={[[ 'installed', t('Installed'), 'check' ], [ 'registry', t('Registry'), 'website' ]]} value={tab}
    className={selection ? undefined : 'catalog-tabs'}
    onChange={next => { setTab(next); if (next === 'registry') setRegistryOpened(true); }} />;
  const addLabel = t('Add by URL');
  return <>
    <div className={selection ? 'catalog-filters mcp-dialog-search' : 'catalog-search-toolbar'}>
      <input type="search" className={selection ? undefined : 'ui-input agent-input'} aria-label={t('Search MCP servers')} placeholder={t('Search...')}
        value={searchRegistry ? registryQuery : query}
        onChange={event => (searchRegistry ? setRegistryQuery : setQuery)(event.currentTarget.value)} />
      {searchRegistry && registry.configured && <RefreshRegistry registry={registry} />}
    </div>
    {selection ? <div className="mcp-dialog-tabs">
      {tabs}
      {tab === 'installed' ? <Tooltip content={addLabel}>
        <Button type="button" variant="subtle" className="chat-composer-icon" aria-label={addLabel} aria-haspopup="dialog"
          disabled={props.locked || !props.store.available} onClick={() => props.onEdit({})}><ChatIcon name="add" /></Button>
      </Tooltip> : registry.configured && <RefreshRegistry registry={registry} />}
    </div> : tabs}
    <div id={`${id}-installed-panel`} aria-labelledby={`${id}-installed-tab`} role="tabpanel" tabIndex={0} hidden={tab !== 'installed'}>
      <InstalledServers {...props} selection={selection} active={tab === 'installed'} byEndpoint={registry.byEndpoint} query={query} />
    </div>
    <div id={`${id}-registry-panel`} aria-labelledby={`${id}-registry-tab`} role="tabpanel" tabIndex={0} hidden={tab !== 'registry'}>
      {registryOpened && <McpRegistry management={props} selection={selection} options={props.options} inDialog={!!selection} active={tab === 'registry'}
        registry={registry} sharedQuery={selection ? query : registryQuery} />}
    </div>
  </>;
}

export function AgentMcpCatalogDialog({ options, registry, picker, close }: {
  options?: McpOptions; registry: ReturnType<typeof useMcpRegistry>; picker: AgentMcpCatalogPicker; close: () => void;
}) {
  const { t } = useAppTranslation();
  return <McpDialog title={t('MCP catalog')} close={close} wide>{() =>
    <McpRegistry options={options} registry={registry} picker={picker} active inDialog />}
  </McpDialog>;
}

export function ModelContextDialog({ close, ...props }: ServerSectionsProps & { selection: McpSelection; close: () => void }) {
  const { t } = useAppTranslation();
  return <McpDialog title={t('Model Context')} close={close} wide>{() => <McpServerTabs {...props} />}</McpDialog>;
}

export function McpServersView({ toolbar, hideAccessNotice, ...props }: ServerSectionsProps & {
  toolbar: HTMLElement | null; hideAccessNotice?: boolean;
}) {
  const { t } = useAppTranslation();
  const addLabel = t('Add by URL');
  return <div className="catalog-content mcp-page">
    {toolbar && createPortal(<Button className="agent-create" type="button" variant="primary" aria-label={addLabel} title={addLabel}
      aria-haspopup="dialog" disabled={props.locked || !props.store.available} onClick={() => props.onEdit({})}><ChatIcon name="add" /></Button>, toolbar)}
    <header className="catalog-overview-header">
      <h1>{t('Model Context')}</h1><ProtocolLinks protocol="mcp" />
    </header>
    {!props.store.available && !hideAccessNotice && <div className="mcp-actions mcp-access-notice">
      <p role="status">{t('Sign in or unlock this profile to manage MCP servers.')}</p>
    </div>}
    <McpServerTabs {...props} />
  </div>;
}
