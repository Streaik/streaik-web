import type { CatalogModel, ChatModel } from '@streaik/gateway';
import { TabList } from '@streaik/themes';
import { useId, useRef, useState } from 'react';
import { agentCatalogModel, agentModelKey } from './agentDefinition';
import type { AgentModel } from './agentDefinition';
import { agentProviderOptions, sharedAgentProviderOptions } from './agentProviderSettings';
import { useAppTranslation } from './i18n';
import { ProviderChatForm } from './providerChat/forms';
import type { ShellSkillCatalog } from './providerChat/openai/ShellSkillPicker';
import { chatProviderForModel, chatProviderLabel } from './providerChat/settings';
import { commonProviderForm } from './providerForms';
import { providerName } from './aiCatalog';
import type { ChatProviderId, NativeOptions } from './providerChat/settings';

type ProviderModel = { key: string; index: number; model: AgentModel; info: ChatModel };

export function agentProviderGroups(models: readonly AgentModel[], catalog: readonly CatalogModel[], route: string) {
  const groups = new Map<ChatProviderId, ProviderModel[]>();
  const occurrences = new Map<string, number>();
  for (const [index, model] of models.entries()) {
    const provider = chatProviderForModel(model.id);
    if (!provider) continue;
    const catalogModel = agentCatalogModel(model, catalog);
    const info = { id: model.id, provider, name: catalogModel?.name ?? model.id, tags: catalogModel?.tags };
    if (!commonProviderForm([info], 'language', route)) continue;
    const modelKey = agentModelKey(model);
    const occurrence = occurrences.get(modelKey) ?? 0;
    occurrences.set(modelKey, occurrence + 1);
    const entry = { key: `${modelKey}:${occurrence}`, index, model, info };
    const group = groups.get(provider);
    if (group) group.push(entry);
    else groups.set(provider, [entry]);
  }
  return groups;
}

export function AgentProviderFields({ provider, entries, catalog, route, onChange, onChangeAll, shellSkills }: {
  catalog: readonly CatalogModel[];
  provider: ChatProviderId; entries: readonly ProviderModel[]; route: string; onChange: (index: number, options: NativeOptions) => void;
  onChangeAll: (provider: ChatProviderId, indexes: readonly number[], previous: NativeOptions, next: NativeOptions) => void;
  shellSkills?: ShellSkillCatalog;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState('all');
  const multiple = entries.length > 1;
  const active = entries.some(({ key }) => key === selected) ? selected : 'all';
  const shared = multiple ? sharedAgentProviderOptions(entries.map(({ model }) => model)) : {};
  const bulk = multiple && !!commonProviderForm(entries.map(({ info }) => info), 'language', route);
  const currentTab = active === 'all' && !bulk ? entries[0].key : active;
  const label = chatProviderLabel(provider) ?? providerName(provider);
  const tabs = [
    ...(bulk ? [{ key: 'all', label: t('All'), description: undefined }] : []),
    ...entries.map(({ key, model }) => {
      const label = model.id.slice(provider.length + 1);
      const description = entries.some(entry => entry.key !== key && entry.model.id === model.id && entry.model.type !== model.type)
        ? `${label} · ${t(model.type === 'decision' ? 'Decision' : 'Language')}` : undefined;
      return { key, label, description };
    }),
  ];

  function select(key: string) {
    if (key === currentTab) return;
    setSelected(key);
    root.current?.closest('.agent-panels')?.scrollTo({ top: 0 });
  }

  return <div ref={root} className={multiple ? 'agent-provider-models' : undefined}>
    {multiple && <TabList vertical className="agent-provider-tabs" label={t('Models')} moreLabel={t('More tabs')}
      value={currentTab} onValueChange={select} items={tabs.map(({ key, label, description }, index) => ({ value: key, label,
        ariaLabel: description, title: description ?? label, id: `${id}-${index}-tab`, panelId: `${id}-${index}-panel` }))}
      fallback={<div className="chat-settings-tabs agent-provider-tabs" role="tablist" aria-label={t('Models')} aria-orientation="vertical">
        {tabs.map(({ key, label, description }, index) => <button key={key} type="button" role="tab" id={`${id}-${index}-tab`}
          aria-label={description} title={description ?? label} aria-selected={key === currentTab} aria-controls={`${id}-${index}-panel`}
          tabIndex={key === currentTab ? 0 : -1} onClick={() => select(key)} onKeyDown={event => {
            let next: number;
            switch (event.key) {
              case 'ArrowDown': next = (index + 1) % tabs.length; break;
              case 'ArrowUp': next = (index + tabs.length - 1) % tabs.length; break;
              case 'Home': next = 0; break;
              case 'End': next = tabs.length - 1; break;
              default: return;
            }
            event.preventDefault();
            select(tabs[next].key);
            event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
          }}>{label}</button>)}
      </div>} />}
    {bulk && <div className="agent-provider-model-panel" role="tabpanel" id={`${id}-0-panel`} aria-labelledby={`${id}-0-tab`} hidden={currentTab !== 'all'}>
      <fieldset className="chat-provider-fields" aria-label={label}>
        <ProviderChatForm provider={provider} route={route} catalog={catalog} models={entries.map(({ info }) => info)} value={shared} shellSkills={currentTab === 'all' ? shellSkills : undefined}
          onChange={options => onChangeAll(provider, entries.map(({ index }) => index), shared, options)} />
      </fieldset>
    </div>}
    {/* Keep model-specific field state mounted when switching model or provider. */}
    {entries.map(({ key, index, model, info }, position) => <div key={key} className="agent-provider-model-panel"
      role={multiple ? 'tabpanel' : undefined} id={multiple ? `${id}-${position + Number(bulk)}-panel` : undefined}
      aria-labelledby={multiple ? `${id}-${position + Number(bulk)}-tab` : undefined} hidden={multiple && key !== currentTab}>
      <fieldset className="chat-provider-fields" aria-label={label}>
        <ProviderChatForm provider={provider} route={route} catalog={catalog} models={[info]} value={agentProviderOptions(model) ?? {}} shellSkills={!multiple || key === currentTab ? shellSkills : undefined}
          onChange={options => onChange(index, options)} />
      </fieldset>
    </div>)}
  </div>;
}
