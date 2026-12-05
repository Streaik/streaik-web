import { AgentSelectField, AgentSwitch } from './AgentToolControls';
import { ChatExecutionField } from './ChatExecutionField';
import { browserMcpPolicy, normalizeChatModelContext, supportsProviderMcp } from './chatModelContext';
import type { ChatMcpServerOptions, ChatModelContext, hostedMcpRoute } from './chatModelContext';
import { useAppTranslation } from './i18n';
import type { McpOptions } from './mcp';
import { McpServerCard } from './McpServersView';
import { McpAllowedToolsField, McpApprovalField, McpPolicyCard } from './McpToolControls';
import { toolCallers } from './toolConfiguration';
import { useMcpRegistry } from './useMcpRegistry';
import type { McpSelection } from './useMcpServers';

export type ChatModelContextServers = {
  servers: ReadonlyArray<Pick<McpSelection['connected'][number], 'record'> & Partial<Pick<McpSelection['connected'][number], 'discovery'>>>;
  registry?: McpOptions;
  descriptions: ReadonlyMap<string, string>;
  route: ReturnType<typeof hostedMcpRoute>;
  installed?: boolean;
};

export function ChatModelContextFields({ servers, registry, descriptions, route, value, onChange, locked, hostedToolSearch }: ChatModelContextServers & {
  value?: ChatModelContext; onChange: (value: ChatModelContext | undefined) => void; locked: boolean;
  hostedToolSearch: boolean;
}) {
  const { t } = useAppTranslation();
  const { byEndpoint } = useMcpRegistry(registry, false, servers.map(({ record }) => record));
  const hosted = !!route && value?.execution === 'hosted';
  const providerSupported = supportsProviderMcp(route);
  const provider = providerSupported && value?.execution === 'provider';
  const policy = { ...browserMcpPolicy, ...value?.policy };
  const change = (patch: Partial<ChatModelContext>) => onChange(normalizeChatModelContext({ ...value, ...patch }));
  const changeServer = (endpoint: string, patch: Partial<ChatMcpServerOptions>) => change({
    servers: { ...value?.servers, [endpoint]: { ...value?.servers?.[endpoint], ...patch } },
  });

  return <div className="chat-preference-cards">
    <section className="chat-tool-card">
      <ChatExecutionField value={hosted || provider || value?.execution === 'client' ? value?.execution : undefined}
        disabled={locked} hostedSupported={!!route} providerSupported={providerSupported} onChange={execution => change({ execution })} />
    </section>
    {!hosted && !provider && <McpPolicyCard policy={policy} onChange={locked ? undefined : (flag, checked) => change({ policy: { ...policy, [flag]: checked } })} />}
    {servers.map(({ record, discovery }) => {
      const { id, endpoint, title } = record;
      const options = value?.servers?.[endpoint];
      return <McpServerCard key={id} title={title} registryEntry={byEndpoint.get(endpoint)} description={descriptions.get(endpoint)} inDialog>
        {hosted && <div className="agent-mcp-usage">
          <AgentSelectField multiple label={t('Allowed callers')} value={options?.allowedCallers ?? toolCallers} disabled={locked}
            options={toolCallers.map(caller => ({ value: caller, label: t(caller === 'direct' ? 'Direct' : 'Programmatic') }))}
            onValueChange={next => {
              const callers = toolCallers.filter(caller => next.includes(caller));
              if (callers.length) changeServer(endpoint, { allowedCallers: callers.length === toolCallers.length ? undefined : callers });
            }} />
          <AgentSwitch label={t('Search')} checked={options?.deferLoading ?? hostedToolSearch}
            onChange={locked ? undefined : deferLoading => changeServer(endpoint, { deferLoading })} />
        </div>}
        <div className="agent-mcp-columns">
          <McpAllowedToolsField available={discovery?.tools.map(tool => tool.remoteName) ?? options?.allowedTools ?? []} names={options?.allowedTools} disabled={locked || !discovery}
            onChange={allowedTools => changeServer(endpoint, { allowedTools })} readOnly={hosted || provider ? {
              checked: options?.readOnly === true, onChange: locked ? undefined : checked => changeServer(endpoint, { readOnly: checked || undefined }),
            } : undefined} />
          <McpApprovalField approval={options?.requireApproval} disabled={locked || !(provider || (hosted && providerSupported))}
            onChange={requireApproval => changeServer(endpoint, { requireApproval })} />
        </div>
      </McpServerCard>;
    })}
  </div>;
}
