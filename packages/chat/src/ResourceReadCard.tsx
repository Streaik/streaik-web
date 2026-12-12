import { useId } from 'react';
import { AgentSelectField, AgentSwitch } from './AgentToolControls';
import type { ResourceReadSettings } from './chatPreferences';
import { useAppTranslation } from './i18n';

export function ResourceReadCard({ value, onChange, agent = false }: {
  value?: ResourceReadSettings; onChange?: (settings: ResourceReadSettings) => void; agent?: boolean;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const label = t('Read resources');
  const enabled = value?.enabled !== false;
  return <section className={agent ? 'agent-field-group' : 'chat-tool-card'} aria-labelledby={id}>
    <header className="agent-mcp-heading"><h3 id={id}>{label}</h3>
      <AgentSwitch label={label} hideLabel checked={enabled} onChange={onChange && (enabled => onChange({ ...value, enabled }))} />
    </header>
    {enabled && <div className="chat-search-fields">
      <AgentSelectField label={t('Execution')} value={value?.execution ?? ''} disabled={!onChange} options={[
        { value: '', label: t('Default') }, { value: 'client', label: t('Client') }, { value: 'hosted', label: t('Hosted') },
      ]} onValueChange={execution => onChange?.({ ...value, execution: execution === 'client' || execution === 'hosted' ? execution : undefined })} />
    </div>}
  </section>;
}
