import type { CatalogModel } from '@streaik/gateway';
import { useId } from 'react';
import { AgentSelectField } from './AgentToolControls';
import { ChatToolCard } from './ChatToolCard';
import { extractionReasoning } from './chatExtraction';
import type { ExtractionSettings, FileReadSettings, extractionStructures } from './chatExtraction';
import { useAppTranslation, useSelectSearch } from './i18n';

const levels = { 'provider-default': 'Provider default', none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium',
  high: 'High', xhigh: 'Extra high', max: 'Maximum' } as const;

export function FileReadCard({ value = { enabled: false, execution: 'client' }, locked, onChange }: {
  value?: FileReadSettings; locked?: boolean; onChange: (value: FileReadSettings) => void;
}) {
  const { t } = useAppTranslation();
  return <ChatToolCard title={t('File read')} toggle={{ checked: value.enabled, disabled: locked,
    onChange: enabled => onChange({ ...value, enabled }) }}>
    {value.enabled && <div className="chat-search-fields">
      <AgentSelectField label={t('Execution')} value={value.execution} disabled={locked}
        options={[{ value: 'client', label: t('Client') }, { value: 'hosted', label: t('Server') }]}
        onValueChange={execution => onChange({ ...value, execution: execution === 'hosted' ? 'hosted' : 'client' })} />
    </div>}
  </ChatToolCard>;
}

export function ExtractionCard({ value = { enabled: false, execution: 'client' }, models, structures: compatible, locked, onChange }: {
  value?: ExtractionSettings; models: readonly CatalogModel[]; structures: ReturnType<typeof extractionStructures>;
  locked?: boolean; onChange: (value: ExtractionSettings) => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const selectSearch = useSelectSearch();
  const options = new Map(models.filter(model => model.type === 'language').map(model => [model.id, model.name || model.id]));
  if (value.model && !options.has(value.model)) options.set(value.model, value.model);
  const available = compatible.length > 0;
  const selected = compatible.find(item => JSON.stringify(item.fields) === JSON.stringify(value.fields));
  const saved = value.fields && Object.keys(value.fields).length && !selected;
  const update = (patch: Partial<ExtractionSettings>) => onChange({ ...value, ...patch });
  return <ChatToolCard title={t('Extraction')} toggle={{ checked: available && value.enabled, disabled: locked || !available,
    onChange: enabled => update({ enabled, fields: (selected ?? compatible[0]).fields }) }}>
    {available && value.enabled && <div className="chat-search-fields extraction-fields">
      <AgentSelectField label={t('Execution')} value={value.execution} disabled={locked}
        options={[{ value: 'client', label: t('Client') }, { value: 'hosted', label: t('Hosted') }]}
        onValueChange={execution => update({ execution: execution === 'hosted' ? 'hosted' : 'client' })} />
      <AgentSelectField label={t('Model')} value={value.model ?? ''} disabled={locked} search={selectSearch(t('Search models'))}
        options={[{ value: '', label: t('Current model') }, ...[...options].map(([value, label]) => ({ value, label }))]}
        onValueChange={model => update({ model: model || undefined })} />
      <AgentSelectField label={t('Fields')} value={selected?.id ?? ''} disabled={locked}
        placeholder={t(saved ? 'Saved fields' : 'Select')} search={selectSearch(t('Search structure'))}
        options={compatible.map(({ id, label }) => ({ value: id, label }))}
        onValueChange={id => {
          const item = compatible.find(item => item.id === id);
          if (item) update({ fields: item.fields });
        }} />
      <div className="agent-field"><label htmlFor={`${id}-date`}>{t('Reference date')}</label>
        <input id={`${id}-date`} className="ui-input" type="date" disabled={locked}
          value={value.referenceDate ?? ''} onChange={event => update({ referenceDate: event.currentTarget.value || undefined })} /></div>
      <AgentSelectField label={t('Reasoning')} value={value.reasoning ?? 'default'} disabled={locked}
        options={[{ value: 'default', label: t('Default') }, ...extractionReasoning.map(value => ({ value, label: t(levels[value]) }))]}
        onValueChange={level => update({ reasoning: extractionReasoning.find(value => value === level) })} />
      <div className="agent-field"><label htmlFor={`${id}-tokens`}>{t('Max output tokens')}</label>
        <input id={`${id}-tokens`} className="ui-input" type="number" min={1} step={1} disabled={locked}
        value={value.maxOutputTokens ?? ''} onChange={event => {
          const n = event.currentTarget.valueAsNumber;
          update({ maxOutputTokens: Number.isSafeInteger(n) && n > 0 ? n : undefined });
        }} /></div>
    </div>}
  </ChatToolCard>;
}
