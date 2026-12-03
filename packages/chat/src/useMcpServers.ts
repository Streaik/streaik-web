import { useEffect, useRef, useState } from 'react';
import { discoverMcpServer, isMcpRuntime, mcpAppAuth, mcpAppDescriptorHeaders } from './mcp';
import type { McpDiscovery, McpOptions, McpServer } from './mcp';
import { maxMcpServers, parseMcpServer, resolveMcpHeaders } from './mcpConfiguration';
import type { McpHeaderRow, McpServerRecord } from './mcpConfiguration';

export type McpCredentials = { fields: ReadonlyMap<string, string>; rows: readonly McpHeaderRow[] };
const emptyCredentials: McpCredentials = { fields: new Map(), rows: [] };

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

export function useMcpServers(scope: string | undefined, options: McpOptions | undefined, available: boolean) {
  const key = scope ? `streaik.mcp.servers:${JSON.stringify([scope, options?.base?.href, options?.registryUrl?.href])}` : undefined;
  // The profile controls metadata visibility; the session controls credentials and connections.
  const initial = (): Library => ({ key, available, records: load(key), session: new Map() });
  const [library, setLibrary] = useState(initial);
  const current = library.key === key && library.available === available ? library : initial();
  if (current !== library) setLibrary(current);

  function commit(records: McpServerRecord[], session: Library['session']) {
    if (!available) throw new Error('Sign in or unlock this profile to manage MCP servers.');
    if (key) {
      try { localStorage.setItem(key, JSON.stringify(records)); }
      catch { throw new Error('Could not save MCP servers in this browser.'); }
    }
    setLibrary({ key, available, records, session });
  }

  function save(draft: McpServerRecord, credentials?: McpCredentials) {
    const record = parseMcpServer(draft);
    if (!record) throw new Error('Enter a server name and a valid MCP URL.');
    if (current.records.some(item => item.id !== record.id && item.endpoint === record.endpoint)) throw new Error('This MCP URL is already installed.');
    const existing = current.records.some(item => item.id === record.id);
    if (!existing && current.records.length >= maxMcpServers) throw new Error('Remove a server before installing another.');
    const session = new Map(current.session);
    if (credentials) session.set(record.id, credentials);
    else session.delete(record.id);
    commit(existing ? current.records.map(item => item.id === record.id ? record : item) : [...current.records, record], session);
  }

  function remove(id: string) {
    const session = new Map(current.session);
    session.delete(id);
    commit(current.records.filter(item => item.id !== id), session);
  }

  function connection(record: McpServerRecord): McpServer | undefined {
    if (!available) return;
    const server = { id: record.id, title: record.title, endpoint: record.endpoint };
    if (record.auth === 'app') {
      const auth = mcpAppAuth(options, record);
      if (auth?.ready) return { ...server, requestHeaders: auth.headers, challengeOnly: auth.challengeOnly };
      return;
    }
    const headers = manualHeaders(record);
    if (headers) return { ...server, requestHeaders: () => headers };
  }

  function descriptorHeaders(record: McpServerRecord, signal?: AbortSignal, anonymousDiscovery?: boolean, probeAnonymous?: boolean) {
    if (!available) return;
    return record.auth === 'app' ? mcpAppDescriptorHeaders(options, record, signal, anonymousDiscovery, probeAnonymous) : manualHeaders(record);
  }

  async function agentDescriptorHeaders(endpoint: string, requiresCredentials: boolean, signal?: AbortSignal, anonymousDiscovery?: boolean, probeAnonymous?: boolean) {
    const record = current.records.find(item => item.endpoint === endpoint);
    let resolved: HeadersInit | undefined;
    if (record && (record.auth === 'app' || record.declarations.length || record.extraNames.length || record.needsSession)) {
      resolved = await descriptorHeaders(record, signal, !requiresCredentials && anonymousDiscovery, !requiresCredentials && probeAnonymous);
    } else if (options?.descriptorHeadersForEndpoint && isMcpRuntime(endpoint, options.base)) {
      if (available) resolved = await options.descriptorHeadersForEndpoint(endpoint, signal, !requiresCredentials && probeAnonymous);
    } else if (!requiresCredentials) {
      resolved = record ? await descriptorHeaders(record, signal) : {};
    }
    if (resolved !== undefined && (!requiresCredentials || !new Headers(resolved).keys().next().done)) return resolved;
  }

  function manualHeaders(record: McpServerRecord) {
    // Ephemeral catalog records must never inherit credentials from an installed ID.
    const credentials = current.records.includes(record) ? current.session.get(record.id) : undefined;
    if ((record.needsSession || record.extraNames.length) && !credentials) return;
    try {
      const { fields, rows } = credentials ?? emptyCredentials;
      return resolveMcpHeaders(record.declarations, fields, rows);
    } catch { return; }
  }

  return { available, records: current.records, credentials: (id: string) => current.session.get(id), save, remove, connection,
    descriptorHeaders, agentDescriptorHeaders };
}

