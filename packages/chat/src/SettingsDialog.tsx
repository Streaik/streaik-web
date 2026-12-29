import { Button, ColorModeSettings, DropdownSelect, Switch, TabList, Textarea, ThemeSettings, Tooltip } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import { useId, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { useAgents } from './AgentsProvider';
import { AgentSettings } from './AgentSettings';
import { AgentSelectField } from './AgentToolControls';
import { ChatBackgroundSettings } from './ChatBackground';
import { ChatIcon } from './ChatIcon';
import { chatFileSizeRange } from './chatAttachmentPolicy';
import { DialogTabs } from './DialogTabs';
import type { StorageMode } from './contentStorage';
import { mcpTimeoutRange } from './mcpPreferences';
import type { McpPreferences } from './mcpPreferences';
import type { ChatPreferences, ToolOutputPreferences } from './chatPreferences';
import type { ResolvedRouteOption, RouteKind } from './routePreferences';
import { languages, useAppTranslation } from './i18n';
import { defaultSpeechPreview } from './speechPreview';
import { transcriptionSplitLimits } from './transcriptionSplitPreferences';
import type { TranscriptionSplitPreferences } from './transcriptionSplitPreferences';

type SettingsTab = { id: string; label: string; icon: IconName; content: ReactNode };
const toolOutputLabels = { text: 'Text', links: 'Links', images: 'Images', audio: 'Audio', video: 'Video', documents: 'Documents' } as const;

function SettingSwitch({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange?: (value: boolean) => void; hint?: string }) {
  const id = useId();
  return <>
    <Switch label={label} title={hint} checked={checked} aria-describedby={hint ? id : undefined} onCheckedChange={onChange} />
    {hint && <span id={id} hidden>{hint}</span>}
  </>;
}

function ModelContextSettings({ value, onChange }: { value: McpPreferences; onChange: (value: McpPreferences) => void }) {
  const { t } = useAppTranslation();
  const id = useId();
  const [tab, setTab] = useState<'client' | 'extensions'>('client');
  return <div className="chat-preference-cards">
    <DialogTabs id={id} label={t('Model Context')} tabs={[[ 'client', t('Client'), 'local' ], [ 'extensions', t('Extensions'), 'plugins' ]]}
      value={tab} onChange={setTab} />
    <div role="tabpanel" id={`${id}-client-panel`} aria-labelledby={`${id}-client-tab`} hidden={tab !== 'client'}>
      <div className="chat-preference-cards">
        <section className="chat-tool-card" aria-labelledby={`${id}-elicitation`}>
          <h3 id={`${id}-elicitation`}>{t('Elicitation')}</h3>
          <div className="chat-tool-switches">
            <SettingSwitch label={t('Form')} checked={value.formElicitation}
              onChange={formElicitation => onChange({ ...value, formElicitation })} />
            <SettingSwitch label={t('URL')} checked={false} hint={t('URL elicitation is not supported yet.')} />
          </div>
        </section>
        <section className="chat-tool-card" aria-labelledby={`${id}-tools`}>
          <h3 id={`${id}-tools`}>{t('Tools')}</h3>
          <label htmlFor={`${id}-timeout`}>{t('Tool timeout ({{minutes}} minutes)', { minutes: value.toolTimeoutMinutes })}</label>
          <input id={`${id}-timeout`} type="range" min={mcpTimeoutRange.min} max={mcpTimeoutRange.max} step={1} value={value.toolTimeoutMinutes}
            onChange={event => onChange({ ...value, toolTimeoutMinutes: event.currentTarget.valueAsNumber })} />
          <div className="chat-tool-switches">
            <SettingSwitch label={t('Reset timeout on progress')} checked={value.resetTimeoutOnProgress}
              onChange={resetTimeoutOnProgress => onChange({ ...value, resetTimeoutOnProgress })} />
          </div>
        </section>
      </div>
    </div>
    <div role="tabpanel" id={`${id}-extensions-panel`} aria-labelledby={`${id}-extensions-tab`} hidden={tab !== 'extensions'} tabIndex={0}>
      <div className="chat-tool-card"><div className="chat-tool-switches">
        <SettingSwitch label={t('Apps')} checked={false} />
        <SettingSwitch label={t('Skills')} checked={false} />
      </div></div>
    </div>
  </div>;
}

function TranscriptionSplitSettings({ value, onChange }: { value: TranscriptionSplitPreferences; onChange: (value: TranscriptionSplitPreferences) => void }) {
  const { t } = useAppTranslation();
  const id = useId();
  const slider = (key: 'overlap' | 'maxChunkSizeMb', label: string, units: string) => <div className="chat-setting-slider">
    <div><label htmlFor={`${id}-${key}`}>{t(label)}</label><span aria-hidden="true">{value[key]} {units}</span></div>
    <input id={`${id}-${key}`} type="range" {...transcriptionSplitLimits[key]} step={1} value={value[key]} disabled={!value.enabled}
      aria-valuetext={`${value[key]} ${units}`} onChange={event => onChange({ ...value, [key]: event.currentTarget.valueAsNumber })} />
  </div>;
  return <section className="chat-tool-card">
    <div className="chat-tool-switches"><SettingSwitch label={t('Split large audio files')} checked={value.enabled}
      onChange={enabled => onChange({ ...value, enabled })} /></div>
    {slider('overlap', 'Chunk overlap', 's')}
    {slider('maxChunkSizeMb', 'Max chunk size', 'MB')}
  </section>;
}

const routeLabels = { direct: 'Direct', gateway: 'Gateway', agents: 'Agents' } as const;

export function SettingsDialog({ dialog, selected, onSelect, apiKeySettings, accountSettings, preferences, onPreferences, storage,
  routes, onToggleRoute, routeEditsLocked }: {
  dialog: RefObject<HTMLDialogElement | null>;
  selected: string;
  onSelect: (tab: string) => void;
  apiKeySettings?: ReactNode;
  accountSettings?: ReactNode;
  preferences: ChatPreferences;
  onPreferences: (value: ChatPreferences) => void;
  storage?: { mode: StorageMode; onChange: (mode: StorageMode) => void };
  routes: readonly ResolvedRouteOption[];
  onToggleRoute: (id: RouteKind, value: boolean) => void;
  routeEditsLocked: boolean;
}) {
  const { t, i18n } = useAppTranslation();
  const id = useId();
  const agents = useAgents();
  const tabs: SettingsTab[] = [{ id: 'general', label: t('General'), icon: 'settings', content:
    <div className="chat-settings-section">
      <h3>{t('General')}</h3>
      <div className="appearance-row"><label htmlFor={`${id}-language`}>{t('Language')}</label>
        <DropdownSelect id={`${id}-language`} label={t('Language')} value={i18n.resolvedLanguage ?? 'en'}
          options={Object.entries(languages).map(([value, label]) => ({ value, label, lang: value }))}
          onValueChange={value => { void i18n.changeLanguage(value); }} />
      </div>
      <ColorModeSettings translate={t} />
      {storage && <div className="appearance-row"><label htmlFor={`${id}-storage`}>{t('Storage')}</label>
        <DropdownSelect id={`${id}-storage`} label={t('Storage')} value={storage.mode} disabled={routeEditsLocked} options={[
          { value: 'cloud', label: t('Central') }, { value: 'local', label: t('Local') },
        ]} onValueChange={value => storage.onChange(value === 'local' ? 'local' : 'cloud')} />
      </div>}
    </div>,
  }, { id: 'theme', label: t('Theme'), icon: 'palette', content:
    <div className="chat-settings-section">
      <h3>{t('Theme')}</h3>
      <ThemeSettings translate={t} themeText={(theme, action) => t(action === 'reset' ? 'Reset {{theme}} settings' : '{{theme}} settings', { theme })} />
      <div className="chat-tool-switches"><SettingSwitch label={t('Share theme')} checked={preferences.shareTheme}
        hint={t('Share the current theme name with the model in chat context.')}
        onChange={shareTheme => onPreferences({ ...preferences, shareTheme })} /></div>
      <ChatBackgroundSettings />
    </div>,
  }];
  if (apiKeySettings) tabs.push({ id: 'api-keys', label: t('API keys'), icon: 'key', content: apiKeySettings });
  if (accountSettings) tabs.push({ id: 'account', label: t('Account'), icon: 'user', content: accountSettings });
  if (routes.length) tabs.push({ id: 'routes', label: t('Routes'), icon: 'route', content:
    <div className="chat-settings-section">{routes.map(({ id, url, enabled, locked }) => <div className="chat-route-setting" key={id}>
      <Switch label={t(routeLabels[id])} checked={enabled} disabled={locked || routeEditsLocked}
        onCheckedChange={value => onToggleRoute(id, value)} />
      {url && <input aria-label={t('{{route}} URL', { route: t(routeLabels[id]) })} type="text" value={url} readOnly />}
    </div>)}</div>,
  });
  tabs.push({ id: 'model-context', label: t('Model Context'), icon: 'mcp', content:
    <ModelContextSettings value={preferences.mcp} onChange={mcp => onPreferences({ ...preferences, mcp })} /> });
  function preference(key: 'shareSystemContext' | 'shareUserContext' | 'dictate' | 'showContextSize' | 'showMessageTokens' | 'showProviderLogo' | 'showMetrics' | 'showDecisions' | 'convertAttachmentsToText' | 'showVoiceModels', label: string) {
    return <SettingSwitch label={t(label)} checked={preferences[key]} onChange={value => onPreferences({ ...preferences, [key]: value })} />;
  }
  tabs.push({ id: 'chat', label: t('Chat'), icon: 'agents', content:
    <div className="chat-preference-cards">
      <section className="chat-tool-card" aria-labelledby={`${id}-context`}>
        <h3 id={`${id}-context`}>{t('Context')}</h3>
        <div className="chat-tool-switches">
          {preference('shareSystemContext', 'System')}
          {preference('shareUserContext', 'User')}
        </div>
      </section>
      <section className="chat-tool-card" aria-labelledby={`${id}-input`}>
        <h3 id={`${id}-input`}>{t('Input')}</h3>
        <div className="chat-tool-switches">
          {preference('dictate', 'Dictate')}
          {preference('showContextSize', 'Show context size')}
        </div>
      </section>
      <section className="chat-tool-card" aria-labelledby={`${id}-output`}>
        <h3 id={`${id}-output`}>{t('Output')}</h3>
        <div className="chat-tool-switches">
          {preference('showMessageTokens', 'Show tokens per message')}
          {preference('showProviderLogo', 'Show provider logo')}
          {preference('showMetrics', 'Show metrics')}
          {preference('showDecisions', 'Show decisions')}
        </div>
      </section>
      <section className="chat-tool-card" aria-labelledby={`${id}-tool-output`}>
        <h3 id={`${id}-tool-output`}>{t('Tool output')}</h3>
        <div className="chat-tool-switches">
          {(Object.keys(toolOutputLabels) as (keyof ToolOutputPreferences)[]).map(key =>
            <SettingSwitch key={key} label={t(toolOutputLabels[key])} checked={preferences.toolOutput[key]}
              onChange={value => onPreferences({ ...preferences, toolOutput: { ...preferences.toolOutput, [key]: value } })} />)}
        </div>
      </section>
    </div>,
  });
  if (agents?.config.roles?.length) tabs.push({ id: 'agents', label: t('Agents'), icon: 'agents', content: <AgentSettings /> });
  const { chatAttachments } = preferences;
  tabs.push({ id: 'attachments', label: t('Attachments'), icon: 'attachment', content:
    <section className="chat-tool-card">
      <div className="chat-tool-switches">
        <SettingSwitch label={t('File uploads')} checked={chatAttachments.uploadsEnabled}
          onChange={uploadsEnabled => onPreferences({ ...preferences, chatAttachments: { ...chatAttachments, uploadsEnabled } })} />
        {preference('convertAttachmentsToText', 'Convert to text')}
      </div>
      <div className="chat-setting-slider">
        <div><label htmlFor={`${id}-max-chat-file`}>{t('Maximum file size')}</label><span aria-hidden="true">{chatAttachments.maxFileMb} MB</span></div>
        <input id={`${id}-max-chat-file`} type="range" {...chatFileSizeRange} step={1} value={chatAttachments.maxFileMb}
          disabled={!chatAttachments.uploadsEnabled} aria-valuetext={`${chatAttachments.maxFileMb} MB`}
          onChange={event => onPreferences({ ...preferences, chatAttachments: { ...chatAttachments, maxFileMb: event.currentTarget.valueAsNumber } })} />
      </div>
    </section>,
  });
  tabs.push({ id: 'transcriptions', label: t('Transcriptions'), icon: 'mic', content:
    <TranscriptionSplitSettings value={preferences.transcriptionSplit} onChange={transcriptionSplit => onPreferences({ ...preferences, transcriptionSplit })} />,
  });
  tabs.push({ id: 'speech', label: t('Speech'), icon: 'audio', content:
    <div className="speech-preview-settings">
      <div className="chat-tool-switches">{preference('showVoiceModels', 'Show Voice Models')}</div>
      <label htmlFor={`${id}-speech-preview`}>{t('Preview', { context: 'speech' })}</label>
      <Textarea id={`${id}-speech-preview`} rows={3} value={preferences.speechPreviewText ?? t(defaultSpeechPreview)}
        onChange={event => onPreferences({ ...preferences, speechPreviewText: event.currentTarget.value })}
        onBlur={event => {
          if (!event.currentTarget.value.trim()) onPreferences({ ...preferences, speechPreviewText: undefined });
        }} />
    </div>,
  });
  tabs.push({ id: 'decisions', label: t('Decisions', { context: 'settings' }), icon: 'models', content:
    <>
      <AgentSelectField label={t('Execution')} value={preferences.decisionExecution} options={[
        { value: 'client', label: t('Client') }, { value: 'hosted', label: t('Hosted') },
      ]} onValueChange={decisionExecution => {
        if (decisionExecution === 'client' || decisionExecution === 'hosted') onPreferences({ ...preferences, decisionExecution });
      }} />
      <div className="chat-tool-switches"><Switch label={t('Route decision')} checked={preferences.routeDecision}
        disabled={preferences.decisionExecution === 'hosted'} onCheckedChange={routeDecision => onPreferences({ ...preferences, routeDecision })} /></div>
    </>,
  });
  const active = tabs.some((tab) => tab.id === selected) ? selected : 'general';

  return <dialog ref={dialog} className="chat-settings chat-settings-dialog" aria-labelledby={`${id}-title`}
    onClose={() => onSelect('general')}>
    <div className="chat-settings-header">
      <h2 id={`${id}-title`}>{t('Settings')}</h2>
      <Button className="chat-close" variant="subtle" aria-label={t('Close')} title={t('Close')} onClick={() => dialog.current?.close()}><ChatIcon name="close" /></Button>
    </div>
    <div className="chat-settings-layout">
      <TabList vertical className="settings-side-tabs" label={t('Settings sections')} moreLabel={t('More tabs')}
        value={active} onValueChange={onSelect} items={tabs.map(tab => ({ value: tab.id, label: tab.label, title: tab.label,
          id: `${id}-tab-${tab.id}`, panelId: `${id}-panel-${tab.id}`, icon: <ChatIcon name={tab.icon} /> }))}
        fallback={<div className="chat-settings-tabs" role="tablist" aria-label={t('Settings sections')} aria-orientation="vertical">
          {tabs.map((tab, index) => <Tooltip key={tab.id} content={tab.label}><button type="button" role="tab" id={`${id}-tab-${tab.id}`}
            aria-label={tab.label} aria-selected={tab.id === active} aria-controls={`${id}-panel-${tab.id}`}
            tabIndex={tab.id === active ? 0 : -1} onClick={() => onSelect(tab.id)} onKeyDown={(event) => {
              let next: number;
              switch (event.key) {
                case 'ArrowDown': next = (index + 1) % tabs.length; break;
                case 'ArrowUp': next = (index - 1 + tabs.length) % tabs.length; break;
                case 'Home': next = 0; break;
                case 'End': next = tabs.length - 1; break;
                default: return;
              }
              event.preventDefault();
              onSelect(tabs[next].id);
              event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
            }}>
            <ChatIcon name={tab.icon} /><span>{tab.label}</span>
          </button></Tooltip>)}
        </div>} />
      {tabs.map((tab) => <div key={tab.id} className="chat-settings-panel" role="tabpanel" id={`${id}-panel-${tab.id}`}
        aria-labelledby={`${id}-tab-${tab.id}`} hidden={tab.id !== active} tabIndex={0}>
        {tab.id === active && tab.content}
      </div>)}
    </div>
  </dialog>;
}
