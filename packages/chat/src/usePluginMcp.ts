import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pluginRemoteUrl } from './agentPlugins';
import type { InstalledPlugin } from './agentPlugins';
import { discoverMcpServer, McpAuthenticationRequired, pluginMcpManagedAuth } from './mcp';
import type { McpDiscovery, McpOptions, McpServer } from './mcp';
import { validMcpHeaderName } from './mcpConfiguration';
import type { McpHeaderRow, McpServerRecord } from './mcpConfiguration';

type Candidate = { key: string; pluginId: string; name: string; record: McpServerRecord; headers?: Record<string, string> };
type Attempt = { controller: AbortController; candidate: Candidate; options?: McpOptions; authRevision?: number;
  server: McpServer; credential?: McpHeaderRow; discovery?: McpDiscovery; issue?: 'credentials' | 'unavailable' };

export type PluginMcpIssue = { key: string; pluginId: string; name: string; endpoint: string; kind: NonNullable<Attempt['issue']> };
export type PluginCredentials = Map<string, McpHeaderRow>;

export function usePluginMcp(plugins: readonly InstalledPlugin[], options: McpOptions | undefined, credentials: PluginCredentials, authRevision?: number) {
  const candidates = useMemo(() => plugins.flatMap(plugin => plugin.servers.flatMap(([name, config]): Candidate[] => {
    if (config.type !== 'streamable-http') return [];
    const endpoint = pluginRemoteUrl(config.url);
    if (!endpoint) return [];
    return [{ key: JSON.stringify([plugin.revision, name]), pluginId: plugin.id, name, headers: config.headers,
      record: { id: `plugin:${plugin.id}/${name}`, title: `${plugin.manifest.name} · ${name}`, endpoint,
        source: 'manual', auth: 'manual', declarations: [], extraNames: [] } }];
  })), [plugins]);
  const attempts = useRef(new Map<string, Attempt>());
  const [result, setResult] = useState<Attempt[]>([]);
  const [retry, setRetry] = useState(0);

  useLayoutEffect(() => () => {
    for (const { controller } of attempts.current.values()) controller.abort();
    attempts.current.clear();
  }, []);
  useEffect(() => {
    const keys = new Set(candidates.map(({ key }) => key));
    for (const [key, attempt] of attempts.current) if (!keys.has(key) || attempt.credential !== credentials.get(key) ||
        attempt.options !== options || attempt.authRevision !== authRevision) {
      attempt.controller.abort(); attempts.current.delete(key);
    }
    const publish = () => setResult([...attempts.current.values()]);
    for (const candidate of candidates) {
      const { key, record, headers } = candidate;
      if (attempts.current.has(key)) continue;
      const credential = credentials.get(key);
      // Credentials are released only through Streaik's own exact-endpoint / runtime trust policy.
      // No plugin field can opt a server into OBO or supply the trusted host, issuer, or scope.
      const controller = new AbortController();
      const server: McpServer = { id: record.id, title: record.title, endpoint: record.endpoint,
        requestHeaders: () => credential ? { [credential.name]: credential.value } : {},
        portable: { headers, signal: controller.signal, manualAuth: !!credential,
          managedAuth: pluginMcpManagedAuth(options, record.endpoint) } };
      const attempt: Attempt = { candidate, options, authRevision, credential, controller, server };
      attempts.current.set(key, attempt);
      void discoverMcpServer(server, controller.signal).then(discovery => {
        if (!controller.signal.aborted) { attempt.discovery = discovery; publish(); }
      }, error => {
        if (!controller.signal.aborted) { attempt.issue = error instanceof McpAuthenticationRequired ? 'credentials' : 'unavailable'; publish(); }
      });
    }
    publish();
  }, [candidates, options, credentials, authRevision, retry]);

  const current = candidates.flatMap(candidate => {
    const attempt = result.find(attempt => attempt.candidate.key === candidate.key && !attempt.controller.signal.aborted &&
      attempt.options === options && attempt.authRevision === authRevision && attempt.credential === credentials.get(candidate.key));
    return attempt ? [attempt] : [];
  });
  const connected = current.flatMap(({ candidate, discovery }) => discovery ? [{ record: candidate.record, discovery }] : []);
  const issues: PluginMcpIssue[] = current.flatMap(({ candidate: { key, pluginId, name, record }, issue }) => issue
    ? [{ key, pluginId, name, endpoint: record.endpoint, kind: issue }] : []);
  return { connected, issues, loading: current.length < candidates.length || current.some(attempt => !attempt.discovery && !attempt.issue),
    connection: (record: McpServerRecord) => current.find(attempt => attempt.candidate.record === record && attempt.discovery)?.server,
    retry(key: string) {
      attempts.current.get(key)?.controller.abort(); attempts.current.delete(key);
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