export type McpServers = ReturnType<typeof useMcpServers>;
type Selection = { record: McpServerRecord } & ({ state: 'loading' | 'error' | 'selected' } | { state: 'ready'; discovery: McpDiscovery });

/** Selection belongs to the conversation, not the installed-server library. */
export function useMcpSelection(store: McpServers, automatic?: readonly McpServerRecord[], provider = false, hosted?: ReadonlySet<string>) {
  const [selected, setSelected] = useState<ReadonlyMap<string, Selection>>(() => new Map());
  const requests = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const active = requests.current;
    return () => { active.forEach(controller => controller.abort()); active.clear(); };
  }, []);

  const readyRecords = (automatic ?? store.records).filter(record => !!store.connection(record));
  const current = readyRecords.flatMap(record => {
    const entry = selected.get(record.id);
    return entry?.record === record ? [entry] : [];
  });
  const invalid = [...selected.values()].filter(entry => !readyRecords.includes(entry.record));
  useEffect(() => {
    for (const { record } of invalid) clear(record.id);
    for (const entry of current) {
      const descriptorOnly = provider || hosted?.has(entry.record.endpoint);
      if (descriptorOnly && entry.state === 'loading') {
        requests.current.get(entry.record.id)?.abort();
        requests.current.delete(entry.record.id);
        set(entry.record, true);
      } else if (!descriptorOnly && entry.state === 'selected') set(entry.record, true);
    }
    if (automatic) for (const record of readyRecords) {
      if (!selected.has(record.id)) set(record, true);
    }
  });

  function clear(id: string) {
    requests.current.get(id)?.abort();
    requests.current.delete(id);
    setSelected(previous => {
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
  }

  function set(record: McpServerRecord, enabled: boolean) {
    if (!enabled) { clear(record.id); return; }
    const server = store.connection(record);
    if (!server || requests.current.has(record.id)) return;
    function update(entry: Selection) { setSelected(previous => new Map(previous).set(record.id, entry)); }
    if (provider || hosted?.has(record.endpoint)) { update({ record, state: 'selected' }); return; }
    const controller = new AbortController();
    requests.current.set(record.id, controller);
    update({ record, state: 'loading' });
    void discoverMcpServer(server, controller.signal).then(
      discovery => { if (!controller.signal.aborted) update({ record, state: 'ready', discovery }); },
      () => { if (!controller.signal.aborted) update({ record, state: 'error' }); },
    ).finally(() => {
      if (requests.current.get(record.id) === controller) requests.current.delete(record.id);
    });
  }

  const connected = current.filter(entry => entry.state === 'ready');
  return { entries: current, connected, provider, loading: current.some(entry => entry.state === 'loading') ||
      (!!automatic && readyRecords.some(record => !current.some(entry => entry.record === record))),
    tools: connected.flatMap(entry => entry.discovery.tools).filter((tool, index, tools) => tools.findIndex(other => other.name === tool.name) === index), set,
    retry() { for (const entry of current) if (entry.state === 'error') set(entry.record, true); },
  };
}

export type McpSelection = ReturnType<typeof useMcpSelection>;
