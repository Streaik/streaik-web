import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { discoverMcpServer, isMcpRuntime, listMcpResources, mcpAppAuth, mcpAppDescriptorHeaders, McpAuthenticationRequired, mcpOAuthEligible, mcpRecordAuth, probeMcpOAuth } from './mcp';
import type { McpDiscovery, McpOptions, McpServer } from './mcp';
import { createMcpOAuthConnections } from './mcpOAuth';
import { maxMcpServers, mcpHeaderFields, parseMcpCredentials, parseMcpServer, resolveMcpHeaders } from './mcpConfiguration';
import type { McpHeaderRow, McpServerRecord } from './mcpConfiguration';
import type { CredentialVault } from './useCredentialVault';
import type { ChatExecution } from './chatModelContext';

export type McpCredentials = { fields: ReadonlyMap<string, string>; rows: readonly McpHeaderRow[] };
const emptyCredentials: McpCredentials = { fields: new Map(), rows: [] };
const vaultRequired = 'Enable or unlock the vault in API keys to configure this MCP server.';

function load(key?: string): McpServerRecord[] {
  if (!key) return [];
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(data)) return [];
    const records: McpServerRecord[] = [];
    for (const value of data.slice(0, maxMcpServers)) {
      const record = parseMcpServer(value);
      if (record && !records.some(item => item.id === record.id || item.endpoint === record.endpoint)) records.push(record);
    }
    return records;
  } catch { return []; }
}

type Library = { key?: string; available: boolean; records: McpServerRecord[]; session: Map<string, McpCredentials> };

