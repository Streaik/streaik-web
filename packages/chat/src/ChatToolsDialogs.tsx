import { Button, Select, Switch, TabList } from '@streaik/themes';
import { defaultSchedule, frequencies, type Schedule } from './conversationSchedule';
import type { CatalogModel, ChatModel, HostedMcpTool } from '@streaik/gateway';
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ChatIcon } from './ChatIcon';
import { ChatToolCard } from './ChatToolCard';
import { ExtractionCard, FileReadCard } from './ExtractionCard';
import { attachmentConfigurationError } from './chatExtraction';
import type { extractionStructures } from './chatExtraction';
import { ChatConfigurationSaveCard } from './ChatConfigurationSaveCard';
import type { ChatConfigurationSaveCardProps } from './ChatConfigurationSaveCard';
import { AgentWorkflowCard } from './AgentWorkflowCard';
import type { AgentWorkflowSettings } from './AgentWorkflowCard';
import { AgentSelectField, AgentSwitch } from './AgentToolControls';
import { McpApprovalField } from './McpToolControls';
import { agentBuiltInTools, agentSearchTools } from './agentTools';
import { DialogTabs } from './DialogTabs';
import type { DialogTab } from './DialogTabs';
import { ToolDetails, ToolValue } from './ToolDetails';
import { describeToolOutput } from './toolOutputContent';
import type { HostedSkillPreview } from './agentChatSkills';
import type { Structure } from './structure';
import { chatSearchKinds, composerToolDefaults, defaultChatSearch, hasDedicatedToolSetting, toolConfigurationDefaults } from './chatPreferences';
import { ChatExecutionField } from './ChatExecutionField';
import { ChatModelContextFields } from './ChatModelContextFields';
import type { ChatModelContextServers } from './ChatModelContextFields';
import { chatMcpSettingsKey, normalizeChatModelContext } from './chatModelContext';
import { hostedToolConfigurationKey } from './toolConfiguration';
import type { ChatPreferences, ChatSearchSettings } from './chatPreferences';
import { normalizeToolPolicy, toolPolicyForTurn } from './chatToolPolicy';
import type { ChatToolPolicy } from './chatToolPolicy';
import type { RequestContext } from './chatContext';
import { localPluginAvailability, localPlugins } from './localPlugins';
import type { ChatTool, LocalPluginCapabilities } from './localPlugins';
import { useAppTranslation, useSelectSearch } from './i18n';
import type { LocalSkills } from './useLocalSkills';
import type { RemoteSkills } from './useRemoteSkills';
import { useProviderFilters } from './ProviderFilters';
import { isRemoteSkillOff } from './providerSelection';
import { activeChatProviders, chatProviderLabel, normalizeProviderChatSettings } from './providerChat/settings';
import { commonProviderForm, resolveProviderForm } from './providerForms';
import type { ChatProviderId, ProviderChatSettings } from './providerChat/settings';
import { ProviderChatForm } from './providerChat/forms';
import { ProviderSchemaEditor } from './ProviderSchemaEditor';
import { nativeObject } from './providerChat/settings';
import { ToolConfigurationEditor } from './ToolConfigurationEditor';
import type { ToolConfigurationRow } from './ToolConfigurationEditor';
import { OpenAIRealtimeConfigForm } from './OpenAIRealtimeConfigForm';
import type { LiveClientAgent } from './OpenAIRealtimeConfigForm';
import type { ProviderVoice, VoiceProtocol } from '@streaik/gateway';
import { GoogleRealtimeConfigForm, SpaceXSIRealtimeConfigForm } from './SocketRealtimeConfigForms';
import { gemini4Live } from './socketVoiceSettings';
import { normalizeRealtimeSettings } from './realtimeSettings';
import type { RealtimeSettings } from './realtimeSettings';
import { providerName } from './aiCatalog';
import type { HostedPluginPreview } from './chatHostedPlugins';

type DialogRef = RefObject<HTMLDialogElement | null>;
type ChatSettingsTab = 'general' | 'model-context' | 'tools' | 'tool-configuration' | 'realtime' | ChatProviderId;
const allToolSections = [['hosted', 'Hosted'], ['local', 'Local'], ['choice', 'Choice'], ['plugins', 'Extensions']] as const;
const toolChoices = [['auto', 'Automatic'], ['none', 'None'], ['required', 'Required']] as const;
type ToolSection = (typeof allToolSections)[number][0];

