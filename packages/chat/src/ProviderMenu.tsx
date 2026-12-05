import * as Menu from '@radix-ui/react-dropdown-menu';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { providerName } from './aiCatalog';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import { useProviderFilters } from './ProviderFilters';
import { remoteSkillProvider } from './providerSelection';
import type { MediaProviderType, ProviderType } from './providerSelection';
import type { RemoteSkills } from './useRemoteSkills';

type ModelProviders = { ids: readonly string[]; loading: boolean };
export type ProviderMenuOptions = { language: ModelProviders; realtime: ModelProviders; agents?: ModelProviders; skills: RemoteSkills }
  | { type: MediaProviderType; models: ModelProviders };

const menuClass = 'chat-menu chat-provider-menu';

function ProviderChecklist({ type, ids, loading, retry }: ModelProviders & { type: ProviderType; retry?: () => void }) {
  const { t } = useAppTranslation();
  const { enabled, setEnabled } = useProviderFilters();
  const providers = [...new Set(ids)].map(id => ({ id, name: providerName(id) })).sort((a, b) => a.name.localeCompare(b.name));
  return <>
    {providers.map(({ id, name }) => <Menu.CheckboxItem key={id} className="chat-menu-item" checked={enabled(type, id)}
      textValue={name} onSelect={event => event.preventDefault()} onCheckedChange={checked => setEnabled(type, id, checked)}>
      <span className="chat-route-check" aria-hidden="true"><Menu.ItemIndicator>✓</Menu.ItemIndicator></span>
      {name}
    </Menu.CheckboxItem>)}
    {loading ? <Menu.Label className="chat-provider-menu-note"><span role="status">{t('Loading providers…')}</span></Menu.Label>
      : retry ? <>
        <Menu.Label className="chat-provider-menu-note">{t('Could not load provider skills.')}</Menu.Label>
        <Menu.Item className="chat-menu-item" onSelect={event => { event.preventDefault(); retry(); }}>{t('Retry')}</Menu.Item>
      </> : !providers.length && <Menu.Label className="chat-provider-menu-note">{t('No providers available.')}</Menu.Label>}
  </>;
}

function SkillProviderChecklist({ skills, ids }: { skills: RemoteSkills; ids: readonly string[] }) {
  const { online, needsLoad, cursor, busy, error, load } = skills;
  const loading = online && error === undefined && (needsLoad || busy || !!cursor);
  // Only fetch while this submenu is open, sharing pages with Skills and Chat Settings.
  useEffect(() => {
    if (loading && !busy) load(cursor);
  }, [loading, busy, cursor, load]);
  return <ProviderChecklist type="skills" ids={ids} loading={loading} retry={online && error !== undefined ? () => load(cursor) : undefined} />;
}

function ProviderGroup({ type, label, ids, container, children }: {
  type: ProviderType; label: string; ids: readonly string[]; container: HTMLDivElement; children: ReactNode;
}) {
  const { t } = useAppTranslation();
  const { enabled } = useProviderFilters();
  const providers = [...new Set(ids)];
  const title = providers.length ? t('{{type}} ({{enabled}}/{{total}})', {
    type: label, enabled: providers.filter(id => enabled(type, id)).length, total: providers.length,
  }) : label;
  return <Menu.Sub>
    <Menu.SubTrigger className="chat-menu-item" textValue={label}>{title}<span className="chat-menu-arrow" aria-hidden="true">›</span></Menu.SubTrigger>
    <Menu.Portal container={container}>
      <Menu.SubContent className={menuClass} sideOffset={4} collisionPadding={8}>{children}</Menu.SubContent>
    </Menu.Portal>
  </Menu.Sub>;
}

export function ProviderMenu({ options, container }: { options: ProviderMenuOptions; container: HTMLDivElement }) {
  const { t } = useAppTranslation();
  const skillIds = 'skills' in options ? options.skills.skills.flatMap(({ id }) => remoteSkillProvider(id) ?? []) : [];
  return <Menu.Sub>
    <Menu.SubTrigger className="chat-menu-item">
      <ChatIcon name="providers" /> {t('Providers')}<span className="chat-menu-arrow" aria-hidden="true">›</span>
    </Menu.SubTrigger>
    <Menu.Portal container={container}>
      <Menu.SubContent className={menuClass} sideOffset={4} collisionPadding={8}>
        {'type' in options ? <ProviderChecklist type={options.type} {...options.models} /> : <>
          <ProviderGroup type="language" label={t('Language')} ids={options.language.ids} container={container}>
            <ProviderChecklist type="language" {...options.language} />
          </ProviderGroup>
          <ProviderGroup type="realtime" label={t('Realtime')} ids={options.realtime.ids} container={container}>
            <ProviderChecklist type="realtime" {...options.realtime} />
          </ProviderGroup>
          {options.agents && <ProviderGroup type="agent" label={t('Agents')} ids={options.agents.ids} container={container}>
            <ProviderChecklist type="agent" {...options.agents} />
          </ProviderGroup>}
          <ProviderGroup type="skills" label={t('Skills')} ids={skillIds} container={container}>
            <SkillProviderChecklist skills={options.skills} ids={skillIds} />
          </ProviderGroup>
        </>}
      </Menu.SubContent>
    </Menu.Portal>
  </Menu.Sub>;
}