export function useMcpServers(scope: string | undefined, options: McpOptions | undefined, available: boolean, vault?: CredentialVault) {
  const key = scope ? `streaik.mcp.servers:${JSON.stringify([scope, options?.base?.href, options?.registryUrl?.href])}` : undefined;
  // The profile controls metadata visibility; the session controls credentials and connections.
  const initial = (): Library => ({ key, available, records: load(key), session: new Map() });
  const [library, setLibrary] = useState(initial);
  const current = library.key === key && library.available === available ? library : initial();
  if (current !== library) setLibrary(current);
  const latest = useRef<Library | undefined>(current);
  useLayoutEffect(() => { latest.current = current; return () => { latest.current = undefined; }; }, [current]);
  const oauthOptions = options?.oauth;
  const oauth = useMemo(() => key && available && oauthOptions ? createMcpOAuthConnections(oauthOptions) : undefined, [key, available, oauthOptions]);
  useLayoutEffect(() => () => oauth?.clear(), [oauth]);
  const [, setOAuthRevision] = useState(0);
  function disconnectOAuth(record: McpServerRecord) {
    oauth?.disconnect(record.endpoint);
    setOAuthRevision(value => value + 1);
  }
  const auth = (record: McpServerRecord) => mcpRecordAuth(options, record);
  const binding = ({ id, endpoint }: McpServerRecord) => JSON.stringify([key, id, endpoint]);

  function credentials(record: McpServerRecord, active: Library | undefined = latest.current): McpCredentials | undefined {
    if (!active?.available || active.key !== key || !active.records.includes(record)) return;
    if (auth(record) !== 'vault') return active.session.get(record.id);
    const saved = vault?.getMcp(binding(record));
    if (saved) return { fields: new Map(saved.fields), rows: saved.rows };
  }

  function commit(records: McpServerRecord[], session: Library['session']) {
    if (!available || latest.current !== current) throw new Error('MCP servers changed. Try again.');
    if (key) {
      try { localStorage.setItem(key, JSON.stringify(records)); }
      catch { throw new Error('Could not save MCP servers in this browser.'); }
    }
    const next = { key, available, records, session };
    latest.current = next;
    setLibrary(next);
  }

  async function save(draft: McpServerRecord, input?: McpCredentials) {
    const record = parseMcpServer(draft);
    if (!record) throw new Error('Enter a server name and a valid MCP URL.');
    if (current.records.some(item => item.id !== record.id && item.endpoint === record.endpoint)) throw new Error('This MCP URL is already installed.');
    const existing = current.records.find(item => item.id === record.id);
    if (existing && existing.endpoint !== record.endpoint) throw new Error('The MCP URL cannot be changed.');
    if (!existing && current.records.length >= maxMcpServers) throw new Error('Remove a server before installing another.');
    const mode = auth(record);
    if (mode === 'vault' && vault?.state !== 'unlocked') throw new Error(vaultRequired);
    if (mode === 'app' && !mcpAppAuth(options, record)?.ready) throw new Error('App credentials are unavailable for this server.');
    if (mode === 'oauth' && (!oauth || !mcpOAuthEligible(options, record))) throw new Error('OAuth is unavailable for this MCP server.');
    if (mode === 'manual' || mode === 'vault') {
      const { fields, rows } = input ?? emptyCredentials;
      const allowed = new Set(mcpHeaderFields(record.declarations, emptyCredentials.fields).map(field => field.id));
      if ([...fields.keys()].some(id => !allowed.has(id)) || record.extraNames.length !== rows.length ||
          record.extraNames.some((name, i) => name !== rows[i]?.name)) throw new Error('Enter a valid HTTP header name and value.');
      resolveMcpHeaders(record.declarations, fields, rows);
    }
    const savedRecord: McpServerRecord = mode === 'vault' ? { ...record, auth: 'manual', needsSession: false } : record;
    const session = new Map(current.session);
    if (mode === 'manual' && input) session.set(record.id, input);
    else session.delete(record.id);
    const saveRecord = () => commit(existing ? current.records.map(item => item === existing ? savedRecord : item) : [...current.records, savedRecord], session);
    if (mode === 'vault') {
      const value = parseMcpCredentials({ fields: [...input?.fields ?? []], rows: input?.rows ?? [] });
      if (!value || !hasSecret(record, input)) throw new Error('Fill in the required header fields.');
      if (!await vault?.changeMcp(binding(record), value, saveRecord)) throw new Error('Could not save MCP credentials.');
    } else if (existing && vault?.getMcp(binding(existing))) {
      if (!await vault.changeMcp(binding(existing), undefined, saveRecord)) throw new Error('Could not save MCP credentials.');
    } else saveRecord();
    if (mode !== 'oauth' && existing?.auth === 'oauth') oauth?.disconnect(record.endpoint);
  }

  async function remove(id: string) {
    const record = current.records.find(item => item.id === id);
    if (!record) return;
    if (auth(record) === 'vault' && vault?.state === 'locked') throw new Error(vaultRequired);
    const session = new Map(current.session);
    session.delete(id);
    const removeRecord = () => commit(current.records.filter(item => item.id !== id), session);
    if (vault?.getMcp(binding(record))) {
      if (!await vault.changeMcp(binding(record), undefined, removeRecord)) throw new Error('Could not remove this MCP server.');
    } else removeRecord();
    if (record.auth === 'oauth') oauth?.disconnect(record.endpoint);
  }

  async function clearCredentials(record: McpServerRecord) {
    if (!current.records.includes(record) || !vault?.getMcp(binding(record))) return;
    if (!await vault.changeMcp(binding(record))) throw new Error('Could not remove MCP credentials.');
  }

  function hasSecret(record: McpServerRecord, input?: McpCredentials) {
    return !!input && (!!input.rows.length || mcpHeaderFields(record.declarations, emptyCredentials.fields)
      .some(field => field.isSecret && !!input.fields.get(field.id)?.trim()));
  }

  function connection(record: McpServerRecord): McpServer | undefined {
    if (!available) return;
    const server = { id: record.id, title: record.title, endpoint: record.endpoint };
    const mode = auth(record);
    if (mode === 'oauth') {
      if (!oauth?.connected(record.endpoint) || !current.records.includes(record) || !mcpOAuthEligible(options, record)) return;
      return { ...server, portable: { manualAuth: true, oauthRejected: () => disconnectOAuth(record) }, requestHeaders: async signal => {
        if (!latest.current?.available || !latest.current.records.includes(record) || !signal) throw new McpAuthenticationRequired();
        const authorization = await oauth.authorization(record.endpoint, signal);
        if (!authorization || !latest.current?.records.includes(record)) throw new McpAuthenticationRequired();
        return { Authorization: authorization };
      } };
    }
    if (mode === 'app') {
      const managed = mcpAppAuth(options, record);
      if (managed?.ready) return { ...server, requestHeaders: managed.headers, challengeOnly: managed.challengeOnly };
      return;
    }
    if (manualHeaders(record, current)) return { ...server, requestHeaders: () => {
      const active = latest.current;
      // A previously discovered tool must not retain or replay headers after lock/removal.
      if (!active?.available || active.key !== key || (current.records.includes(record) && !active.records.includes(record)))
        throw new McpAuthenticationRequired();
      const headers = manualHeaders(record, active);
      if (!headers) throw new McpAuthenticationRequired();
      return headers;
    } };
  }

  function descriptorHeaders(record: McpServerRecord, signal?: AbortSignal) {
    const active = latest.current;
    if (!active?.available || active.key !== key || !active.records.includes(record)) return;
    if (record.auth === 'oauth') return;
    return auth(record) === 'app' ? mcpAppDescriptorHeaders(options, { ...record, auth: 'app' }, signal) : manualHeaders(record, active);
  }

  async function agentDescriptorHeaders(endpoint: string, requiresCredentials: boolean, signal?: AbortSignal) {
    const record = current.records.find(item => item.endpoint === endpoint);
    if (record?.auth === 'oauth') return;
    let resolved: HeadersInit | undefined;
    if (record && (record.auth === 'app' || record.declarations.length || record.extraNames.length || record.needsSession)) {
      resolved = await descriptorHeaders(record, signal);
    } else if (options?.descriptorHeadersForEndpoint && isMcpRuntime(endpoint, options.base)) {
      if (available) resolved = await options.descriptorHeadersForEndpoint(endpoint, signal);
    } else if (!requiresCredentials) {
      resolved = record ? await descriptorHeaders(record, signal) : {};
    }
    if (resolved !== undefined && (!requiresCredentials || !new Headers(resolved).keys().next().done)) return resolved;
  }

  function manualHeaders(record: McpServerRecord, active: Library) {
    // Ephemeral catalog records must never inherit credentials from an installed ID.
    const saved = credentials(record, active);
    if (auth(record) === 'vault' && !hasSecret(record, saved)) return;
    if ((record.needsSession || record.extraNames.length) && !saved) return;
    try {
      const { fields, rows } = saved ?? emptyCredentials;
      if (record.extraNames.length !== rows.length || record.extraNames.some((name, i) => name !== rows[i]?.name)) return;
      return resolveMcpHeaders(record.declarations, fields, rows);
    } catch { return; }
  }

  async function connectOAuth(record: McpServerRecord) {
    if (!oauth || record.auth !== 'oauth' || !mcpOAuthEligible(options, record) || !latest.current?.records.includes(record))
      throw new Error('OAuth is unavailable for this MCP server.');
    try { await oauth.connect(record.endpoint, signal => probeMcpOAuth(record.endpoint, signal)); }
    catch {
      throw new Error('Could not sign in to this MCP server. Check the URL, popup settings, and support for browser OAuth.');
    } finally { setOAuthRevision(value => value + 1); }
  }

  return { available, records: current.records, credentials: (record: McpServerRecord) => credentials(record, current), save, remove, connection,
    descriptorHeaders, agentDescriptorHeaders, auth, clearCredentials, vault, connectOAuth,
    oauthConnected: (record: McpServerRecord) => oauth?.connected(record.endpoint) === true,
    disconnectOAuth };
}

