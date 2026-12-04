import { GatewayError } from '@streaik/gateway';
import { Button } from '@streaik/themes';
import { useEffect, useRef, useState } from 'react';
import { AgentDialog } from './AgentEditor';
import type { AgentEntry } from './agentCatalog';
import type { AgentDefinition } from './agentDefinition';
import { importAgentReplacement, maxAgentFileBytes } from './agentFileImport';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import type { AgentManagement } from './useAgentChat';

export type ManagedAgentAction = { kind: 'upload'; definition: AgentDefinition }
  | { kind: 'update' | 'delete-central'; name: string };

export function AgentManagementDialog({ action, management, local, onClose }: {
  action: ManagedAgentAction; management?: AgentManagement; local: readonly AgentEntry[]; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const [selected, setSelected] = useState('');
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController>(null);
  useEffect(() => () => active.current?.abort(), []);

  const { kind } = action;
  const name = kind === 'upload' ? action.definition.name : action.name;
  const update = kind === 'update';
  const enabled = !!management && (kind === 'upload' || management.names.has(name));
  const source = local.find(entry => entry.key === selected)?.definition;
  const label = kind === 'upload' ? 'Upload' : update ? 'Update' : 'Delete';

  async function save(close: () => void) {
    if (!management || !enabled || active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setError('');
    try {
      const { backend } = management;
      if (action.kind === 'upload') await backend.createAgent(action.definition, request.signal);
      else if (action.kind === 'delete-central') await backend.deleteAgent(name, request.signal);
      else {
        let definition: object | undefined = source;
        if (file) {
          try {
            if (file.size > maxAgentFileBytes) throw new Error('Agent file is too large.');
            definition = importAgentReplacement(await file.text());
          } catch {
            if (!request.signal.aborted) setError('Invalid agent JSON file.');
            return;
          }
        }
        if (!definition) return;
        request.signal.throwIfAborted();
        await backend.updateAgent(name, definition, request.signal);
      }
      if (!request.signal.aborted) { management.refresh(); close(); }
    } catch (failure) {
      if (!request.signal.aborted) {
        const status = failure instanceof GatewayError ? failure.httpStatus : undefined;
        setError(status === 409 ? kind === 'upload' ? 'An agent with this name already exists.' : 'The central agent changed. Try again.'
          : status === 400 ? 'Invalid agent definition.' : status === 404 && kind !== 'upload' ? 'The central agent is no longer available.'
          : status === 404 || status === 405 || status === 501 ? 'Agent management is unavailable.'
          : status === 408 || status === 504 || (failure instanceof DOMException && failure.name === 'TimeoutError') ? 'The agent backend timed out. Try again.'
          : status === 401 || status === 403 ? 'Agent management access denied.' : 'Could not save changes to Central.');
        if (status === 404 && kind !== 'upload') management.refresh();
      }
    } finally {
      if (!request.signal.aborted) { active.current = null; setBusy(false); }
    }
  }

  return <AgentDialog title={t(kind === 'upload' ? 'Upload agent' : update ? 'Update agent' : 'Delete agent')} pending={busy} onClose={onClose}>{close => <>
    <p>{update ? name : t(kind === 'upload' ? 'Upload {{name}} to Central?' : 'Delete {{name}} from Central?', { name })}</p>
    {update && <div className="agent-actions agent-update-source">
      {!!local.length && <select className="ui-input agent-input" aria-label={t('Local agent')} value={selected} disabled={busy || !enabled}
        onChange={event => { setSelected(event.currentTarget.value); setFile(undefined); setError(''); }}>
        <option value="">{t('Local agent')}</option>
        {local.map(entry => <option key={entry.key} value={entry.key}>{entry.definition.name}</option>)}
      </select>}
      <Button onClick={() => input.current?.click()} disabled={busy || !enabled}><ChatIcon name="attachment" />{t('File')}</Button>
      <input hidden ref={input} type="file" accept=".json,application/json" aria-label={t('Agent JSON file')} onChange={event => {
        const picked = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (picked) { setFile(picked); setSelected(''); setError(''); }
      }} />
    </div>}
    {file && <p className="agent-hint">{file.name}</p>}
    {(error || !enabled) && <p className="chat-error" role="alert">{t(error || 'Agent management is unavailable.')}</p>}
    <div className="agent-actions">
      <Button onClick={close} disabled={busy}>{t('Cancel')}</Button>
      <Button variant="primary" disabled={busy || !enabled || (update && !file && !source)} onClick={() => { void save(close); }}>
        <ChatIcon name={kind === 'upload' ? 'upload' : update ? 'edit' : 'trash'} />{t(label)}
      </Button>
    </div>
  </>}</AgentDialog>;
}
