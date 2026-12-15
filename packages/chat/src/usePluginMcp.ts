import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pluginRemoteUrl } from './agentPlugins';
import type { InstalledPlugin } from './agentPlugins';
import { discoverMcpServer, listMcpResources, McpAuthenticationRequired, pluginMcpManagedAuth } from './mcp';
import type { McpDiscovery, McpOptions, McpServer } from './mcp';
import { validMcpHeaderName } from './mcpConfiguration';
import type { McpHeaderRow, McpServerRecord } from './mcpConfiguration';
import { chatMcpExecution } from './chatModelContext';
import type { ChatModelContext } from './chatModelContext';

type Candidate = { key: string; pluginId: string; name: string; record: McpServerRecord; headers?: Record<string, string> };
type Attempt = { controller: AbortController; candidate: Candidate; options?: McpOptions; authRevision?: number; includeResources: boolean;
  server: McpServer; credential?: McpHeaderRow; discovery?: McpDiscovery; catalogRequest?: AbortController; issue?: 'credentials' | 'unavailable' };

function abortAttempt(attempt: Attempt) {
  attempt.controller.abort();
  attempt.catalogRequest?.abort();
}

export type PluginMcpIssue = { key: string; pluginId: string; name: string; endpoint: string; kind: NonNullable<Attempt['issue']> };
export type PluginCredentials = Map<string, McpHeaderRow>;

export function pluginMcpRoute(record: Pick<McpServerRecord, 'endpoint'>, gatewayRoute?: string) {
  const url = new URL(record.endpoint);
  return url.protocol === 'https:' && url.hostname !== 'localhost' && url.hostname !== '[::1]' && !/^127\./.test(url.hostname)
    ? gatewayRoute : undefined;
}

