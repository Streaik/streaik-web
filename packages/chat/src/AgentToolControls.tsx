import { Select, Switch } from '@streaik/themes';
import { useId } from 'react';
import type { ComponentProps } from 'react';
import { useAppTranslation } from './i18n';
import { toolCallers } from './toolConfiguration';

export function useToolMethodOptions() {
  const { t } = useAppTranslation();
  return toolCallers.map(value => ({ value, label: t(value === 'direct' ? 'Direct' : 'Code') }));
}

export function AgentSelectField(props: ComponentProps<typeof Select>) {
  const id = useId();
  return <div className="agent-field">
    <label htmlFor={id}>{props.label}</label>
    <Select {...props} id={id} />
  </div>;
}

export function AgentExecutionField({ execution, allowProvider, onChange }: {
  execution: unknown; allowProvider?: boolean; onChange: (value: 'client' | 'server' | undefined) => void;
}) {
  const { t } = useAppTranslation();
  const provider = allowProvider && execution === 'provider';
  const value = provider ? 'provider' : execution === 'client' || execution === 'server' ? execution : 'default';
  return <AgentSelectField label={t('Execution')} value={value} options={[
    { value: 'default', label: t('Default') }, { value: 'client', label: t('Client') }, { value: 'server', label: t('Hosted') },
    ...(provider ? [{ value: 'provider', label: t('Provider') }] : []),
  ]} onValueChange={next => {
    if (next === 'default' || next === 'client' || next === 'server') onChange(next === 'default' ? undefined : next);
  }} />;
}

export function AgentSwitch({ label, checked, onChange, title, hideLabel = false }: {
  label: string; checked: boolean; onChange?: (checked: boolean) => void; title?: string; hideLabel?: boolean;
}) {
  return <Switch className="agent-switch" title={title ?? (hideLabel ? label : undefined)} label={label} hideLabel={hideLabel}
    checked={checked} onCheckedChange={onChange} />;
}
