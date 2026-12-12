import { useMemo } from 'react';
import type { agentMcpServers } from './agentTools';
import type { ChatExecution } from './chatModelContext';
import { agentCatalogMcpAuth } from './mcp';
import type { McpOptions } from './mcp';
import type { McpServerRecord } from './mcpConfiguration';
import { useMcpRegistry } from './useMcpRegistry';
import { useMcpSelection } from './useMcpServers';
import type { McpServers } from './useMcpServers';

const agentRegistryPageLimit = 8;

// Keep browser tool and resource IDs stable across turns, with room for remote tool names.
function catalogId(endpoint: string, used: Set<string>) {
  let hash = 2166136261;
  for (const char of endpoint) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const base = `a_${(hash >>> 0).toString(36)}`;
  let id = base;
  for (let suffix = 2; used.has(id); suffix++) id = `${base}_${suffix}`;
  used.add(id);
  return id;
}

export function useAgentMcp(store: McpServers, declarations: ReturnType<typeof agentMcpServers>, options: McpOptions | undefined,
  { enabled, execution, revision, hosted, includeResources }: { enabled: boolean; execution: ChatExecution; revision?: number; hosted?: ReadonlySet<string>; includeResources?: boolean }) {
  const { installed, candidates } = useMemo(() => {
    const endpoints = new Set(declarations.flatMap(({ endpoint }) => endpoint ? [endpoint] : []));
    const installed = store.records.filter(record => endpoints.delete(record.endpoint));
    for (const endpoint of hosted ?? []) if (!store.records.some(record => record.endpoint === endpoint)) endpoints.add(endpoint);
    return { installed, candidates: [...endpoints].map(endpoint => ({ endpoint })) };
  }, [declarations, hosted, store.records]);
  const registry = useMcpRegistry(options, false, enabled && store.available ? candidates : undefined, agentRegistryPageLimit);

  const { records, manual } = useMemo(() => {
    const records: McpServerRecord[] = [];
    const manual = new Set<string>();
    // Wait for this lookup to settle before building records, so later registry pages
    // don't restart discovery for remotes we already found.
    if (enabled && store.available && !registry.lookupLoading) {
      const ids = new Set(store.records.map(record => record.id));
      for (const { endpoint } of candidates) {
        const item = registry.byEndpoint.get(endpoint);
        const result = agentCatalogMcpAuth(options, item, endpoint);
        if (result.state === 'credentials') manual.add(endpoint);
        // An ephemeral browser connection is not permission to forward credentials to a provider.
        if (execution === 'client' && !hosted?.has(endpoint) && item && result.state === 'connect') records.push({
          id: catalogId(endpoint, ids), endpoint, title: item.title, source: 'registry', registryName: item.name,
          declarations: result.declarations, auth: result.auth, extraNames: [],
        });
      }
    }
    return { records, manual };
  }, [execution, candidates, enabled, hosted, options, registry.byEndpoint, registry.lookupLoading, revision, store.available, store.records]);

  const selection = useMcpSelection(store, enabled ? [...installed, ...records] : [], execution, undefined, includeResources);
  const needsCredentials = (endpoint?: string) => !!endpoint && (manual.has(endpoint) ||
    store.records.some(record => record.endpoint === endpoint && store.auth(record) !== 'app' && !store.connection(record)));
  const requiresVault = (endpoint: string) => manual.has(endpoint) ||
    store.records.some(record => record.endpoint === endpoint && store.auth(record) === 'vault');
  return { ...selection, needsCredentials, requiresVault,
    loading: registry.lookupLoading || selection.loading,
    retry() {
      if (registry.lookupFailed || candidates.some(({ endpoint }) => !registry.byEndpoint.has(endpoint))) registry.refresh();
      selection.retry();
    },
  };
}
