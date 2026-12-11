import { Button, Select } from '@streaik/themes';
import { useId, useRef, useState } from 'react';
import type { ChatSaveKind, ChatSaveResult } from './chatConfigurationSave';
import { useAppTranslation } from './i18n';

export type ChatConfigurationSaveCardProps = {
  allowPlugin: boolean;
  onSave?: (kind: ChatSaveKind, name: string) => Promise<ChatSaveResult>;
};

export function ChatConfigurationSaveCard({ allowPlugin, onSave }: ChatConfigurationSaveCardProps) {
  const { t } = useAppTranslation();
  const id = useId();
  const [kind, setKind] = useState<ChatSaveKind>(allowPlugin ? 'plugin' : 'agent');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<{ name: string } & ChatSaveResult>();
  const clearStatus = () => { setError(''); setSaved(undefined); };

  if (!allowPlugin && kind === 'plugin') {
    setKind('agent');
    clearStatus();
  }

  async function save() {
    const trimmed = name.trim();
    if (!onSave || saving.current || !trimmed) return;
    saving.current = true;
    setBusy(true);
    clearStatus();
    try {
      const result = await onSave(kind, trimmed);
      setName('');
      setSaved({ name: trimmed, ...result });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the chat configuration.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <section className="chat-tool-card" aria-labelledby={id}>
    <h3 id={id}>{t('Save')}</h3>
    <div className="chat-configuration-save-row">
      <Select label={t('Save as')} value={kind} disabled={!onSave || busy} options={[
        ...(allowPlugin ? [{ value: 'plugin', label: t('Plugin') }] : []), { value: 'agent', label: t('Agent') },
      ]} onValueChange={value => { setKind(allowPlugin && value === 'plugin' ? 'plugin' : 'agent'); clearStatus(); }} />
      <input className="ui-input agent-input" type="text" aria-label={t('Name')} placeholder={t('Name…')}
        value={name} disabled={!onSave || busy} aria-describedby={error ? `${id}-error` : undefined}
        onChange={event => { setName(event.currentTarget.value); clearStatus(); }}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); } }} />
      <Button type="button" variant="primary" disabled={!onSave || !name.trim() || busy}
        onClick={() => void save()}>{t(busy ? 'Saving…' : 'Save')}</Button>
    </div>
    {error && <p id={`${id}-error`} role="alert">{t(error)}</p>}
    {saved && <div role="status">
      <p>{t('Saved {{name}}.', { name: saved.name })}</p>
      {saved.omitted && <p>{t('Some settings, such as hosted tools or MCP restrictions, could not be included in the plugin. Review them before enabling it.')}</p>}
      {saved.sessionOnly && <p>{t('This save is kept only for this session.')}</p>}
    </div>}
  </section>;
}
