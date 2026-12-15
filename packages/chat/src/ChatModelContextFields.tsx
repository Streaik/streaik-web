import { ChatExecutionField } from './ChatExecutionField';
import { allowsHostedMcpForm, chatMcpExecution, chatMcpFormElicitation, normalizeChatModelContext, supportsProviderMcp } from './chatModelContext';
import type { ChatMcpServerOptions, ChatModelContext, hostedMcpRoute } from './chatModelContext';
import { useAppTranslation } from './i18n';
import type { McpOptions } from './mcp';
import { McpServerCard } from './McpServersView';
import { McpToolAccessFields } from './McpToolControls';
import { useMcpRegistry } from './useMcpRegistry';
import { Switch } from '@streaik/themes';
import type { McpSelection } from './useMcpServers';

export type ChatModelContextServers = {
  servers: ReadonlyArray<Pick<McpSelection['connected'][number], 'record'> & Partial<Pick<McpSelection['connected'][number], 'discovery'>>>;
  registry?: McpOptions;
  route: ReturnType<typeof hostedMcpRoute>;
  hostedWait: boolean;
  fixedClientEndpoints: ReadonlySet<string>;
  installed?: boolean;
};

export function ChatModelContextFields({ servers, registry, route, hostedWait, fixedClientEndpoints, defaultElicitation, value, onChange, locked }: ChatModelContextServers & {
  value?: ChatModelContext; onChange: (value: ChatModelContext | undefined) => void; locked: boolean; defaultElicitation: boolean;
}) {
  const { t } = useAppTranslation();
  const { byEndpoint } = useMcpRegistry(registry, false, servers.map(({ record }) => record));
  const providerSupported = supportsProviderMcp(route);
  const canRunRemotely = (record: ChatModelContextServers['servers'][number]['record']) => !!route && record.auth !== 'oauth' && !fixedClientEndpoints.has(record.endpoint);
  const modes = new Set(servers.map(({ record }) => chatMcpExecution(value, record, canRunRemotely(record) ? route : undefined)));
  const allRemote = servers.every(({ record }) => canRunRemotely(record));
  const change = (patch: Partial<ChatModelContext>) => onChange(normalizeChatModelContext({ ...value, ...patch }));
  const changeServer = (endpoint: string, patch: Partial<ChatMcpServerOptions>) => change({
    servers: { ...value?.servers, [endpoint]: { ...value?.servers?.[endpoint], ...patch } },
  });

  return <div className="chat-preference-cards">
    {!servers.length && route && <section className="chat-tool-card">
      <ChatExecutionField value={value?.execution === 'provider' && !providerSupported ? undefined : value?.execution}
        disabled={locked} providerSupported={providerSupported} onChange={execution => change({ execution })} />
    </section>}
    {servers.length > 1 && <section className="chat-tool-card" aria-label={t('All Model Context')}>
      <h3>{t('All Model Context')}</h3>
      <ChatExecutionField value={modes.size === 1 ? [...modes][0] : 'mixed'} disabled={locked || (modes.size === 1 && !allRemote)}
        allowDefault={false} hostedSupported={allRemote} providerSupported={allRemote && providerSupported}
        onChange={execution => execution && change({ servers: { ...value?.servers, ...Object.fromEntries(servers
          .filter(({ record }) => !fixedClientEndpoints.has(record.endpoint))
          .map(({ record: { endpoint } }) => [endpoint, { ...value?.servers?.[endpoint], execution }])) } })} />
    </section>}
    {servers.map(({ record, discovery }) => {
      const { id, endpoint, title } = record;
      const options = value?.servers?.[endpoint];
      const remote = canRunRemotely(record);
      const execution = chatMcpExecution(value, record, remote ? route : undefined);
      const canElicit = execution === 'client' || execution === 'hosted' && allowsHostedMcpForm(options, hostedWait);
      return <McpServerCard key={id} title={title} registryEntry={byEndpoint.get(endpoint)} description={null} inDialog>
        <ChatExecutionField value={remote ? options?.execution === 'provider' && !providerSupported ? execution : options?.execution : 'client'}
          disabled={locked || !remote} hostedSupported={remote} providerSupported={remote && providerSupported}
          onChange={execution => changeServer(endpoint, { execution })} />
        <McpToolAccessFields compactLabels allowedTools={{ available: discovery?.tools.map(tool => tool.remoteName) ?? options?.allowedTools ?? [],
          names: options?.allowedTools, disabled: locked || !discovery, onChange: allowedTools => changeServer(endpoint, { allowedTools }),
        }} readOnly={{
          checked: options?.readOnly === true, onChange: locked ? undefined : checked => changeServer(endpoint, { readOnly: checked || undefined }),
        }} approval={{ approval: options?.requireApproval, disabled: locked || execution === 'client' || !providerSupported,
          onChange: requireApproval => changeServer(endpoint, { requireApproval }),
        }} />
        {execution !== 'provider' && <div className="chat-tool-switches"><Switch label={t('Elicitation')} disabled={locked || !canElicit}
          checked={canElicit && chatMcpFormElicitation(options, defaultElicitation)}
          onCheckedChange={formElicitation => changeServer(endpoint, { formElicitation, capabilities: undefined })} /></div>}
      </McpServerCard>;
    })}
  </div>;
}
