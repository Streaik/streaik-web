import { Button } from '@streaik/themes';
import type { CatalogModel, Gateway } from '@streaik/gateway';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { AgentEntry } from './agentCatalog';
import { AgentDraftError, createAgentDraft, saveAgentDraft } from './agentDraft';
import type { AgentDraft, AgentTab } from './agentDraft';
import type { AgentDefinition } from './agentDefinition';
import { AgentDetailsFields, AgentGeneralFields, AgentModelsFields, AgentRealtimeFields } from './AgentEditorFields';
import { AgentModelContextFields } from './AgentModelContextFields';
import { AgentProviderFields, agentProviderGroups } from './AgentProviderFields';
import { AgentSkillFields } from './AgentSkillFields';
import { AgentPluginFields } from './AgentPluginFields';
import { agentPluginsTools, patchAgentPlugins } from './agentPluginTools';
import type { InstalledPlugin } from './agentPlugins';
import type { Structure } from './structure';
import { ChatExecutionField } from './ChatExecutionField';
import { agentSkillsTool, patchAgentSkills } from './agentTools';
import { patchAgentProviderModels, withAgentProviderOptions } from './agentProviderSettings';
import { ChatIcon } from './ChatIcon';
import { DialogTabs } from './DialogTabs';
import { useAppTranslation } from './i18n';
import { chatProviderLabel } from './providerChat/settings';
import type { ChatProviderId, NativeOptions } from './providerChat/settings';
import type { McpOptions } from './mcp';

import { AgentToolConfigurationFields, AgentToolsFields } from './AgentToolFields';
import { AgentTestsFields } from './AgentTestsFields';
import { useMcpSelection } from './useMcpServers';
import type { McpServers } from './useMcpServers';
import type { LocalSkills } from './useLocalSkills';
import type { RemoteSkills } from './useRemoteSkills';

const baseTabs = [['general', 'General'], ['models', 'Models'], ['details', 'Details'], ['realtime', 'Realtime'],
  ['model-context', 'Model Context'], ['tools', 'Tools'], ['tool-configuration', 'Configuration'], ['skills', 'Skills'],
  ['plugins', 'Plugins'], ['tests', 'Tests']] as const;
type EditorTab = AgentTab | `provider-${ChatProviderId}`;

export function AgentDialog({ title, children, onClose, pending }: {
  title: string; children: (close: () => void) => ReactNode; onClose: () => void; pending?: boolean;
}) {
  const { t } = useAppTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  return <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose} onCancel={event => { if (pending) event.preventDefault(); }}
    className="chat-settings agent-dialog">
    <div className="chat-settings-header"><h2 id={titleId}>{title}</h2>
      <Button className="chat-close" aria-label={t('Close')} title={t('Close')} variant="subtle" disabled={pending}
        onClick={() => dialog.current?.close()}><ChatIcon name="close" /></Button>
    </div>
    {children(() => dialog.current?.close())}
  </dialog>;
}

