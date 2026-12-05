import { Button, Icon, Select, Tooltip } from '@streaik/themes';
import { providerDirectory, useAppTranslation } from '@streaik/chat';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { catalogKeyProviders, directKeyProviderIds } from './providerKeys.ts';

const names = catalogKeyProviders(providerDirectory.providers);
const catalogProviderIds = [...names.keys()];
const providerName = (id: string) => names.get(id) ?? id;
type KeyEditor = { mode: 'add'; id?: string } | { mode: 'replace'; id: string };

export function ProviderKeySettings({ gatewayConfigured, configured, busy, onChangeKey }: {
  gatewayConfigured: boolean;
  configured: readonly string[];
  busy: boolean;
  onChangeKey: (id: string, value?: string) => Promise<boolean>;
}) {
  const id = useId();
  const { t, i18n } = useAppTranslation();
  const [editor, setEditor] = useState<KeyEditor>();
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const picker = useRef<HTMLDivElement>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  const alphabetical = new Intl.Collator(i18n.resolvedLanguage, { sensitivity: 'base' });
  const sorted = (ids: readonly string[]) => ids.map(value => ({ value, label: providerName(value) }))
    .sort((a, b) => alphabetical.compare(a.label, b.label) || alphabetical.compare(a.value, b.value));
  const available = sorted((gatewayConfigured ? catalogProviderIds : directKeyProviderIds).filter(provider => !configured.includes(provider)));
  const selectedId = editor?.id;
  const addLabel = t('Add API key');

  useLayoutEffect(() => {
    if (selectedId) keyInput.current?.focus();
    else if (editor) picker.current?.querySelector('button')?.focus();
    else if (opener.current) {
      (opener.current.isConnected ? opener.current : heading.current)?.focus();
      opener.current = null;
    }
  }, [editor, selectedId]);

  function edit(next: KeyEditor, button: HTMLButtonElement) {
    opener.current = button;
    setEditor(next);
  }

  function submitKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedId) return;
    const form = event.currentTarget;
    const value = String(new FormData(form).get('key') ?? '').trim();
    form.reset();
    void onChangeKey(selectedId, value).then((saved) => { if (saved) setEditor(undefined); });
  }

  return <section className="byok-key-group" aria-labelledby={`${id}-title`}>
    <header className="byok-heading">
      <h4 ref={heading} tabIndex={-1} id={`${id}-title`}>{t('Provider API keys')}</h4>
      {available.length > 0 && <Tooltip content={addLabel} visualOnly>
        <Button variant="subtle" aria-label={addLabel} disabled={busy} aria-expanded={editor?.mode === 'add'} onClick={event => {
          if (editor?.mode === 'add') setEditor(undefined);
          else edit({ mode: 'add' }, event.currentTarget);
        }}><Icon name="add" /></Button>
      </Tooltip>}
    </header>
      {configured.length > 0 && <ul className="byok-providers" aria-label={t('Configured providers')}>
        {sorted(configured).map(({ value: provider, label }) => {
          const replaceLabel = t('Replace {{provider}} key', { provider: label });
          const removeLabel = t('Remove {{provider}} key', { provider: label });
          return <li className="byok-provider" key={provider}>
            <strong>{label}</strong>
            <div className="byok-actions">
              <Tooltip content={replaceLabel} visualOnly>
                <Button variant="subtle" aria-label={replaceLabel} disabled={busy}
                  onClick={(event) => edit({ mode: 'replace', id: provider }, event.currentTarget)}><Icon name="edit" /></Button>
              </Tooltip>
              <Tooltip content={removeLabel} visualOnly>
                <Button variant="subtle" aria-label={removeLabel} disabled={busy || selectedId === provider}
                  onClick={() => { void onChangeKey(provider); }}><Icon name="trash" /></Button>
              </Tooltip>
            </div>
          </li>;
        })}
      </ul>}
      {editor && <div className="byok-editor">
        {editor.mode === 'add' && <div ref={picker} className="byok-key-form">
          <label htmlFor={`${id}-provider`}>{t('Provider')}</label>
          <Select id={`${id}-provider`} label={t('Provider')} disabled={busy} value={selectedId ?? ''} options={available}
            placeholder={t('Choose a provider')} search={{ label: t('Search providers'), placeholder: t('Search providers'), emptyMessage: t('No matching providers.') }}
            onValueChange={(provider) => setEditor({ mode: 'add', id: provider })} />
        </div>}
        {selectedId ? <form className="byok-key-form" onSubmit={submitKey} key={selectedId}>
          <label htmlFor={`${id}-key`}>{editor.mode === 'replace' ? t('{{provider}} API key', { provider: providerName(selectedId) }) : t('API key')}</label>
          <input ref={keyInput} className="ui-input" id={`${id}-key`} name="key" type="password" autoComplete="off"
            maxLength={4096} required disabled={busy} />
          <div className="byok-actions">
            <Button type="submit" variant="primary" disabled={busy}>{t('Save')}</Button>
            <Button disabled={busy} onClick={() => setEditor(undefined)}>{t('Cancel')}</Button>
          </div>
        </form> : <div><Button disabled={busy} onClick={() => setEditor(undefined)}>{t('Cancel')}</Button></div>}
      </div>}
  </section>;
}
