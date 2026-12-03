import { Button, Select, Tooltip } from '@streaik/themes';
import type { SelectOption } from '@streaik/themes';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';

export function ChatModeButtons({ agentMode, disabled, onChange }: {
  agentMode: boolean; disabled: boolean; onChange: (agents: boolean) => void;
}) {
  const { t } = useAppTranslation();
  return <div className="chat-mode-buttons" role="group" aria-label={t('Chat mode')}>
    {([{ agents: false, label: 'Chat', icon: 'brain' }, { agents: true, label: 'Agents', icon: 'agents' }] as const).map(({ agents, label, icon }) =>
      <Tooltip key={label} content={t(label)}><Button type="button" className="chat-mode-button" variant="subtle"
        aria-label={t(agents ? 'Agent chat' : 'Model chat')} aria-pressed={agentMode === agents} disabled={disabled} onClick={() => onChange(agents)}>
        <ChatIcon name={icon} />
      </Button></Tooltip>)}
  </div>;
}

export type AgentChatOption = { key: string; name: string; hosted?: boolean; owned_by?: string; tags?: readonly string[] };

export function AgentChatPicker({ options, selected, multiple, loading, disabled, onChange, favorites }: {
  options: readonly AgentChatOption[]; selected: readonly AgentChatOption[]; multiple: boolean;
  loading: boolean; disabled: boolean; onChange: (keys: string[]) => void; favorites: ReadonlySet<string>;
}) {
  const { t, i18n } = useAppTranslation();
  const { compare } = new Intl.Collator(i18n.resolvedLanguage, { sensitivity: 'base' });
  const metadata = new Map<string, SelectOption[]>();
  const central: SelectOption[] = [];
  const local: SelectOption[] = [];
  const starred: SelectOption[] = [];
  const favoritesGroup = { id: 'favorites', label: t('Favorites') };
  const centralGroup = { id: 'location:central', label: t('Central') };
  const localGroup = { id: 'location:local', label: t('Local') };
  for (const { key: value, name: label, hosted, owned_by, tags } of [...options].sort((a, b) => compare(a.name, b.name))) {
    if (favorites.has(value)) {
      starred.push({ value, label, group: favoritesGroup });
      continue;
    }
    const owner = owned_by?.trim();
    const groups = owner ? [owner] : [...new Set(tags?.map(tag => tag.trim()).filter(Boolean))];
    if (!groups.length) {
      (hosted ? central : local).push({ value, label, group: hosted ? centralGroup : localGroup });
    }
    for (const name of groups) {
      const row = { value, label, group: { id: `metadata:${name}`, label: name } };
      const group = metadata.get(name);
      if (group) group.push(row);
      else metadata.set(name, [row]);
    }
  }
  const picker = { label: t(multiple ? 'Agents' : 'Agent'), disabled: disabled || !options.length,
    placeholder: t(options.length ? multiple ? 'Select agents' : 'Select an agent' : loading ? 'Loading agents…' : 'No agent available'),
    search: { label: t('Search agents'), placeholder: t('Search agents…'), emptyMessage: t('No matching agents.'), clearLabel: t('Clear agent selection') },
    options: [...starred, ...[...metadata].sort(([a], [b]) => compare(a, b)).flatMap(([, rows]) => rows), ...central, ...local] };
  return multiple ? <Select {...picker} multiple value={selected.map(({ key }) => key)} onValueChange={onChange}
    className={selected.length > 1 ? 'chat-model-summary' : undefined}
    selectionSummary={selected.length > 1 ? selected.map(({ name }) => name).join(', ') : undefined} />
    : <Select {...picker} value={selected[0]?.key ?? ''} onValueChange={key => onChange(key ? [key] : [])} />;
}