function ToolPolicyFields({ value, onChange, rows, disabled }: {
  value: ChatToolPolicy; onChange: (policy: ChatToolPolicy) => void; rows: readonly ToolConfigurationRow[]; disabled: boolean;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const active = new Map(rows.map(({ key, label }) => [key, label]));
  const effective = toolPolicyForTurn(value, new Set(active.keys()));
  const canRequire = effective.maxToolCalls !== undefined || effective.stopTools.length > 0;
  const update = (patch: Partial<ChatToolPolicy>) => onChange(normalizeToolPolicy({ ...value, ...patch }));
  const options = [...active].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  for (const name of value.stopTools) {
    if (!active.has(name)) options.push({ value: name, label: t('{{tool}} (unavailable)', { tool: name }) });
  }
  return <section className="chat-tool-card">
    <fieldset className="chat-tool-policy-field chat-tool-policy-choice" role="radiogroup" aria-labelledby={`${id}-choice`} disabled={disabled}>
      <legend id={`${id}-choice`}>{t('Tool choice')}</legend>
      <div>{toolChoices.filter(([choice]) => choice !== 'required' || canRequire).map(([choice, label]) =>
        <label key={choice}><input type="radio" name={`${id}-tool-choice`} value={choice} checked={(effective.toolChoice ?? 'auto') === choice}
          onChange={() => update({ toolChoice: choice === 'auto' ? undefined : choice })} />{t(label)}</label>)}</div>
    </fieldset>
    <label className="chat-tool-policy-field"><span>{t('Maximum tool calls')}</span>
      <input type="number" min={1} step={1} value={value.maxToolCalls ?? ''} placeholder={t('Unlimited')} disabled={disabled}
        onChange={event => update({ maxToolCalls: event.currentTarget.valueAsNumber })} />
    </label>
    <div className="chat-tool-policy-field">
      <label htmlFor={`${id}-stop`}>{t('Tools that end the turn')}</label>
      <Select multiple id={`${id}-stop`} label={t('Tools that end the turn')} value={value.stopTools} options={options}
        disabled={disabled || !options.length} placeholder={t(options.length ? 'Select tools' : 'No tools enabled.')}
        search={{ label: t('Search tools'), placeholder: t('Search tools'), emptyMessage: t('No matching tools.') }}
        onValueChange={stopTools => update({ stopTools })} />
    </div>
  </section>;
}

function ChatToolExecutionCard({ title, value = defaultChatSearch, models, onChange, locked, available = true, approval, readOnly }: {
  title: string; value?: ChatSearchSettings; models?: readonly CatalogModel[];
  onChange: (settings: ChatSearchSettings) => void; locked: boolean; available?: boolean; approval?: boolean; readOnly?: boolean;
}) {
  const { t } = useAppTranslation();
  const selectSearch = useSelectSearch();
  const modelOptions = new Map(models?.map(model => [model.id, model.name || model.id]));
  if (value.model && !modelOptions.has(value.model)) modelOptions.set(value.model, value.model);
  return <ChatToolCard title={title} toggle={{ checked: available && value.enabled, disabled: locked || !available,
    onChange: enabled => onChange({ ...value, enabled }) }}>
    {available && value.enabled && <div className="chat-search-fields">
      <AgentSelectField label={t('Execution')} value={value.execution} disabled={locked} options={[
        { value: 'client', label: t('Client') }, { value: 'hosted', label: t('Hosted') },
      ]} onValueChange={execution => onChange({ ...value, execution: execution === 'hosted' ? 'hosted' : 'client' })} />
      {models && <AgentSelectField label={t('Model')} value={value.model ?? ''} disabled={locked} search={selectSearch(t('Search models'))}
        options={[{ value: '', label: t('Default') }, ...[...modelOptions].map(([value, label]) => ({ value, label }))]}
        onValueChange={model => onChange({ ...value, model: model || undefined })} />}
      {approval && <McpApprovalField compactLabel approval={value.require_approval} disabled={locked || value.execution !== 'hosted'}
        onChange={require_approval => onChange({ ...value, require_approval })} />}
    </div>}
    {readOnly && available && value.enabled && <div className="hosted-tool-read-only">
      <AgentSwitch label={t('Read-only')} checked={value.allowed_tools?.read_only === true}
        onChange={locked ? undefined : checked => onChange({ ...value, allowed_tools: checked ? { read_only: true } : undefined })} />
    </div>}
  </ChatToolCard>;
}

export function ChatSettingsDialog({ dialog, value, onChange, toolDefaults, providerDefaults, saveConfiguration, hostedSkillsSupported, hostedPluginsSupported, browserToolsSupported, localToolsSupported, localPluginCapabilities, hasHistory, locked, localSkills, remoteSkills, providerModels, providerRoute, decisionModels, extractionModels, extractionChoices, searchAvailable, toolRows, hostedConfigTools, hostedPluginMcpKeys, namespaceSupported, toolOptionsSupported, toolUsageSupported, voice: voiceContext, modelContext, workflow, activeCounts, structures, schedule, onSchedule }: {
  schedule?: Schedule; onSchedule?: (value?: Schedule) => void;
  dialog: DialogRef; value: ChatPreferences; onChange: (preferences: ChatPreferences) => void;
  toolDefaults?: Pick<ChatPreferences, 'dateTime' | 'resourceRead' | 'search' | 'extraction'>;
  extractionModels: readonly CatalogModel[];
  extractionChoices: ReturnType<typeof extractionStructures>;
  providerDefaults?: ProviderChatSettings;
  structures?: readonly Structure[];
  saveConfiguration?: ChatConfigurationSaveCardProps;
  hostedSkillsSupported: boolean; hostedPluginsSupported: boolean;
  localPluginCapabilities: LocalPluginCapabilities;
  browserToolsSupported: boolean; localToolsSupported: boolean; hasHistory: boolean; locked: boolean; localSkills: LocalSkills; remoteSkills: RemoteSkills;
  providerModels: readonly ChatModel[];
  providerRoute: string;
  decisionModels: readonly CatalogModel[];
  searchAvailable: Readonly<Record<(typeof chatSearchKinds)[number], boolean>>;
  voice?: { protocol: Exclude<VoiceProtocol, ProviderVoice> | 'orbitali' | 'phonic' | 'suissespeech' | 'voicelab' | 'fourhz'; model?: string; models: readonly ChatModel[]; agents: readonly LiveClientAgent[] };
  toolRows: readonly ToolConfigurationRow[]; hostedConfigTools: readonly HostedMcpTool[];
  hostedPluginMcpKeys: ReadonlyMap<string, string>;
  namespaceSupported: boolean; toolOptionsSupported: boolean; toolUsageSupported?: boolean;
  modelContext: ChatModelContextServers;
  activeCounts: { modelContext: number };
  workflow?: AgentWorkflowSettings;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const mcpKeys = new Map<string, string>();
  const hostedRows = hostedConfigTools.flatMap((tool): ToolConfigurationRow[] => {
    if (tool.type === 'tool_search' || tool.type === 'wait' || tool.type === 'resource_read' || tool.type === 'extraction' || tool.type === 'file_read') return [];
    if (tool.type === 'mcp') {
      const settingsKey = hostedPluginMcpKeys.get(tool.server_label) ?? tool.server_url;
      const key = `hosted-mcp:${settingsKey}`;
      mcpKeys.set(key, settingsKey);
      return [{ key, label: modelContext.servers.find(({ record }) => chatMcpSettingsKey(record) === settingsKey)?.record.title ?? tool.server_label,
        source: tool.execution === 'server' ? t('Provider') : t('Hosted'), usageSupported: tool.execution !== 'server',
        asyncSupported: tool.execution !== 'server' && !tool.capabilities?.elicitation?.form,
        options: { allowed_callers: tool.allowed_callers, defer_loading: tool.defer_loading, async: tool.async } }];
    }
    return [{ key: hostedToolConfigurationKey(tool.type), label: t(tool.type === 'date_time' ? 'Date time' : agentSearchTools[tool.type]),
      source: t('Hosted'), usageSupported: true, asyncSupported: true,
      options: { allowed_callers: tool.allowed_callers, defer_loading: tool.defer_loading, async: tool.async } }];
  });
  const [open, setOpen] = useState(false);
  const [requestedTab, setTab] = useState<ChatSettingsTab>('general');
  const [requestedToolSection, setToolSection] = useState<ToolSection>('hosted');
  const toolSections = allToolSections.filter(([key]) => key === 'choice' ? browserToolsSupported
    : key !== 'plugins' || hostedSkillsSupported || hostedPluginsSupported);
  const toolSection = toolSections.some(([key]) => key === requestedToolSection) ? requestedToolSection : 'hosted';
  const [draft, setDraft] = useState<ProviderChatSettings>();
  const [voiceDraft, setVoiceDraft] = useState<RealtimeSettings>();
  const [resetKey, setResetKey] = useState(0);
  const [shellSkillBusy, setShellSkillBusy] = useState(false);
  const providers = activeChatProviders(providerModels.filter(model => commonProviderForm([model], 'language', providerRoute)));
  const voiceProtocol = voiceContext?.protocol;
  const voiceProvider = voiceProtocol === 'google-interactions' ? 'google' : voiceProtocol === 'live' || voiceProtocol === 'realtime' ? 'openai' : voiceProtocol;
  const voiceForm = voiceContext && voiceProvider && resolveProviderForm({ provider: voiceProvider, type: 'audio', route: voiceContext.protocol === 'orbitali' ? 'websocket' : voiceContext.protocol,
    model: voiceContext.model });
  const voice = voiceForm ? voiceContext : undefined;
  if (voice) providers.delete('openai');
  const voiceLabel = providerName(voiceProvider ?? 'openai');
  const voiceSettings = voiceDraft ?? value.realtimeSettings ?? {};
  const hasModelContext = modelContext.servers.length > 0 || !!modelContext.route && modelContext.installed === true;
  const { enabled } = useProviderFilters();
  const remoteSkillOff = (id: string) => isRemoteSkillOff(enabled, id);
  const localToolPlugins = localPlugins.filter(plugin => !hasDedicatedToolSetting(plugin.id) &&
    localPluginAvailability(plugin.id, localPluginCapabilities) !== 'hidden');
  const localCount = localToolPlugins.filter(plugin => value.plugins.includes(plugin.id)).length;
  const dateTime = value.dateTime ?? toolDefaults?.dateTime;
  const resourceRead = value.resourceRead ?? toolDefaults?.resourceRead;
  const search = { ...toolDefaults?.search, ...value.search };
  const extraction = value.extraction ?? toolDefaults?.extraction;
  const fileRead = value.fileRead;
  const attachmentIssue = attachmentConfigurationError(fileRead, extraction);
  const hostedCount = Number(!!dateTime?.enabled) + Number(!!value.wait?.enabled) + Number(!!structures && !!fileRead?.enabled) + Number(!!structures && !!extractionChoices.length && !!extraction?.enabled) +
    chatSearchKinds.filter(kind => searchAvailable[kind] && search[kind]?.enabled).length;
  const tabs: DialogTab<ChatSettingsTab>[] = [['general', t('General')]];
  const counted = (label: string, count: number) => count > 0 ? `${label} (${count.toLocaleString()})` : label;
  if (hasModelContext) tabs.push(['model-context', counted(t('Model Context'), activeCounts.modelContext)]);
  tabs.push(['tools', counted(t('Tools'), hostedCount + localCount)]);
  tabs.push(['tool-configuration', t('Configuration'), undefined, !toolRows.length && !hostedRows.length]);
  if (voice) tabs.push(['realtime', voiceLabel]);
  for (const provider of providers.keys()) tabs.push([provider, chatProviderLabel(provider) ?? providerName(provider)]);
  const tab = tabs.some(([key, , , disabled]) => key === requestedTab && !disabled) ? requestedTab : 'general';
  if (tab !== requestedTab) setTab(tab);
  const providerTab = [...providers.keys()].find(provider => provider === tab);
  const providerSettings = draft ?? value.providerSettings;
  return <dialog ref={dialog} className="chat-settings chat-tools-dialog" aria-labelledby={`${id}-title`} onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
  }} onClose={() => {
    setOpen(false);
    setTab('general'); setToolSection('hosted'); setDraft(undefined); setVoiceDraft(undefined);
  }}>
    <header className="chat-settings-header">
      <h2 id={`${id}-title`}>{t('Settings')}</h2>
      <Button className="chat-close" variant="subtle" aria-label={t('Close chat settings')} onClick={() => dialog.current?.close()}><ChatIcon name="close" /></Button>
    </header>
    <DialogTabs id={id} label={t('Chat settings sections')} tabs={tabs} value={tab} onChange={setTab} />
    <div id={`${id}-general-panel`} role="tabpanel" aria-labelledby={`${id}-general-tab`} hidden={tab !== 'general'}>
      <div className="chat-preference-cards">
        {structures && <section className="chat-tool-card" aria-labelledby={`${id}-ai`}>
          <h3 id={`${id}-ai`}>{t('Artificial Intelligence')}</h3>
          <div className="structure-preferences">
            <label>{t('Structure')}<select className="ui-input" disabled={locked}
              value={structures.some(item => item.id === value.structureId) ? value.structureId : ''}
              onChange={event => onChange({ ...value, structureId: event.currentTarget.value || undefined })}>
              <option value="">{t('Default')}</option>
              {[...structures].sort((a, b) => a.format.name.localeCompare(b.format.name)).map(item =>
                <option key={item.id} value={item.id}>{item.format.name}</option>)}
            </select></label>
            <label>{t('Effort')}<select className="ui-input" disabled={locked} value={value.reasoning}
              onChange={event => {
                const selected = event.currentTarget.value;
                if (selected === 'none' || selected === 'low' || selected === 'medium' || selected === 'high')
                  onChange({ ...value, reasoning: selected });
              }}>
              <option value="none">{t('Default')}</option><option value="low">{t('Low')}</option>
              <option value="medium">{t('Medium')}</option><option value="high">{t('High')}</option>
            </select></label>
          </div>
        </section>}
        <section className="chat-tool-card" aria-labelledby={`${id}-chat`}>
          <h3 id={`${id}-chat`}>{t('Chat')}</h3>
          <label htmlFor={`${id}-delay`}>{t('Delay ({{delay, number}} ms)', { delay: value.delay })}</label>
          <input id={`${id}-delay`} type="range" min={0} max={1000} step={10} value={value.delay}
            onChange={event => onChange({ ...value, delay: event.currentTarget.valueAsNumber })} />
        </section>
        {workflow && <AgentWorkflowCard {...workflow} disabled={locked} />}
        {onSchedule && <section className="chat-tool-card" aria-labelledby={`${id}-schedule`}>
          <div className="chat-tool-card-heading">
            <h3 id={`${id}-schedule`}>{t('Schedule')}</h3>
            <Switch label={t('Schedule')} hideLabel checked={!!schedule} disabled={locked}
              onCheckedChange={enabled => onSchedule(enabled ? defaultSchedule() : undefined)} />
          </div>
          {schedule && <div className="structure-preferences">
            <label>{t('Repeat')}<select className="ui-input" value={schedule.frequency} disabled={locked}
              onChange={event => onSchedule({ ...schedule, frequency: event.currentTarget.value as Schedule['frequency'] })}>
              {frequencies.map(value => <option key={value} value={value}>{t(value)}</option>)}
            </select></label>
            <label>{t('Start')}<input className="ui-input" type="datetime-local" value={schedule.start} disabled={locked}
              onChange={event => onSchedule({ ...schedule, start: event.currentTarget.value })} /></label>
          </div>}
        </section>}
        {open && saveConfiguration && <ChatConfigurationSaveCard {...saveConfiguration} />}
      </div>
    </div>
    {hasModelContext && <div id={`${id}-model-context-panel`} role="tabpanel" aria-labelledby={`${id}-model-context-tab`} hidden={tab !== 'model-context'}>
      {tab === 'model-context' && <ChatModelContextFields {...modelContext} locked={locked} value={value.modelContext} defaultElicitation={value.mcp.formElicitation}
        onChange={modelContext => onChange({ ...value, modelContext })} />}
    </div>}
    <div id={`${id}-tools-panel`} className="chat-tool-sections" role="tabpanel" aria-labelledby={`${id}-tools-tab`} hidden={tab !== 'tools'}>
      <TabList vertical className="settings-side-tabs" label={t('Tool sections')} moreLabel={t('More tabs')}
        value={toolSection} onValueChange={setToolSection} items={toolSections.map(([key, label]) => ({ value: key, label: t(label), title: t(label),
          id: `${id}-tools-${key}-tab`, panelId: `${id}-tools-${key}-panel`, icon: <ChatIcon name={key} /> }))}
        fallback={<div className="chat-settings-tabs" role="tablist" aria-label={t('Tool sections')} aria-orientation="vertical">
          {toolSections.map(([key, label], index) => <button key={key} type="button" role="tab" id={`${id}-tools-${key}-tab`}
            aria-label={t(label)} aria-selected={toolSection === key} aria-controls={`${id}-tools-${key}-panel`} tabIndex={toolSection === key ? 0 : -1}
            onClick={() => setToolSection(key)} onKeyDown={event => {
              let next: number;
              switch (event.key) {
                case 'ArrowDown': next = (index + 1) % toolSections.length; break;
                case 'ArrowUp': next = (index + toolSections.length - 1) % toolSections.length; break;
                case 'Home': next = 0; break;
                case 'End': next = toolSections.length - 1; break;
                default: return;
              }
              event.preventDefault();
              setToolSection(toolSections[next][0]);
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
            }}><ChatIcon name={key} /><span className="chat-tool-section-label">{t(label)}</span></button>)}
        </div>} />
      <div id={`${id}-tools-hosted-panel`} role="tabpanel" aria-labelledby={`${id}-tools-hosted-tab`} hidden={toolSection !== 'hosted'}>
        <div className="chat-tool-list">
          <ChatToolExecutionCard title={t('Date time')} value={dateTime} locked={locked} approval
            onChange={dateTime => onChange({ ...value, dateTime })} />
          <ChatToolExecutionCard title={t('Wait')} value={value.wait} locked={locked}
            onChange={wait => onChange({ ...value, wait })} />
          {chatSearchKinds.map(kind => <Fragment key={kind}>
            {kind === 'resourceSearch' && <ChatToolExecutionCard title={t('Read resources')} value={resourceRead} locked={locked}
              onChange={resourceRead => onChange({ ...value, resourceRead })} />}
            <ChatToolExecutionCard title={t(agentSearchTools[{ toolSearch: 'tool_search', resourceSearch: 'resource_search', skillDiscovery: 'skill_discovery' }[kind] as keyof typeof agentSearchTools])}
            value={search[kind]} models={decisionModels} locked={locked} available={searchAvailable[kind]}
            approval={kind !== 'toolSearch'} readOnly={kind === 'skillDiscovery'}
            onChange={settings => onChange({ ...value, search: { ...value.search, [kind]: settings } })} />
           </Fragment>)}
          {structures && <FileReadCard value={fileRead} locked={locked} onChange={fileRead => onChange({ ...value, fileRead })} />}
          {structures && <ExtractionCard value={extraction} locked={locked} models={extractionModels} structures={extractionChoices}
            onChange={extraction => onChange({ ...value, extraction })} />}
          {structures && attachmentIssue && <div role="alert">{t(attachmentIssue)}</div>}
        </div>
      </div>
      <div id={`${id}-tools-local-panel`} role="tabpanel" aria-labelledby={`${id}-tools-local-tab`} hidden={toolSection !== 'local'}>
        <section className="chat-tool-card">
          <div className="chat-tool-switches">
            {localToolPlugins.map(plugin => <Switch key={plugin.id} label={t(plugin.label)} checked={value.plugins.includes(plugin.id)}
              disabled={locked || !localToolsSupported || localPluginAvailability(plugin.id, localPluginCapabilities) !== 'enabled' || (plugin.requiresHistory && !hasHistory)}
              onCheckedChange={checked => onChange({ ...value, plugins: checked ? [...value.plugins, plugin.id]
                : value.plugins.filter(id => id !== plugin.id) })} />)}
          </div>
          {localToolsSupported && !hasHistory && <p>{t('Chat History requires a local history profile.')}</p>}
        </section>
      </div>
      {browserToolsSupported && <div id={`${id}-tools-choice-panel`} role="tabpanel" aria-labelledby={`${id}-tools-choice-tab`} hidden={toolSection !== 'choice'}>
        <ToolPolicyFields value={value.toolPolicy} rows={toolRows} disabled={locked}
          onChange={toolPolicy => onChange({ ...value, toolPolicy })} />
      </div>}
      <div id={`${id}-tools-plugins-panel`} role="tabpanel" aria-labelledby={`${id}-tools-plugins-tab`} hidden={toolSection !== 'plugins'}>
        <div className="chat-tool-list">
          {hostedSkillsSupported && <ChatToolCard title={t('Skills')}>
            <ChatExecutionField value={value.skillExecution} disabled={locked}
              onChange={skillExecution => onChange({ ...value, skillExecution })} />
          </ChatToolCard>}
          {hostedPluginsSupported && <ChatToolCard title={t('Plugins')}>
            <ChatExecutionField value={value.agentPluginExecution} disabled={locked}
              onChange={execution => onChange({ ...value, agentPluginExecution: execution === 'provider' ? undefined : execution })} />
          </ChatToolCard>}
        </div>
      </div>
    </div>
    <div id={`${id}-tool-configuration-panel`} role="tabpanel" aria-labelledby={`${id}-tool-configuration-tab`} hidden={tab !== 'tool-configuration'}>
      {tab === 'tool-configuration' && <>
        {!toolOptionsSupported && !!toolRows.length && <p>{t('This route does not send tool usage or search options.')}</p>}
        <ToolConfigurationEditor rows={[...toolRows, ...hostedRows]} disabled={locked} usageSupported={toolUsageSupported}
          namespaces={{ checked: value.useToolNamespaces, disabled: !namespaceSupported,
          onChange: useToolNamespaces => onChange({ ...value, useToolNamespaces }) }} onChange={(keys, patch) => {
          const toolRequestConfig = { ...value.toolRequestConfig, ...Object.fromEntries(keys.filter(key => !mcpKeys.has(key)).map(key =>
            [key, { ...(Object.hasOwn(value.toolRequestConfig, key) && value.toolRequestConfig[key]), ...patch }])) };
          const servers = { ...value.modelContext?.servers };
          for (const key of keys) {
            const endpoint = mcpKeys.get(key);
            if (!endpoint) continue;
            servers[endpoint] = { ...servers[endpoint],
              ...('allowed_callers' in patch && { allowedCallers: patch.allowed_callers?.length ? patch.allowed_callers : undefined }),
              ...('defer_loading' in patch && { deferLoading: patch.defer_loading }), ...('async' in patch && { async: patch.async }) };
          }
          onChange({ ...value, toolRequestConfig, modelContext: normalizeChatModelContext({ ...value.modelContext, servers }) });
        }} />
      </>}
    </div>
    {voice && <div id={`${id}-realtime-panel`} role="tabpanel" aria-labelledby={`${id}-realtime-tab`} hidden={tab !== 'realtime'}>
      {tab === 'realtime' && <fieldset className="chat-provider-fields" disabled={locked} aria-label={voiceLabel}>
        {voiceProvider === 'google' ? <GoogleRealtimeConfigForm value={voiceSettings.google ?? {}}
          modern={voice.protocol === 'google-interactions' || voice.model === gemini4Live} interactions={voice.protocol === 'google-interactions'}
          onChange={google => setVoiceDraft({ ...voiceSettings, google })} />
          : voice.protocol === 'spacexsi' ? <SpaceXSIRealtimeConfigForm value={voiceSettings.spacexsi ?? {}}
            onChange={spacexsi => setVoiceDraft({ ...voiceSettings, spacexsi })} />
            : voice.protocol === 'fourhz' && voiceForm ? <ProviderSchemaEditor schema={voiceForm.schema} value={nativeObject(voiceSettings.fourhz) ?? {}}
              onChange={fourhz => setVoiceDraft({ ...voiceSettings, fourhz })} />
            : voice.protocol === 'orbitali' && voiceForm ? <ProviderSchemaEditor schema={voiceForm.schema} value={nativeObject(voiceSettings.orbitali) ?? {}}
              onChange={orbitali => setVoiceDraft({ ...voiceSettings, orbitali })} />
            : voice.protocol === 'voicelab' && voiceForm ? <ProviderSchemaEditor schema={voiceForm.schema} value={nativeObject(voiceSettings.voicelab) ?? {}}
              onChange={voicelab => setVoiceDraft({ ...voiceSettings, voicelab })} />
            : voice.protocol === 'phonic' && voiceForm ? <ProviderSchemaEditor schema={voiceForm.schema} value={nativeObject(voiceSettings.phonic) ?? {}}
              onChange={phonic => setVoiceDraft({ ...voiceSettings, phonic })} />
            : voice.protocol === 'suissespeech' && voiceForm ? <ProviderSchemaEditor schema={voiceForm.schema} value={nativeObject(voiceSettings.suissespeech) ?? {}}
              onChange={suissespeech => setVoiceDraft({ ...voiceSettings, suissespeech })} />
            : (voice.protocol === 'live' || voice.protocol === 'realtime') && <OpenAIRealtimeConfigForm value={voiceSettings} onChange={setVoiceDraft}
              model={voice.model} models={voice.models} agents={voice.agents} protocol={voice.protocol} />}
      </fieldset>}
    </div>}
    {[...providers].map(([provider, models]) => <div key={provider} id={`${id}-${provider}-panel`}
      role="tabpanel" aria-labelledby={`${id}-${provider}-tab`} hidden={tab !== provider}>
      {tab === provider && <fieldset className="chat-provider-fields" disabled={locked} aria-label={chatProviderLabel(provider) ?? providerName(provider)}>
        <ProviderChatForm key={resetKey} provider={provider} route={providerRoute} value={providerSettings[provider] ?? providerDefaults?.[provider] ?? {}} models={models}
          shellSkills={{ local: localSkills, remote: remoteSkills, remoteSkillOff, onBusyChange: setShellSkillBusy }}
          onChange={next => {
            if (dialog.current?.open) setDraft(current => ({ ...(current ?? value.providerSettings), [provider]: next }));
          }} />
      </fieldset>}
    </div>)}
    <footer className="chat-tool-footer">
      <Button variant="subtle" disabled={locked} onClick={() => {
        if (tab === 'realtime' && voice) {
          setVoiceDraft(current => ({ ...(current ?? value.realtimeSettings), [voice.protocol === 'google-interactions' ? 'google' : voice.protocol]: undefined }));
        } else if (providerTab) {
          setDraft(current => ({ ...(current ?? value.providerSettings), [providerTab]: undefined }));
          setResetKey(key => key + 1);
        } else if (tab === 'model-context') onChange({ ...value, modelContext: undefined });
        else if (tab === 'tools' && toolSection === 'plugins') onChange({ ...value, ...(hostedSkillsSupported && { skillExecution: undefined }),
          ...(hostedPluginsSupported && { agentPluginExecution: undefined }) });
        else onChange({ ...value, ...(tab === 'tool-configuration' ? toolConfigurationDefaults : composerToolDefaults),
          ...(tab === 'tools' && { dateTime: undefined, wait: undefined, fileRead: undefined, extraction: undefined, resourceRead: undefined, search: {} }) });
      }}>{t(providerTab ? 'Reset provider settings' : 'Defaults')}</Button>
      <Button variant={draft || voiceDraft ? 'subtle' : undefined} onClick={() => dialog.current?.close()}>{t(draft || voiceDraft ? 'Cancel' : 'Close')}</Button>
      {(providerTab || draft || tab === 'realtime' || voiceDraft) && <Button disabled={locked || shellSkillBusy || (!draft && !voiceDraft)} onClick={() => {
        onChange({ ...value, ...(draft && { providerSettings: normalizeProviderChatSettings(draft) }),
          ...(voiceDraft && { realtimeSettings: normalizeRealtimeSettings(voiceDraft) }) });
        dialog.current?.close();
      }}>{t('Save')}</Button>}
    </footer>
  </dialog>;
}

