import { isObject } from './agentDefinition';
import type { JsonObject } from './agentDefinition';
import { agentExtraction, agentFileRead, extractionSettings, extractionStructures, fileReadSettings } from './chatExtraction';
import { ExtractionCard, FileReadCard } from './ExtractionCard';
import type { Structure } from './structure';
import type { CatalogModel } from '@streaik/gateway';
import type { AgentDraft } from './agentDraft';
import { agentBuiltInTools, agentMcpAllows, agentMcpServers, agentMcpToolNames, agentToolKey, agentToolList, agentToolOptions,
  enableAgentBuiltInTool, patchAgentMcp, patchAgentTool } from './agentTools';
import type { AgentToolIdentity } from './agentTools';
import { AgentExecutionField, AgentSelectField, AgentSwitch } from './AgentToolControls';
import { useAppTranslation, useSelectSearch } from './i18n';
import { hostedApprovalValue } from './toolConfiguration';
import { McpApprovalField } from './McpToolControls';
import { ToolConfigurationEditor } from './ToolConfigurationEditor';
import type { ToolConfigurationRow } from './ToolConfigurationEditor';
import { toolOptions } from './toolConfiguration';
import type { ToolOptions } from './toolConfiguration';
import type { McpSelection } from './useMcpServers';

type Props = { draft: AgentDraft; patch: (change: Partial<AgentDraft>) => void };
const builtInTypes = ['date_time', 'tool_search', 'resource_read', 'resource_search', 'skill_discovery'] as const;

export function AgentToolsFields({ draft, patch, catalog, structures }: Props & { catalog: readonly CatalogModel[]; structures: readonly Structure[] }) {
  const { t } = useAppTranslation();
  const selectSearch = useSelectSearch();
  const tools = agentToolList(draft.tools);
  const extraction = tools.find(tool => isObject(tool) && tool.type === 'extraction');
  const cards = builtInTypes.map(type => {
    const tool = agentToolList(draft.tools).find(entry => isObject(entry) && entry.type === type);
    const label = t(agentBuiltInTools[type]);
    const change = (value: Parameters<typeof patchAgentTool>[2]) => patch({ tools: patchAgentTool(draft.tools, { type }, value) });
    const model = isObject(tool) && typeof tool.model === 'string' ? tool.model : '';
    const models = new Map(catalog.filter(model => model.type === 'decision').map(model => [model.id, model.name || model.id]));
    if (model && !models.has(model)) models.set(model, model);
    return <section key={type} aria-label={label} className="agent-field-group">
      <header className="agent-mcp-heading">
        <h3>{label}</h3>
        <AgentSwitch label={label} hideLabel checked={!!tool} onChange={enabled => patch({ tools: enableAgentBuiltInTool(draft.tools, type, enabled) })} />
      </header>
      {isObject(tool) && <>
        <div className="chat-search-fields">{type === 'date_time' || type === 'resource_read'
        ? <AgentSelectField label={t('Execution')} value={tool.execution === 'server' ? 'server' : 'client'}
          options={[{ value: 'client', label: t('Client') }, { value: 'server', label: t('Hosted') }]}
          onValueChange={execution => change({ execution: execution === 'server' ? 'server' : 'client' })} />
        : <AgentExecutionField execution={tool.execution} onChange={execution => change({ execution })} />}
          {(type === 'resource_search' || type === 'skill_discovery') && <AgentSelectField label={t('Model')} value={model}
            options={[{ value: '', label: t('Default') }, ...[...models].map(([value, label]) => ({ value, label }))]}
            search={selectSearch(t('Search models'))} onValueChange={model => change({ model: model || undefined })} />}
          {type !== 'tool_search' && type !== 'resource_read' && <McpApprovalField approval={hostedApprovalValue(tool.require_approval)} disabled={tool.execution !== 'server'}
            onChange={require_approval => change({ require_approval })} />}
        </div>
        {type === 'skill_discovery' && <div className="hosted-tool-read-only"><AgentSwitch label={t('Read-only')}
          checked={isObject(tool.allowed_tools) && tool.allowed_tools.read_only === true}
          onChange={checked => change({ allowed_tools: checked ? { read_only: true } : undefined })} /></div>}
      </>}
    </section>;
  });
  return <>{cards}<FileReadCard value={fileReadSettings(tools.find(tool => isObject(tool) && tool.type === 'file_read'))} onChange={settings => {
    const rest = tools.filter(tool => !isObject(tool) || tool.type !== 'file_read');
    patch({ tools: settings.enabled ? [...rest, agentFileRead(settings)] : rest });
  }} /><ExtractionCard models={catalog} structures={extractionStructures(structures)} value={extractionSettings(extraction)} onChange={settings => {
    const rest = tools.filter(tool => !isObject(tool) || tool.type !== 'extraction');
    patch({ tools: settings.enabled ? [...rest, agentExtraction(settings) as JsonObject] : rest });
  }} /></>;
}

export function AgentToolConfigurationFields({ draft, patch, discovery }: Props & { discovery: McpSelection }) {
  const { t } = useAppTranslation();
  const rows = new Map<string, ToolConfigurationRow & { identity: AgentToolIdentity | { type: 'mcp'; serverLabel: string } }>();
  const add = (identity: AgentToolIdentity, label: string, source: string, defaults?: ToolOptions) => {
    const key = agentToolKey(identity);
    if (!rows.has(key)) rows.set(key, { key, label, source, identity, options: { ...defaults, ...agentToolOptions(draft.tools, identity) } });
  };
  const local = t('Local');
  const entries = agentToolList(draft.tools);
  for (const { key, server, endpoint } of agentMcpServers(draft.tools)) {
    const options = toolOptions(server);
    const serverKey = `mcp:${key}`;
    rows.set(serverKey, { key: serverKey, label: key, source: t('MCP'), identity: { type: 'mcp', serverLabel: key }, options });
    const found = discovery.connected.find(entry => entry.record.endpoint === endpoint)?.discovery;
    for (const name of [...(found?.tools.map(tool => tool.remoteName) ?? []), ...agentMcpToolNames(server) ?? []]) {
      if (typeof name === 'string' && name && agentMcpAllows(server, name)) add({ type: 'function', name }, name, key, options);
    }
    if (found?.hasResources) add({ type: 'read_resource' }, 'read_resource', local);
  }
  for (const entry of entries) {
    if (!isObject(entry)) continue;
    if (entry.type === 'function' && typeof entry.name === 'string' && entry.name) {
      add({ type: 'function', name: entry.name }, entry.name, t('Blueprint'));
    } else if (entry.type === 'read_resource') add({ type: 'read_resource' }, 'read_resource', local);
  }
  return <ToolConfigurationEditor rows={[...rows.values()]} onChange={(keys, change) => {
    const tools = keys.reduce((current, key) => {
      const { identity } = rows.get(key)!;
      if (identity.type !== 'mcp') return patchAgentTool(current, identity, change);
      const callers = change.allowed_callers;
      return patchAgentMcp(current, identity.serverLabel, {
        ...('allowed_callers' in change && { allowed_callers: callers?.length ? callers : undefined }),
        ...('defer_loading' in change && { defer_loading: change.defer_loading || undefined }),
      });
    }, draft.tools);
    patch({ tools });
  }} />;
}
