import { useAppTranslation } from '@streaik/chat';
import { Button } from '@streaik/themes';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

export const vaultUnlockFailure = 'Could not unlock the vault. Check your passphrase.';

export function VaultUnlockDialog({ busy, onUnlock, onDismiss }: {
  busy: boolean;
  onUnlock: (passphrase: string, signal: AbortSignal) => Promise<boolean>;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const attempt = useRef<AbortController>(null);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    input.current?.focus();
    return () => attempt.current?.abort();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || attempt.current) return;
    const form = event.currentTarget;
    const passphrase = String(new FormData(form).get('passphrase') ?? '');
    form.reset();
    const controller = new AbortController();
    attempt.current = controller;
    setFailed(false);
    void onUnlock(passphrase, controller.signal).then(unlocked => {
      attempt.current = null;
      if (unlocked || controller.signal.aborted) return;
      setFailed(true);
      input.current?.focus();
    });
  }

  return <dialog ref={dialog} className="chat-settings byok-unlock-dialog" aria-labelledby={`${id}-title`} closedby="any"
    onCancel={() => attempt.current?.abort()} onClose={onDismiss}>
    <header className="chat-settings-header"><h2 id={`${id}-title`}>{t('Unlock vault')}</h2></header>
    <form className="byok-key-form" onSubmit={submit}>
      <label htmlFor={`${id}-passphrase`}>{t('Vault passphrase')}</label>
      <input ref={input} className="ui-input" id={`${id}-passphrase`} name="passphrase" type="password" autoComplete="current-password"
        required maxLength={256} readOnly={busy} aria-invalid={failed || undefined} aria-describedby={failed ? `${id}-error` : undefined} />
      {failed && <p className="chat-error" id={`${id}-error`} role="alert">{t(vaultUnlockFailure)}</p>}
      <div className="byok-actions">
        <Button type="button" onClick={() => { attempt.current?.abort(); dialog.current?.close(); }}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={busy}>{t('Unlock')}</Button>
      </div>
    </form>
  </dialog>;
}