export function usePluginMcp(plugins: readonly InstalledPlugin[], options: McpOptions | undefined, credentials: PluginCredentials,
  authRevision?: number, includeResources = true, settings?: ChatModelContext, route?: string) {
  const candidates = useMemo(() => plugins.flatMap(plugin => plugin.servers.flatMap(([name, config]): Candidate[] => {
    if (config.type !== 'streamable-http') return [];
    const endpoint = pluginRemoteUrl(config.url);
    if (!endpoint) return [];
    return [{ key: JSON.stringify([plugin.id, plugin.revision, name]), pluginId: plugin.id, name, headers: config.headers,
      record: { id: `plugin:${plugin.id}/${name}`, title: name, endpoint,
        source: 'manual', auth: 'manual', declarations: [], extraNames: [] } }];
  })), [plugins]);
  const clientIds = useMemo(() => new Set(candidates.filter(({ record }) => chatMcpExecution(settings, record, pluginMcpRoute(record, route)) === 'client')
    .map(candidate => candidate.key)), [candidates, settings, route]);
  const attempts = useRef(new Map<string, Attempt>());
  const [result, setResult] = useState<Attempt[]>([]);
  const [retry, setRetry] = useState(0);

  useLayoutEffect(() => () => {
    for (const attempt of attempts.current.values()) abortAttempt(attempt);
    attempts.current.clear();
  }, []);
  useEffect(() => {
    const keys = new Set(candidates.map(({ key }) => key));
    for (const [key, attempt] of attempts.current) if (!keys.has(key) || attempt.credential !== credentials.get(key) ||
        attempt.options !== options || attempt.authRevision !== authRevision || attempt.includeResources !== includeResources && !attempt.discovery) {
      abortAttempt(attempt); attempts.current.delete(key);
    }
    const publish = () => setResult([...attempts.current.values()]);
    for (const candidate of candidates) {
      const { key, record, headers } = candidate;
      const existing = attempts.current.get(key);
      if (!clientIds.has(key)) {
        if (existing && !existing.controller.signal.aborted) abortAttempt(existing);
        continue;
      }
      if (existing && !existing.controller.signal.aborted) {
        if (!includeResources && existing.catalogRequest) {
          existing.catalogRequest.abort();
          existing.catalogRequest = undefined;
        } else if (includeResources && existing.discovery?.resourcesDeferred && !existing.catalogRequest) {
          const catalogRequest = existing.catalogRequest = new AbortController();
          const discovery = existing.discovery;
          void listMcpResources(existing.server, catalogRequest.signal).then(
            catalog => ({ ...discovery, ...catalog, resourcesDeferred: undefined }),
            () => ({ ...discovery, resourcesDeferred: undefined }),
          ).then(next => {
            if (catalogRequest.signal.aborted) return;
            existing.catalogRequest = undefined;
            existing.discovery = next;
            publish();
          });
        }
        continue;
      }
      const credential = credentials.get(key);
      // Credentials are released only through Streaik's own exact-endpoint / runtime trust policy.
      // No plugin field can opt a server into OBO or supply the trusted host, issuer, or scope.
      const controller = new AbortController();
      const server: McpServer = { id: record.id, title: record.title, endpoint: record.endpoint,
        requestHeaders: () => credential ? { [credential.name]: credential.value } : {},
        portable: { headers, signal: controller.signal, manualAuth: !!credential,
          managedAuth: pluginMcpManagedAuth(options, record.endpoint) } };
      const attempt: Attempt = { candidate, options, authRevision, credential, controller, server, includeResources };
      attempts.current.set(key, attempt);
      void discoverMcpServer(server, controller.signal, includeResources).then(discovery => {
        if (!controller.signal.aborted) { attempt.discovery = discovery; publish(); }
      }, error => {
        if (!controller.signal.aborted) { attempt.issue = error instanceof McpAuthenticationRequired ? 'credentials' : 'unavailable'; publish(); }
      });
    }
    publish();
  }, [candidates, clientIds, options, credentials, authRevision, retry, includeResources]);

  const attemptFor = (key: string) => result.find(attempt => attempt.candidate.key === key &&
    attempt.options === options && attempt.authRevision === authRevision && attempt.credential === credentials.get(key));
  const current = candidates.filter(({ key }) => clientIds.has(key)).flatMap(({ key }) => {
    const attempt = attemptFor(key);
    return attempt && !attempt.controller.signal.aborted ? [attempt] : [];
  });
  const connected = current.flatMap(({ candidate: { record, pluginId, name }, discovery }) => discovery ? [{ record, pluginId, name, discovery }] : []);
  const entries = candidates.map(({ record, pluginId, name, key }) => ({ record, pluginId, name, discovery: attemptFor(key)?.discovery }));
  const remote = candidates.filter(({ key }) => !clientIds.has(key)).map(({ record, pluginId, name, key, headers }) => ({
    record, pluginId, name,
    // Only the package's literal headers and credentials explicitly entered for this exact connection can be delegated.
    descriptorHeaders: () => {
      const result = new Headers(headers);
      const credential = credentials.get(key);
      if (credential) result.set(credential.name, credential.value);
      return result;
    },
  }));
  const issues: PluginMcpIssue[] = current.flatMap(({ candidate: { key, pluginId, name, record }, issue }) => issue
    ? [{ key, pluginId, name, endpoint: record.endpoint, kind: issue }] : []);
  return { connected, entries, remote, issues, loading: current.length < clientIds.size || current.some(attempt =>
      !attempt.discovery && !attempt.issue || includeResources && attempt.discovery?.resourcesDeferred),
    connection: (record: McpServerRecord) => current.find(attempt => attempt.candidate.record === record && attempt.discovery)?.server,
    retry(key: string) {
      const attempt = attempts.current.get(key);
      if (attempt) abortAttempt(attempt);
      attempts.current.delete(key);
      setRetry(value => value + 1);
    },
    configure(key: string, name: string, value: string) {
      if (!issues.some(issue => issue.key === key && issue.kind === 'credentials')) throw new Error('This MCP connection is no longer requesting credentials.');
      name = name.trim(); value = value.trim();
      if (!validMcpHeaderName(name) || !value || value.length > 8192 || /[^\x20-\x7e]/.test(value)) throw new Error('Enter a valid HTTP header name and value.');
      credentials.set(key, { name, value });
      setRetry(value => value + 1);
    },
  };
}