export type McpServers = ReturnType<typeof useMcpServers>;
type Selection = { record: McpServerRecord } & ({ state: 'loading' | 'error' | 'selected' } | { state: 'ready'; discovery: McpDiscovery });

/** Selection belongs to the conversation, not the installed-server library. */
export function useMcpSelection(store: McpServers, automatic?: readonly McpServerRecord[], execution: ChatExecution | ((record: McpServerRecord) => ChatExecution) = 'client', hosted?: ReadonlySet<string>, includeResources = true) {
  const [selected, setSelected] = useState<ReadonlyMap<string, Selection>>(() => new Map());
  const requests = useRef(new Map<string, { controller: AbortController; includeResources: boolean }>());
  useEffect(() => {
    const active = requests.current;
    return () => { active.forEach(({ controller }) => controller.abort()); active.clear(); };
  }, []);

  const mode = (record: McpServerRecord): ChatExecution => hosted?.has(record.endpoint) ? 'hosted' : typeof execution === 'function' ? execution(record) : execution;
  const ready = (record: McpServerRecord) => (record.auth !== 'oauth' || mode(record) === 'client') && !!store.connection(record);
  const readyRecords = (automatic ?? store.records).filter(ready);
  const current = readyRecords.flatMap(record => {
    const entry = selected.get(record.id);
    return entry?.record === record ? [entry] : [];
  });
  const invalid = [...selected.values()].filter(entry => !readyRecords.includes(entry.record));
  useEffect(() => {
    for (const entry of invalid) {
      const { record } = entry;
      if (store.vault?.state === 'locked' && store.records.includes(record) && store.auth(record) === 'vault') {
        requests.current.get(record.id)?.controller.abort();
        requests.current.delete(record.id);
        if (entry.state !== 'selected') setSelected(previous => new Map(previous).set(record.id, { record, state: 'selected' }));
      } else clear(record.id);
    }
    for (const entry of current) {
      const descriptorOnly = mode(entry.record) !== 'client';
      const request = requests.current.get(entry.record.id);
      const restart = request && request.includeResources !== includeResources;
      if (request && (restart || descriptorOnly)) {
        request.controller.abort();
        requests.current.delete(entry.record.id);
      }
      if (descriptorOnly && (entry.state === 'loading' || entry.state === 'error')) {
        set(entry.record, true);
      } else if (!descriptorOnly && (entry.state === 'selected' || entry.state === 'loading' && restart)) {
        set(entry.record, true);
      } else if (!descriptorOnly && entry.state === 'ready' && includeResources && entry.discovery.resourcesDeferred) {
        // A catalog refresh must not disconnect ordinary tools or clear manual attachments.
        set(entry.record, true, entry.discovery);
      }
    }
    if (automatic) for (const record of readyRecords) {
      if (!selected.has(record.id)) set(record, true);
    }
  });

  function clear(id: string) {
    requests.current.get(id)?.controller.abort();
    requests.current.delete(id);
    setSelected(previous => {
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
  }

  function set(record: McpServerRecord, enabled: boolean, existing?: McpDiscovery) {
    if (!enabled) { clear(record.id); return; }
    const descriptorOnly = mode(record) !== 'client';
    if (record.auth === 'oauth' && descriptorOnly) return;
    const server = store.connection(record);
    if (!server || requests.current.has(record.id)) return;
    function update(entry: Selection) { setSelected(previous => new Map(previous).set(record.id, entry)); }
    if (descriptorOnly) { update({ record, state: 'selected' }); return; }
    const controller = new AbortController();
    requests.current.set(record.id, { controller, includeResources });
    if (!existing) update({ record, state: 'loading' });
    const request = existing ? listMcpResources(server, controller.signal).then(
      catalog => ({ ...existing, ...catalog, resourcesDeferred: undefined }),
      () => ({ ...existing, resourcesDeferred: undefined }),
    ) : discoverMcpServer(server, controller.signal, includeResources);
    void request.then(
      discovery => { if (!controller.signal.aborted) update({ record, state: 'ready', discovery }); },
      () => { if (!controller.signal.aborted) update({ record, state: 'error' }); },
    ).finally(() => {
      if (requests.current.get(record.id)?.controller === controller) requests.current.delete(record.id);
    });
  }

  // Keep an existing Client catalog for settings, but never expose it as an active browser connection in Hosted/Provider.
  const connected = current.filter((entry): entry is Extract<Selection, { state: 'ready' }> =>
    entry.state === 'ready' && mode(entry.record) === 'client');
  const selectedRecords = [...selected.values()].map(({ record }) => record).filter(record => store.records.includes(record));
  return { entries: current, connected, selectedRecords, mode, loading: current.some(entry => mode(entry.record) === 'client' &&
      (entry.state === 'loading' || entry.state === 'ready' && includeResources && entry.discovery.resourcesDeferred)) ||
      (!!automatic && readyRecords.some(record => mode(record) === 'client' && !current.some(entry => entry.record === record))),
    tools: connected.flatMap(entry => entry.discovery.tools).filter((tool, index, tools) => tools.findIndex(other => other.name === tool.name) === index), set,
    retry() { for (const entry of current) if (entry.state === 'error') set(entry.record, true); },
  };
}

export type McpSelection = ReturnType<typeof useMcpSelection>;