export function AgentEditor({ entry, seed, catalog, catalogStatus, tags, mcpServers, mcpOptions, localSkills, remoteSkills, installedPlugins, structures, gateway, onSave, onClose }: {
  entry?: AgentEntry; seed?: AgentDefinition; catalog: readonly CatalogModel[]; catalogStatus?: string; tags: readonly string[];
  mcpServers: McpServers; mcpOptions?: McpOptions; localSkills: LocalSkills; remoteSkills: RemoteSkills; gateway: Gateway;
  installedPlugins: readonly InstalledPlugin[];
  structures: readonly Structure[];
  onSave: (definition: AgentDefinition, entry?: AgentEntry) => void; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const source = entry?.definition ?? seed;
  const [initial] = useState(() => createAgentDraft(source));
  const [draft, setDraft] = useState(initial);
  const skills = agentSkillsTool(draft.tools);
  const plugins = useMemo(() => agentPluginsTools(draft.tools), [draft.tools]);
  const [skillBusy, setSkillBusy] = useState(false);
  const [shellSkillBusy, setShellSkillBusy] = useState(false);
  const [pluginBusy, setPluginBusy] = useState(false);
  const discovery = useMcpSelection(mcpServers);
  const [requestedTab, setTab] = useState<EditorTab>('general');
  const [error, setError] = useState<Error>();
  const formRoute = draft.route ?? '/api/chat';
  const providers = agentProviderGroups(draft.models, catalog, formRoute);
  const providerTabs = Array.from(providers, ([provider, entries]) => ({ provider, entries, key: `provider-${provider}` as const }));
  const tabs = [...baseTabs, ...providerTabs.map(({ key, provider }) => [key, chatProviderLabel(provider) ?? provider] as const)];
  const tab = tabs.some(([key]) => key === requestedTab) ? requestedTab : 'general';
  const id = useId();
  const panels = useRef<HTMLDivElement>(null);
  const dialogHost = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => { if (panels.current) panels.current.scrollTop = 0; }, [tab]);
  useLayoutEffect(() => { if (error) alert.current?.focus(); }, [error]);

  function patch(fields: Partial<AgentDraft>) {
    setDraft((old) => ({ ...old, ...fields }));
    setError(undefined);
  }

  function patchModel(index: number, options: NativeOptions) {
    setDraft(old => ({ ...old, models: old.models.map((model, i) => i === index ? withAgentProviderOptions(model, options) : model) }));
    setError(undefined);
  }

  function patchProvider(provider: ChatProviderId, indexes: readonly number[], previous: NativeOptions, next: NativeOptions) {
    setDraft(old => {
      const changed = patchAgentProviderModels(indexes.map(index => old.models[index]), provider, previous, next);
      const updates = new Map(indexes.map((index, i) => [index, changed[i]]));
      return { ...old, models: old.models.map((model, i) => updates.get(i) ?? model) };
    });
    setError(undefined);
  }

  function save(event: FormEvent<HTMLFormElement>, close: () => void) {
    event.preventDefault();
    if (skillBusy || shellSkillBusy || pluginBusy) return;
    try {
      onSave(saveAgentDraft(draft, source), entry);
      close();
    } catch (error) {
      setTab(error instanceof AgentDraftError ? error.tab : 'general');
      setError(error instanceof Error ? error : new Error('Could not save this agent.'));
    }
  }

  return <AgentDialog title={t('Agent')} onClose={onClose}>{(close) => <>
    <form className="agent-form" noValidate onSubmit={(event) => save(event, close)}>
      <DialogTabs id={id} label={t('Agent settings')} className="catalog-tabs" value={tab} onChange={setTab}
        tabs={tabs.map(([key, label]) => [key, t(label)])} />
      <div className="agent-panels" ref={panels}>
        {baseTabs.map(([key]) => <section key={key} className="agent-panel" id={`${id}-${key}-panel`} role="tabpanel"
          aria-labelledby={`${id}-${key}-tab`} hidden={key !== tab}>
          {key === 'general' ? <AgentGeneralFields {...{ draft, patch, structures }} sample={entry?.source === 'sample'} />
            : key === 'models' ? <AgentModelsFields {...{ draft, initial, patch, catalog, catalogStatus }} />
            : key === 'details' ? <AgentDetailsFields {...{ draft, patch, tags }} />
              : key === 'realtime' ? <AgentRealtimeFields {...{ draft, initial, patch, catalog, catalogStatus }} />
                : key === 'model-context' ? <AgentModelContextFields {...{ draft, patch, discovery, dialogHost }} store={mcpServers} options={mcpOptions} />
                 : key === 'skills' ? <AgentSkillFields active={tab === 'skills'} skills={skills?.skills}
                     execution={<ChatExecutionField value={skills?.execution === 'server' ? 'hosted' : skills?.execution === 'client' ? 'client' : undefined}
                       onChange={mode => patch({ tools: patchAgentSkills(draft.tools, { execution: mode === 'hosted' ? 'server' : mode === 'client' ? 'client' : undefined }) })} />}
                      onChange={entries => {
                        setDraft(old => ({ ...old, tools: patchAgentSkills(old.tools, { skills: entries ?? [] }) }));
                        setError(undefined);
                      }}
                     onBusyChange={setSkillBusy} local={localSkills} remote={remoteSkills} gateway={gateway} />
                   : key === 'tools' ? <AgentToolsFields {...{ draft, patch, catalog, structures }} />
                      : key === 'tool-configuration' ? <AgentToolConfigurationFields {...{ draft, patch, discovery }} />
                        : key === 'tests' ? <AgentTestsFields value={draft.evaluations} onChange={evaluations => patch({ evaluations })} />
                       : <AgentPluginFields active={tab === 'plugins'} tools={plugins} installed={installedPlugins}
                         onBusyChange={setPluginBusy} onChange={(fields, slot) => {
                           setDraft(old => ({ ...old, tools: patchAgentPlugins(old.tools, fields, slot) }));
                           setError(undefined);
                         }} />}
        </section>)}
        {providerTabs.map(({ key, provider, entries }) => <section key={key} className="agent-panel" id={`${id}-${key}-panel`}
          role="tabpanel" aria-labelledby={`${id}-${key}-tab`} hidden={key !== tab}>
          <AgentProviderFields provider={provider} entries={entries} catalog={catalog} route={formRoute} onChange={patchModel} onChangeAll={patchProvider}
            shellSkills={tab === key ? { local: localSkills, remote: remoteSkills, onBusyChange: setShellSkillBusy } : undefined} />
        </section>)}
      </div>
      {error && <p ref={alert} className="chat-error agent-save-error" role="alert" tabIndex={-1}>{t(error.message)}</p>}
      <div className="agent-actions">
        <Button onClick={close}>{t('Cancel')}</Button><Button type="submit" variant="primary" disabled={skillBusy || shellSkillBusy || pluginBusy}>{t('Save')}</Button>
      </div>
    </form>
    <div ref={dialogHost} />
  </>}
  </AgentDialog>;
}

export function ConfirmAgentChange({ entry, onConfirm, onClose }: { entry: AgentEntry; onConfirm: () => void; onClose: () => void }) {
  const { t } = useAppTranslation();
  const reset = entry.source === 'sample';
  const title = t(reset ? 'Reset to sample default' : 'Delete agent');
  return <AgentDialog title={title} onClose={onClose}>{(close) => <>
    <p>{t(reset ? 'Restore {{name}} to the sample definition? Its role assignments will stay in place.'
      : 'Delete {{name}} from this browser? Any role assignments to it will show as unavailable.', { name: entry.definition.name })}</p>
    <div className="agent-actions"><Button onClick={close}>{t('Cancel')}</Button>
      <Button variant="primary" onClick={() => { onConfirm(); close(); }}>{title}</Button></div>
  </>}</AgentDialog>;
}
