import { AgentSelectField } from './AgentToolControls';
import { useAppTranslation } from './i18n';
import type { ChatExecution } from './chatModelContext';

export function ChatExecutionField({ value, onChange, disabled, hostedSupported = true, providerSupported = false, allowDefault = true }: {
  value?: ChatExecution | 'mixed'; onChange: (value: ChatExecution | undefined) => void;
  disabled?: boolean; hostedSupported?: boolean; providerSupported?: boolean; allowDefault?: boolean;
}) {
  const { t } = useAppTranslation();
  return <div className="chat-execution-field"><AgentSelectField label={t('Execution')} value={value ?? 'default'} disabled={disabled} options={[
    ...(value === 'mixed' ? [{ value: 'mixed', label: t('Mixed') }] : []),
    ...(allowDefault ? [{ value: 'default', label: t('Default') }] : []), { value: 'client', label: t('Client') },
    ...(hostedSupported ? [{ value: 'hosted', label: t('Hosted') }] : []),
    ...(providerSupported ? [{ value: 'provider', label: t('Provider') }] : []),
  ]} onValueChange={mode => {
    if (mode === 'mixed') return;
    onChange(mode === 'hosted' || mode === 'client' || mode === 'provider' && providerSupported ? mode : undefined);
  }} /></div>;
}
