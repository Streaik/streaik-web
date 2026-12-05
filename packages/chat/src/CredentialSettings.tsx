import { Button, Icon, Tooltip } from '@streaik/themes';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useAppTranslation } from './i18n';
import { McpServerEditor } from './McpServersView';
import type { McpOptions } from './mcp';
import type { McpServerRecord } from './mcpConfiguration';
import type { McpServers } from './useMcpServers';
import type { CredentialVault } from './useCredentialVault';
import './credentialSettings.css';

export function CredentialSettings({ vault, providerSettings, store, options }: {
  vault: CredentialVault; providerSettings?: ReactNode; store: McpServers; options?: McpOptions;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const [setup, setSetup] = useState(false);
  const [confirmErase, setConfirmErase] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const { state, busy } = vault;
  const creating = state === 'session';
  const locked = state === 'locked';
  const action = t(locked ? 'Unlock vault' : 'Lock vault');
  useLayoutEffect(() => { if (setup) password.current?.focus(); }, [setup]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const value = String(fields.get('password') ?? '');
    form.reset();
    if (creating) void vault.enable(value, fields.get('confirm')).then(saved => { if (saved) setSetup(false); });
    else void vault.unlock(value);
  }

  return <section className="chat-settings-section byok-settings" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>{t('API keys')}</h3>
    {!locked && providerSettings}
    {state === 'unlocked' && <McpCredentialGroups store={store} options={options} busy={busy} />}
    <section className="byok-storage" aria-labelledby={`${id}-storage`}>
      <header className="byok-heading">
        <h4 id={`${id}-storage`}>{t('Vault')}</h4>
        {!creating && <div className="byok-actions">
          <Tooltip content={action} visualOnly><Button variant="subtle" aria-label={action} disabled={busy}
            type={locked ? 'submit' : 'button'} form={locked ? `${id}-form` : undefined}
            onClick={locked ? undefined : () => { setConfirmErase(false); vault.lock(); }}>
            <Icon name={locked ? 'lock' : 'lockOpen'} />
          </Button></Tooltip>
          <Tooltip content={t('Erase vault')} visualOnly><Button variant="subtle" aria-label={t('Erase vault')} disabled={busy}
            aria-expanded={confirmErase} onClick={() => setConfirmErase(value => !value)}><Icon name="trash" /></Button></Tooltip>
        </div>}
      </header>
      {creating && !setup && <div><Button disabled={busy} onClick={() => setSetup(true)}>{t('Enable')}</Button></div>}
      {(locked || (creating && setup)) && <form id={`${id}-form`} className="byok-key-form" onSubmit={submit} key={state}>
        <label htmlFor={`${id}-password`}>{t('Password')}</label>
        <input ref={password} className="ui-input" id={`${id}-password`} type="password" name="password" required maxLength={256}
          autoComplete={creating ? 'new-password' : 'current-password'} readOnly={busy} />
        {creating && <>
          <label htmlFor={`${id}-confirm`}>{t('Confirm password')}</label>
          <input className="ui-input" id={`${id}-confirm`} type="password" name="confirm" required maxLength={256}
            autoComplete="new-password" readOnly={busy} />
          <div className="byok-actions">
            <Button type="submit" disabled={busy}>{t('Enable')}</Button>
            <Button type="button" disabled={busy} onClick={() => setSetup(false)}>{t('Cancel setup')}</Button>
          </div>
        </>}
      </form>}
      {!creating && confirmErase && <div className="byok-key-form">
        <p>{t('This permanently removes all keys saved in this vault.')}</p>
        <div className="byok-actions">
          <Button disabled={busy} onClick={() => { void vault.erase().then(erased => { if (erased) setConfirmErase(false); }); }}>{t('Confirm erase vault')}</Button>
          <Button disabled={busy} onClick={() => setConfirmErase(false)}>{t('Cancel erase')}</Button>
        </div>
      </div>}
    </section>
    <p className="byok-notice" role="status">{vault.notice && t(vault.notice)}</p>
  </section>;
}

function McpCredentialGroups({ store, options, busy }: { store: McpServers; options?: McpOptions; busy: boolean }) {
  const { t } = useAppTranslation();
  const id = useId();
  const [editing, setEditing] = useState<McpServerRecord>();
  const groups = store.records.filter(record => store.auth(record) === 'vault');
  if (!groups.length) return null;
  return <section className="byok-key-group" aria-labelledby={id}>
    <h4 id={id}>{t('MCP credentials')}</h4>
    <ul className="byok-providers">
      {groups.map(record => {
        const configure = t('Configure {{name}}', { name: record.title });
        const remove = t('Remove credentials for {{name}}', { name: record.title });
        const saved = !!store.credentials(record);
        return <li className="byok-provider" key={record.id}>
          <div><strong>{record.title}</strong>{!saved && <> · <small>{t('Credentials needed')}</small></>}</div>
          <div className="byok-actions">
            <Tooltip content={configure} visualOnly><Button variant="subtle" aria-label={configure} disabled={busy} onClick={() => setEditing(record)}>
              <Icon name="edit" />
            </Button></Tooltip>
            {saved && <Tooltip content={remove} visualOnly><Button variant="subtle" aria-label={remove} disabled={busy}
              onClick={() => { void store.clearCredentials(record).catch(() => {}); }}><Icon name="trash" /></Button></Tooltip>}
          </div>
        </li>;
      })}
    </ul>
    {editing && <McpServerEditor target={{ record: editing }} options={options} store={store} close={() => setEditing(undefined)} />}
  </section>;
}