function ToolSchema({ title, value }: { title: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary>{title}</summary>{open && <ToolValue value={value} />}</details>;
}

function HostedToolCard({ name, title, options, description, provider }: {
  name: string; title: string; options: object; description?: string; provider?: boolean;
}) {
  const { t } = useAppTranslation();
  return <section className="chat-tool-card">
    <h3>{title}</h3>
    <code>{name}</code>
    <div className="chat-tool-badges"><span className="chat-tool-badge">{t(provider ? 'Provider' : 'Hosted')}</span></div>
    {description && <p>{description}</p>}
    <ToolSchema title={t('Tool contract')} value={{ type: 'object', [name]: options }} />
  </section>;
}

export function ViewContextDialog({ context, showSystem, showUser, tools, clientWait, hostedMcp, hostedContexts, hostedSkills, hostedPlugins, onClose }: {
  context?: RequestContext; showSystem: boolean; showUser: boolean; tools: readonly ChatTool[]; hostedMcp: readonly HostedMcpTool[];
  clientWait?: { name: string; description?: string; inputSchema: unknown };
  hostedContexts?: readonly import('./mcpChatContext').HostedMcpContext[];
  hostedSkills?: readonly HostedSkillPreview[]; hostedPlugins?: readonly HostedPluginPreview[]; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  type ContextTab = 'system' | 'instructions' | 'user' | 'mcp' | 'tools' | 'skills';
  const [selectedTab, setTab] = useState<ContextTab>();
  const instructions = context?.chatInstructions;
  const skills = context?.skills?.skills ?? [];
  const hasHostedSkills = !!hostedSkills?.length;
  const hasHostedPlugins = !!hostedPlugins?.length;
  const toolCount = tools.length + hostedMcp.filter(tool => tool.type !== 'resource_read').length + Number(!!clientWait) + Number(hasHostedSkills) + Number(hasHostedPlugins);
  const tabs: [ContextTab, string][] = [];
  if (showSystem) tabs.push(['system', t('System')]);
  if (instructions) tabs.push(['instructions', t('Instructions')]);
  if (showUser) tabs.push(['user', t('User')]);
  const configuredMcp = hostedMcp.filter(tool => tool.type === 'mcp');
  const connected = [...(context?.mcp ?? []).map(block => ({ block, location: 'Client' as const })),
    ...(hostedContexts ?? []).flatMap(({ blocks, location }) => blocks.map(block => ({ block, location: location === 'gateway' ? 'Gateway' as const : 'Agent' as const })))];
  const hasMcp = !!(connected.length || context?.resourceSearchInstructions || configuredMcp.length);
  if (hasMcp) tabs.push(['mcp', t('Model Context')]);
  if (toolCount) tabs.push(['tools', t('Tools ({{count, number}})', { count: toolCount })]);
  if (skills.length) tabs.push(['skills', t('Skills')]);
  const tab = tabs.find(([key]) => key === selectedTab)?.[0] ?? tabs[0]?.[0];
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="chat-settings chat-tools-dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
    <header className="chat-settings-header">
      <h2 id={`${id}-title`}>{t('Context')}</h2>
      <Button className="chat-close" variant="subtle" aria-label={t('Close')} onClick={() => dialog.current?.close()}><ChatIcon name="close" /></Button>
    </header>
    {tab ? <DialogTabs id={id} label={t('Context sections')} tabs={tabs} value={tab} onChange={setTab} />
      : <p>{t('No additional context.')}</p>}
    {(['system', 'user'] as const).filter(key => key === 'system' ? showSystem : showUser).map(key => <div key={key} id={`${id}-${key}-panel`} role="tabpanel" tabIndex={0}
      aria-labelledby={`${id}-${key}-tab`} hidden={tab !== key}>
      {tab === key && context?.[key] && <section className="chat-tool-card"><h3>{t(key === 'system' ? 'System context' : 'User context')}</h3>
        <ToolValue value={context[key]} /></section>}
      {!context?.[key] && <p>{t('No additional context.')}</p>}
    </div>)}
    {hasMcp && <div id={`${id}-mcp-panel`} role="tabpanel" tabIndex={0}
      aria-labelledby={`${id}-mcp-tab`} hidden={tab !== 'mcp'}>{tab === 'mcp' && <div className="chat-tool-list">
        {connected.map(({ block: { modelContextProtocolServer: server, instructions, resources, resourceTemplates, readTool }, location }) =>
          <section key={`${location}:${server.serverId ?? server.server_label}`} className="chat-tool-card">
            <h3>{server.title || server.name || server.serverId || server.server_label}{location !== 'Client' && ` · ${t(location)}`}</h3>
            {instructions && <ToolValue value={instructions} />}
            <ToolValue value={{ ...server, ...(readTool && { readTool }), ...(resources?.length && { resources }),
              ...(resourceTemplates?.length && { resourceTemplates }) }} />
          </section>)}
        {context?.resourceSearchInstructions && <ToolValue value={context.resourceSearchInstructions} />}
        {configuredMcp.filter(tool => tool.execution === 'server' || !connected.some(({ block, location }) =>
          location !== 'Client' && block.modelContextProtocolServer.server_label === tool.server_label)).map(tool => <section key={tool.server_label} className="chat-tool-card">
          <h3>{tool.server_label} · {t(tool.execution === 'server' ? 'Provider' : 'Hosted')}</h3>
          <p>{t(tool.execution === 'server' ? 'Discovery is managed by the provider.' : 'Host context not yet available.')}</p>
        </section>)}
      </div>}</div>}
    {instructions && <div id={`${id}-instructions-panel`} role="tabpanel" tabIndex={0}
      aria-labelledby={`${id}-instructions-tab`} hidden={tab !== 'instructions'}>
      {tab === 'instructions' && <section className="chat-tool-card"><h3>{t('Instructions')}</h3><ToolValue value={instructions} /></section>}
    </div>}
    {toolCount > 0 && <div id={`${id}-tools-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-tools-tab`} hidden={tab !== 'tools'}>
      {tab === 'tools' && <div className="chat-tool-list">{tools.map(item => {
        const remote = item.source === 'mcp' ? item.tool : undefined;
        const labels = item.source === 'local' ? [t(item.plugin.label)] : item.source === 'skill' ? [t('Skills')] : remote ? [remote.server.title] : [t('MCP'), t('Read-only')];
        if (remote?.annotations?.readOnlyHint) labels.push(t('Read-only'));
        if (remote?.annotations?.idempotentHint) labels.push(t('Idempotent'));
        if (remote?.annotations?.destructiveHint) labels.push(t('Destructive'));
        if (remote?.annotations?.openWorldHint) labels.push(t('Open world'));
        return <section key={item.definition.name} className="chat-tool-card">
          <h3>{remote?.title || remote?.annotations?.title || remote?.remoteName || item.definition.name}</h3>
          {(remote?.title || remote?.remoteName) && <code>{item.definition.name}</code>}
          <div className="chat-tool-badges">{labels.map((label, index) => <span key={index} className="chat-tool-badge">{label}</span>)}</div>
          {item.definition.description && <p>{item.definition.description}</p>}
          <ToolSchema title={t('Input schema')} value={item.definition.inputSchema} />
          {remote?.outputSchema && <ToolSchema title={t('Output schema')} value={remote.outputSchema} />}
        </section>;
      })}
        {clientWait && <section className="chat-tool-card">
          <h3>{clientWait.name}</h3>
          <div className="chat-tool-badges"><span className="chat-tool-badge">{t('Client')}</span></div>
          <p>{clientWait.description}</p>
          <ToolSchema title={t('Input schema')} value={clientWait.inputSchema} />
        </section>}
        {hostedMcp.map((tool, index) => {
          if (tool.type === 'mcp') {
            const { type, headers: _headers, authorization: _authorization, ...options } = tool;
            return <HostedToolCard key={`hosted:mcp:${index}:${options.server_label}`} name={type} title={options.server_label}
              description={options.server_description} options={options} provider={options.execution === 'server'} />;
          }
          const { type, ...options } = tool;
          if (type === 'resource_read') return null;
          return <HostedToolCard key={`hosted:${type}`} name={type} title={t(type === 'wait' ? 'Wait' : agentBuiltInTools[type])} options={options} />;
        })}
        {hasHostedSkills && <HostedToolCard name="skills" title={t('Skills')} options={{ skills: hostedSkills }} />}
        {hasHostedPlugins && <HostedToolCard name="plugins" title={t('Plugins')} options={{ plugins: hostedPlugins }} />}
      </div>}
    </div>}
    {skills.length > 0 && <div id={`${id}-skills-panel`} className="chat-skill-cards" role="tabpanel" tabIndex={0}
      aria-labelledby={`${id}-skills-tab`} hidden={tab !== 'skills'}>
      {skills.map(({ skill_id, name, description }) => <article key={skill_id} className="chat-tool-card chat-context-skill-card">
        <h3>{name}</h3>
        <code>{skill_id}</code>
        <p>{description}</p>
      </article>)}
    </div>}
  </dialog>;
}

export type ToolReview = { id: string; name: string; input: unknown; disabled?: boolean } & (
  { kind: 'result'; output: unknown } | { kind: 'execution'; approveOnly?: boolean });

export function ToolApprovalDialog({ review, onAnswer, onStop }: {
  review: ToolReview; onAnswer: (approved: boolean) => void; onStop: () => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const output = review.kind === 'result' ? review.output : undefined;
  const approveOnly = review.kind === 'execution' && review.approveOnly;
  const result = useMemo(() => describeToolOutput(output), [output]);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    return () => node?.close();
  }, []);
  return <dialog ref={dialog} className="chat-settings chat-tools-dialog chat-approval-dialog" aria-labelledby={`${id}-title`}
    onCancel={event => { event.preventDefault(); if (!review.disabled) { if (approveOnly) onStop(); else onAnswer(false); } }}>
    <header className="chat-settings-header">
      <h2 id={`${id}-title`}>{t(review.kind === 'result' ? 'Review tool result' : 'Tool')}</h2>
    </header>
    <div className="chat-approval-name"><ChatIcon name="tool" /><strong>{review.name}</strong></div>
    {(!approveOnly || review.input != null) && <ToolDetails input={review.input} result={result} mode={review.kind} />}
    <footer className="chat-tool-footer">
      {!approveOnly && <Button type="button" variant="subtle" onClick={onStop}>{t('Stop')}</Button>}
      {!approveOnly && <Button type="button" disabled={review.disabled} onClick={() => onAnswer(false)}>{t('Decline')}</Button>}
      <Button type="button" variant="primary" disabled={review.disabled} onClick={() => onAnswer(true)}>
        {t(review.kind === 'result' ? 'Approve and share' : 'Approve')}
      </Button>
    </footer>
  </dialog>;
}
