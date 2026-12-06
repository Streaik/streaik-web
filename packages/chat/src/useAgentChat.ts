import { GatewayError } from '@streaik/gateway';
import type { AgentBackend, DirectChat, HostedAgent, NativeChatEndpoint } from '@streaik/gateway';
import { useEffect, useState } from 'react';
import { resolveAgentChatRoute } from './agentChat';
import type { AgentChatRoute } from './agentChat';
import { directAgentRoutes } from './directRoutes';
import { remoteAgentKey } from './agentCatalog';
import type { AgentEntry } from './agentCatalog';
import { agentModelProviders, isAgentDefinition } from './agentDefinition';
import type { AgentDefinition } from './agentDefinition';
import { useProviderFilters } from './ProviderFilters';

export type AgentDirectoryStatus = 'offline' | 'loading' | 'ready' | 'error';
export type AgentManagement = { backend: AgentBackend; names: ReadonlySet<string>; refresh: () => void };
const noManagedNames: ReadonlySet<string> = new Set<string>();

export function useAgentChat({ active, discover, browse, backend, executionEnabled, ready, scope, revision, providerIds, entries, gateway, direct, supportsDirect, linkedAgentKey, deciding, workflow, winner }: {
  active: boolean; discover: boolean; browse: boolean; backend?: AgentBackend; executionEnabled: boolean; ready: boolean; scope?: string; revision: number;
  providerIds?: readonly string[];
  entries: readonly AgentEntry[]; gateway: boolean; direct: readonly NativeChatEndpoint[];
  supportsDirect?: DirectChat['supports'];
  deciding: boolean; workflow: boolean; winner?: string; linkedAgentKey?: string;
}) {
  const stamp = JSON.stringify([scope, revision]);
  const providerFilter = providerIds?.join(',');
  const listStamp = JSON.stringify([stamp, providerFilter]);
  const { enabled } = useProviderFilters();
  const [requested, setRoute] = useState<AgentChatRoute | undefined>(() => linkedAgentKey?.startsWith('remote:')
    ? { mode: 'agents', endpoint: '/api/chat' } : undefined);
  const [keys, select] = useState<string[]>(() => linkedAgentKey ? [linkedAgentKey] : []);
  const [probe, setProbe] = useState<{ backend: AgentBackend; stamp: string; agents?: HostedAgent[] }>();
  const [managed, setManaged] = useState<{ backend: AgentBackend; stamp: string; names?: ReadonlySet<string>; unsupported?: boolean }>();
  const [refresh, setRefresh] = useState(0);
  const detailStamp = JSON.stringify([stamp, refresh]);
  const [details, setDetails] = useState<{ backend: AgentBackend; stamp: string; values: ReadonlyMap<string, AgentDefinition | undefined> }>();
  useEffect(() => {
    if (!discover || !backend || !ready) return;
    const controller = new AbortController();
    const filter = providerFilter === '' ? [] : providerFilter?.split(',');
    void backend.listAgents(controller.signal, filter).then(
      agents => { if (!controller.signal.aborted) setProbe({ backend, stamp: listStamp, agents }); },
      () => { if (!controller.signal.aborted) setProbe({ backend, stamp: listStamp }); },
    );
    return () => controller.abort();
  }, [discover, backend, ready, listStamp, providerFilter, refresh]);
  useEffect(() => {
    if (!browse || !backend || !ready) return;
    const controller = new AbortController();
    void backend.listManagedAgentNames(controller.signal).then(
      names => { if (!controller.signal.aborted) setManaged({ backend, stamp, names }); },
      error => {
        if (controller.signal.aborted) return;
        const status = error instanceof GatewayError ? error.httpStatus : undefined;
        setManaged({ backend, stamp, unsupported: status === 404 || status === 405 || status === 501 });
      },
    );
    return () => controller.abort();
  }, [browse, backend, ready, stamp, refresh]);
  const current = ready && probe?.backend === backend && probe?.stamp === listStamp ? probe : undefined;
  const keyProviders = providerIds && new Set(providerIds);
  // A mixed agent may advertise other providers. In BYOK only providers with keys count as picker choices.
  const remote = keyProviders ? current?.agents?.flatMap(agent => {
    const providers = agent.providers?.filter(id => keyProviders.has(id));
    return providers?.length ? [{ ...agent, providers }] : [];
  }) : current?.agents;
  const hosted = executionEnabled && !!remote;
  const shared = managed?.backend === backend && managed?.stamp === stamp ? managed : undefined;
  // Upload creates an agent and doesn't need the list. Update/Delete still require a confirmed shared name.
  const management: AgentManagement | undefined = ready && backend && !shared?.unsupported
    ? { backend, names: shared?.names ?? noManagedNames, refresh: () => setRefresh(value => value + 1) } : undefined;
  const cached = details?.backend === backend && details?.stamp === detailStamp ? details.values : undefined;
  const remoteOptions = (remote ?? []).map(agent => ({ ...agent, key: remoteAgentKey(agent.id), hosted: true,
    definition: cached?.get(agent.id) }));
  const localOptions = entries.map(({ key, definition, id }) => ({ key, name: definition.name, description: definition.description, definition, id,
    owned_by: typeof definition.owned_by === 'string' ? definition.owned_by : undefined, tags: definition.tags ?? undefined,
    providers: agentModelProviders(definition) }));
  const options = [...localOptions, ...remoteOptions];
  const providers = options.flatMap(option => option.providers ?? []);
  const hostedWorkflow = workflow && resolveAgentChatRoute(requested, hosted, gateway, direct)?.mode === 'agents';
  const multiple = deciding && requested?.mode !== 'direct' || hostedWorkflow;
  const byKey = new Map<string, (typeof options)[number]>(options.map(option => [option.key, option]));
  const available = keys.flatMap(key => byKey.get(key) ?? []);
  const selection = multiple ? available : available.slice(0, 1);
  const pickerOptions = options.filter(option => !option.providers?.length || option.providers.some(id => enabled('agent', id))
    || selection.includes(option));
  const option = (!hostedWorkflow && selection.find(({ key }) => key === winner)) || selection[0];
  const remoteId = option && 'hosted' in option ? option.id : undefined;
  const missing = JSON.stringify(selection.flatMap(option => 'hosted' in option && !cached?.has(option.id) ? [option.id] : []));
  useEffect(() => {
    if (!active || !backend || !ready) return;
    const ids: string[] = JSON.parse(missing);
    if (!ids.length) return;
    const controller = new AbortController();
    void Promise.all(ids.map(async id => {
      try {
        const value = await backend.getAgent(id, controller.signal);
        return [id, isAgentDefinition(value) ? value : undefined] as const;
      } catch { return [id, undefined] as const; }
    })).then(values => {
      if (!controller.signal.aborted) setDetails(previous => ({ backend, stamp: detailStamp, values: new Map([
        ...(previous?.backend === backend && previous.stamp === detailStamp ? previous.values : []), ...values,
      ]) }));
    });
    return () => controller.abort();
  }, [active, backend, ready, missing, detailStamp]);
  const definition = option?.definition;
  const compatibleDirect = ready && supportsDirect && requested?.mode !== 'direct'
    ? directAgentRoutes(direct, definition, supportsDirect) : direct;
  const route = resolveAgentChatRoute(requested, hosted, gateway, compatibleDirect, definition?.transport);
  const directoryStatus: AgentDirectoryStatus = !backend || !ready ? 'offline' : !current ? 'loading' : remote ? 'ready' : 'error';
  return { route, setRoute, options, pickerOptions, providers, option, selection, select, multiple, definition, remoteId, hosted, directory: remote, directoryStatus, management,
    checking: !!backend && ready && !current && (executionEnabled && (requested ? requested.mode === 'agents' : !gateway)
      || !!keys[0]?.startsWith('remote:')),
    loadingDefinition: missing !== '[]', hostedUnavailable: executionEnabled && !!current && !remote };
}
