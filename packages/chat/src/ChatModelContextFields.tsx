import { ChatExecutionField } from './ChatExecutionField';
import { allowsHostedMcpForm, chatMcpExecution, chatMcpFormElicitation, chatMcpSettingsKey, normalizeChatModelContext, supportsProviderMcp } from './chatModelContext';
import type { ChatMcpServerOptions, ChatModelContext, hostedMcpRoute } from './chatModelContext';
import { useAppTranslation } from './i18n';
import type { McpOptions } from './mcp';
import { McpServerCard } from './McpServersView';
import { McpToolAccessFields } from './McpToolControls';
import { useMcpRegistry } from './useMcpRegistry';
import { Switch } from '@streaik/themes';
import type { McpSelection } from './useMcpServers';
import { pluginMcpRoute } from './usePluginMcp';

export type ChatModelContextServers = {
  servers: ReadonlyArray<Pick<McpSelection['connected'][number], 'record'> & Partial<Pick<McpSelection['connected'][number], 'discovery'>>>;
  registry?: McpOptions;
  route: ReturnType<typeof hostedMcpRoute>;
  pluginRoute?: ReturnType<typeof hostedMcpRoute>;
  hostedWait: boolean;
  fixedClientEndpoints: ReadonlySet<string>;
  installed?: boolean;
};

export function ChatModelContextFields({ servers, registry, route, pluginRoute, hostedWait, fixedClientEndpoints, defaultElicitation, value, onChange, locked }: ChatModelContextServers & {
  value?: ChatModelContext; onChange: (value: ChatModelContext | undefined) => void; locked: boolean; defaultElicitation: boolean;
}) {
  const { t } = useAppTranslation();
  const { byEndpoint } = useMcpRegistry(registry, false, servers.map(({ record }) => record));
  const routeFor = (record: ChatModelContextServers['servers'][number]['record']) => record.auth === 'oauth' ? undefined
    : chatMcpSettingsKey(record) !== record.endpoint ? pluginMcpRoute(record, pluginRoute)
    : fixedClientEndpoints.has(record.endpoint) ? undefined : route;
  const modes = new Set(servers.map(({ record }) => chatMcpExecution(value, record, routeFor(record))));
  const allRemote = servers.every(({ record }) => !!routeFor(record));
  const change = (patch: Partial<ChatModelContext>) => onChange(normalizeChatModelContext({ ...value, ...patch }));
  const changeServer = (key: string, patch: Partial<ChatMcpServerOptions>) => change({
    servers: { ...value?.servers, [key]: { ...value?.servers?.[key], ...patch } },
  });

  return <div className="chat-preference-cards">
    {!servers.length && route && <section className="chat-tool-card">
      <ChatExecutionField value={value?.execution === 'provider' && !supportsProviderMcp(route) ? undefined : value?.execution}
        disabled={locked} providerSupported={supportsProviderMcp(route)} onChange={execution => change({ execution })} />
    </section>}
    {servers.length > 1 && <section className="chat-tool-card" aria-label={t('All Model Context')}>
      <h3>{t('All Model Context')}</h3>
      <ChatExecutionField value={modes.size === 1 ? [...modes][0] : 'mixed'} disabled={locked || (modes.size === 1 && !allRemote)}
        allowDefault={false} hostedSupported={allRemote} providerSupported={allRemote && servers.every(({ record }) => supportsProviderMcp(routeFor(record)))}
        onChange={execution => execution && change({ servers: { ...value?.servers, ...Object.fromEntries(servers
          .filter(({ record }) => !!routeFor(record))
          .map(({ record }) => chatMcpSettingsKey(record))
          .map(key => [key, { ...value?.servers?.[key], execution }])) } })} />
    </section>}
    {servers.map(({ record, discovery }) => {
      const { id, endpoint, title } = record;
      const key = chatMcpSettingsKey(record);
      const options = value?.servers?.[key];
      const serverRoute = routeFor(record);
      const remote = !!serverRoute;
      const providerSupported = supportsProviderMcp(serverRoute);
      const execution = chatMcpExecution(value, record, serverRoute);
      const canElicit = execution === 'client' || execution === 'hosted' && allowsHostedMcpForm(options, hostedWait);
      return <McpServerCard key={id} title={title} registryEntry={byEndpoint.get(endpoint)} description={null} inDialog>
        <ChatExecutionField value={remote ? options?.execution === 'provider' && !providerSupported ? execution : options?.execution : 'client'}
          disabled={locked || !remote} hostedSupported={remote} providerSupported={remote && providerSupported}
          onChange={execution => changeServer(key, { execution })} />
        <McpToolAccessFields compactLabels allowedTools={{ available: discovery?.tools.map(tool => tool.remoteName) ?? options?.allowedTools ?? [],
          names: options?.allowedTools, disabled: locked || !discovery, onChange: allowedTools => changeServer(key, { allowedTools }),
        }} readOnly={{
          checked: options?.readOnly === true, onChange: locked ? undefined : checked => changeServer(key, { readOnly: checked || undefined }),
        }} approval={{ approval: options?.requireApproval, disabled: locked || execution === 'client' || !providerSupported,
          onChange: requireApproval => changeServer(key, { requireApproval }),
        }} />
        {execution !== 'provider' && <div className="chat-tool-switches"><Switch label={t('Elicitation')} disabled={locked || !canElicit}
          checked={canElicit && chatMcpFormElicitation(options, defaultElicitation)}
          onCheckedChange={formElicitation => changeServer(key, { formElicitation, capabilities: undefined })} /></div>}
      </McpServerCard>;
    })}
  </div>;
}
