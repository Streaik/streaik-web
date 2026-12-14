import { Textarea } from '@streaik/themes';
import { useId } from 'react';
import { AgentSelectField, AgentSwitch } from './AgentToolControls';
import { agentCheckLabels, agentChecks, checkStrings, jsonObject, localEvaluator, withAgentCheck } from './agentEvaluations';
import type { AgentCheck } from './agentEvaluations';
import type { JsonValue } from './agentDefinition';
import { useAppTranslation } from './i18n';

export function AgentTestsFields({ value, onChange }: { value?: JsonValue; onChange: (value?: JsonValue) => void }) {
  const { t } = useAppTranslation();
  const id = useId();
  const local = localEvaluator(value);
  const defaults: Record<AgentCheck, JsonValue> = { nonEmpty: { minLength: 1 }, keywordCheck: { keywords: [] },
    toolCallsPresent: true, toolCalledCheck: { toolNames: [], mode: 'All' }, hasImageContent: true };
  const update = (key: AgentCheck, next?: JsonValue) => onChange(withAgentCheck(value, key, next));
  return <>{agentChecks.map(key => {
    const settings = jsonObject(local?.[key]);
    const enabled = key === 'toolCallsPresent' || key === 'hasImageContent' ? local?.[key] === true : !!settings;
    const list = key === 'keywordCheck' ? 'keywords' : 'toolNames';
    return <div key={key} className="agent-field">
      <AgentSwitch label={t(agentCheckLabels[key])} checked={enabled} onChange={checked => update(key, checked ? defaults[key] : undefined)} />
      {settings && key === 'nonEmpty' && <div className="agent-field">
        <label htmlFor={`${id}-length`}>{t('Minimum length')}</label>
        <input id={`${id}-length`} className="ui-input agent-input" type="number" min="1" step="1"
          value={typeof settings.minLength === 'number' ? settings.minLength : 1}
          onChange={event => update(key, { ...settings, minLength: Math.min(2147483647, Math.max(1, Math.trunc(event.currentTarget.valueAsNumber || 1))) })} />
      </div>}
      {settings && (key === 'keywordCheck' || key === 'toolCalledCheck') && <>
        <div className="agent-field">
          <label htmlFor={`${id}-${list}`}>{t(key === 'keywordCheck' ? 'Keywords (one per line)' : 'Tool names (one per line)')}</label>
          <Textarea id={`${id}-${list}`} rows={2} value={checkStrings(settings[list]).join('\n')}
            onChange={event => update(key, { ...settings, [list]: event.currentTarget.value.split('\n') })} />
        </div>
        {key === 'keywordCheck' ? <AgentSwitch label={t('Case sensitive')} checked={settings.caseSensitive === true}
          onChange={caseSensitive => update(key, { ...settings, caseSensitive })} />
          : <AgentSelectField label={t('Match')} value={typeof settings.mode === 'string' && ['any', '1'].includes(settings.mode.trim().toLowerCase()) ? 'Any' : 'All'}
            options={[{ value: 'All', label: t('All') }, { value: 'Any', label: t('Any') }]}
            onValueChange={mode => update(key, { ...settings, mode })} />}
      </>}
    </div>;
  })}</>;
}
