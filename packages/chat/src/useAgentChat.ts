import type { AgentBackend, HostedAgent, NativeChatEndpoint } from '@streaik/gateway';
import { useEffect, useState } from 'react';
import { resolveAgentChatRoute } from './agentChat';
import type { AgentChatRoute } from './agentChat';
import { remoteAgentKey } from './agentCatalog';
import type { AgentEntry } from './agentCatalog';
import { isAgentDefinition } from './agentDefinition';
import type { AgentDefinition } from './agentDefinition';

export type AgentDirectoryStatus = 'offline' | 'loading' | 'ready' | 'error';

export function useAgentChat({ active, browse, backend, ready, scope, revision, entries, gateway, direct, deciding, workflow, winner }: {
  active: boolean; browse: boolean; backend?: AgentBackend; ready: boolean; scope?: string; revision: number;
  entries: readonly AgentEntry[]; gateway: boolean; direct: readonly NativeChatEndpoint[];
  deciding: boolean; workflow: boolean; winner?: string;
}) {
  const stamp = JSON.stringify([scope, revision]);
  const [requested, setRoute] = useState<AgentChatRoute>();
  const [keys, select] = useState<string[]>([]);
  const [probe, setProbe] = useState<{ backend: AgentBackend; stamp: string; agents?: HostedAgent[] }>();
  const [details, setDetails] = useState<{ backend: AgentBackend; stamp: string; values: ReadonlyMap<string, AgentDefinition | undefined> }>();
  const discover = active || browse;
  useEffect(() => {
    if (!discover || !backend || !ready) return;
    const controller = new AbortController();
    void backend.listAgents(controller.signal).then(
      agents => { if (!controller.signal.aborted) setProbe({ backend, stamp, agents }); },
      () => { if (!controller.signal.aborted) setProbe({ backend, stamp }); },
    );
    return () => controller.abort();
  }, [discover, backend, ready, stamp]);
  const current = ready && probe?.backend === backend && probe?.stamp === stamp ? probe : undefined;
  const remote = current?.agents;
  const hosted = !!remote;
  const cached = details?.backend === backend && details?.stamp === stamp ? details.values : undefined;
  const remoteOptions = (remote ?? []).map(agent => ({ ...agent, key: remoteAgentKey(agent.id), hosted: true,
    definition: cached?.get(agent.id) }));
  const localOptions = entries.map(({ key, definition, id }) => ({ key, name: definition.name, description: definition.description, definition, id,
    owned_by: typeof definition.owned_by === 'string' ? definition.owned_by : undefined, tags: definition.tags ?? undefined }));
  const options = [...localOptions, ...remoteOptions];
  const hostedWorkflow = workflow && resolveAgentChatRoute(requested, hosted, gateway, direct)?.mode === 'agents';
  const multiple = deciding || hostedWorkflow;
  const byKey = new Map<string, (typeof options)[number]>(options.map(option => [option.key, option]));
  const available = keys.flatMap(key => byKey.get(key) ?? []);
  const selection = multiple ? available : available.slice(0, 1);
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
      if (!controller.signal.aborted) setDetails(previous => ({ backend, stamp, values: new Map([
        ...(previous?.backend === backend && previous.stamp === stamp ? previous.values : []), ...values,
      ]) }));
    });
    return () => controller.abort();
  }, [active, backend, ready, missing, stamp]);
  const definition = option?.definition;
  const route = resolveAgentChatRoute(requested, hosted, gateway, direct, definition?.transport);
  const directoryStatus: AgentDirectoryStatus = !backend || !ready ? 'offline' : !current ? 'loading' : remote ? 'ready' : 'error';
  return { route, setRoute, options, option, selection, select, multiple, definition, remoteId, hosted, directory: remote, directoryStatus,
    checking: !!backend && ready && !current && (requested ? requested.mode === 'agents' : !gateway),
    loadingDefinition: missing !== '[]', hostedUnavailable: !!current && !hosted };
}
