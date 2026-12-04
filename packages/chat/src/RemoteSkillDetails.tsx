import { GatewayError } from '@streaik/gateway';
import type { Gateway, RemoteSkill, RemoteSkillVersion } from '@streaik/gateway';
import { Button } from '@streaik/themes';
import { useEffect, useRef, useState } from 'react';
import { useAppTranslation } from './i18n';
import { buildSkillMarkdown, importSkillZip } from './skillBundles';
import type { SkillBundle } from './skillBundles';
import { downloadSkillZip, SkillDialog, SkillIconButton, SkillSummary, SkillTabs, skillError, useSkillAction } from './SkillDialogs';

export type RemoteSkillStart = 'general' | 'versions' | 'upload';
const versionPageSize = 50;

export function RemoteSkillDetails({ skill, gateway, start, onChange, onImport, onUpload, onClose }: {
  skill: RemoteSkill; gateway: Gateway; start: RemoteSkillStart; onChange: (skill: RemoteSkill) => void;
  onImport: (bundle: SkillBundle) => void; onUpload?: (version?: string) => void; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const id = skill.id;
  const [detail, setDetail] = useState<RemoteSkill>();
  const [access, setAccess] = useState<'loading' | 'managed' | 'read-only' | 'error'>('loading');
  const [detailError, setDetailError] = useState('');
  const [detailAttempt, retryDetail] = useState(0);
  const [versions, setVersions] = useState<RemoteSkillVersion[]>([]);
  const [next, setNext] = useState<string>();
  const [version, setVersion] = useState('');
  const [versionDetail, setVersionDetail] = useState<RemoteSkillVersion>();
  const [preview, setPreview] = useState<SkillBundle>();
  const [loadingVersions, setLoadingVersions] = useState(true);
  const [versionsError, setVersionsError] = useState('');
  const [versionsAttempt, retryVersions] = useState(0);
  const [mode, setMode] = useState<'upload' | 'delete' | undefined>(start === 'upload' ? 'upload' : undefined);
  const [archive, setArchive] = useState<File>();
  const [makeDefault, setMakeDefault] = useState(false);
  const [status, setStatus] = useState('');
  const selectRef = useRef<HTMLSelectElement>(null);
  const { busy, writing, error, clearError, run } = useSkillAction();

  useEffect(() => {
    const controller = new AbortController();
    void gateway.getSkill(id, controller.signal).then(result => {
      if (!controller.signal.aborted) { setDetail(result); setAccess('managed'); }
    }, error => {
      if (controller.signal.aborted) return;
      const readOnly = error instanceof GatewayError && [403, 404, 405, 501].includes(error.httpStatus ?? 0);
      setAccess(readOnly ? 'read-only' : 'error'); setDetailError(skillError(error));
    });
    return () => controller.abort();
  }, [gateway, id, detailAttempt]);

  useEffect(() => {
    const controller = new AbortController();
    void gateway.listSkillVersions(id, { limit: versionPageSize }, controller.signal).then(page => {
      if (controller.signal.aborted) return;
      setVersions(page.data); setNext(page.has_more ? page.last_id : undefined); setLoadingVersions(false);
    }, error => {
      if (controller.signal.aborted) return;
      setVersionsError(skillError(error)); setLoadingVersions(false);
    });
    return () => controller.abort();
  }, [gateway, id, versionsAttempt]);

  useEffect(() => {
    if (!version || access !== 'managed') return;
    const controller = new AbortController();
    // The catalog already has the summary, so a failed item read does not block the archive or controls.
    void gateway.getSkillVersion(id, version, controller.signal).then(item => {
      if (!controller.signal.aborted) setVersionDetail(item);
    }, () => {});
    return () => controller.abort();
  }, [gateway, id, version, access]);

  const current = detail ?? skill;
  const selected = (versionDetail?.version === version ? versionDetail : undefined) ?? versions.find(item => item.version === version);
  const defaultSelected = !!version && version === current.default_version;
  const getZip = (signal: AbortSignal) => gateway.downloadSkill(id, version || undefined, signal);

  function applySkill(item: RemoteSkill) { setDetail(item); onChange(item); }
  function closeForm() { setMode(undefined); setArchive(undefined); setMakeDefault(false); }
  function cancelForm() { closeForm(); clearError(); selectRef.current?.focus(); }
  function selectVersion(nextVersion: string) {
    setVersion(nextVersion); setVersionDetail(undefined); setPreview(undefined); setStatus(''); clearError(); closeForm();
  }

  async function refreshSkill(signal: AbortSignal) {
    try {
      const item = await gateway.getSkill(id, signal);
      if (!signal.aborted) { applySkill(item); setDetailError(''); }
    } catch (error) {
      if (!signal.aborted) { setDetailError(skillError(error)); setAccess('error'); }
    }
  }

  return <SkillDialog title={current.name} onClose={onClose} pending={writing}>
    <SkillTabs label={t('Skill details')} initialTab={start === 'general' ? 0 : 1} tabs={[
      { title: t('General'), panel: <SkillSummary description={current.description} metadata={[[t('Skill ID'), id]]} /> },
      { title: t('Versions'), panel: <div className="skill-fields">
        <label>{t('Version')}<select ref={selectRef} value={version} disabled={busy}
          onChange={event => selectVersion(event.currentTarget.value)}>
          <option value="">{t('Default version')}{current.default_version ? ` (${current.default_version})` : ''}</option>
          {versions.map(item => <option key={item.version} value={item.version}>
            {item.version}{item.version === current.default_version ? ` (${t('Default')})` : ''}
          </option>)}
        </select></label>
        {selected?.description && selected.description !== current.description && <p className="agent-hint">{selected.description}</p>}
        {loadingVersions && <p role="status">{t('Loading versions…')}</p>}
        {versionsError && <div className="skill-fields"><p role="alert" className="chat-error">{t(versionsError)}</p>
          <div><Button disabled={busy} onClick={() => {
            setVersionsError(''); setLoadingVersions(true); retryVersions(value => value + 1);
          }}>{t('Retry versions')}</Button></div></div>}
        {next && !loadingVersions && <div><Button disabled={busy} onClick={() => { void run(async signal => {
          const page = await gateway.listSkillVersions(id, { limit: versionPageSize, after: next }, signal);
          signal.throwIfAborted();
          setVersions(items => [...new Map([...items, ...page.data].map(item => [item.version, item])).values()]);
          setNext(page.has_more && page.last_id !== next ? page.last_id : undefined);
        }); }}>{t('Load more')}</Button></div>}
        {access === 'read-only' && <p role="status" className="agent-hint">{t('Skill management is unavailable for this provider or account.')}</p>}
        {access === 'loading' && start === 'upload' && <p role="status">{t('Checking skill access…')}</p>}
        {detailError && access !== 'read-only' && <div className="skill-fields"><p role="alert" className="chat-error">{t(detailError)}</p>
          <div><Button disabled={busy} onClick={() => {
            setDetailError(''); setAccess('loading'); retryDetail(value => value + 1);
          }}>{t('Retry skill details')}</Button></div></div>}
        {access === 'managed' && !mode && <>
          <div className="skill-version-actions">
            <SkillIconButton label={t('Upload new version')} icon="upload" disabled={busy || loadingVersions}
              onClick={() => { clearError(); setStatus(''); setMode('upload'); }} />
            {selected && !defaultSelected && <>
              <SkillIconButton label={t('Set as default')} icon="check" disabled={busy} onClick={() => { void run(async signal => {
                setStatus('');
                const updated = await gateway.updateSkillDefaultVersion(id, version, signal);
                signal.throwIfAborted(); applySkill(updated); setPreview(undefined);
                setStatus(t('Version {{version}} is now the default.', { version }));
              }, true); }} />
              <SkillIconButton label={t('Delete version')} icon="trash" disabled={busy}
                onClick={() => { clearError(); setStatus(''); setMode('delete'); }} />
            </>}
          </div>
          {defaultSelected && <p className="agent-hint">{t('Set another version as default before deleting this one.')}</p>}
        </>}
        {access === 'managed' && mode === 'upload' && <form className="skill-fields skill-version-form" onSubmit={event => {
          event.preventDefault();
          if (!archive || loadingVersions) return;
          void run(async signal => {
            const created = await gateway.createSkillVersion(id, archive, makeDefault, signal);
            signal.throwIfAborted();
            setVersions(items => [created, ...items.filter(item => item.version !== created.version)]);
            selectVersion(created.version);
            applySkill({ ...current, latest_version: created.version, default_version: makeDefault ? created.version : current.default_version });
            setStatus(t('Uploaded version {{version}}.', { version: created.version }));
            await refreshSkill(signal);
          }, true);
        }}>
          <label>{t('Skill ZIP')}<input type="file" accept=".zip,application/zip" disabled={busy}
            onChange={event => { setArchive(event.currentTarget.files?.[0]); clearError(); }} /></label>
          <label className="skill-checkbox"><input type="checkbox" checked={makeDefault} disabled={busy}
            onChange={event => setMakeDefault(event.currentTarget.checked)} />{t('Set as default')}</label>
          <div className="agent-actions"><Button disabled={busy} onClick={cancelForm}>{t('Cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!archive || busy || loadingVersions}>{t('Upload')}</Button></div>
        </form>}
        {access === 'managed' && mode === 'delete' && selected && !defaultSelected && <div className="skill-fields skill-version-form">
          <p>{t('Delete version {{version}} of {{name}}?', { version, name: current.name })}</p>
          <div className="agent-actions"><Button disabled={busy} onClick={cancelForm}>{t('Cancel')}</Button>
            <Button variant="primary" disabled={busy} onClick={() => { void run(async signal => {
              await gateway.deleteSkillVersion(id, version, signal);
              signal.throwIfAborted();
              const remaining = versions.filter(item => item.version !== version);
              setVersions(remaining);
              if (next === selected.id) {
                setNext(undefined); setLoadingVersions(true); retryVersions(value => value + 1);
              }
              selectVersion('');
              if (current.latest_version === version) applySkill({ ...current, latest_version: null });
              setStatus(t('Deleted version {{version}}.', { version }));
              await refreshSkill(signal);
            }, true); }}>{t('Delete')}</Button></div>
        </div>}
        {status && <p role="status">{status}</p>}
      </div> },
      { title: 'SKILL.md', panel: preview ? <><pre className="skill-manifest">{buildSkillMarkdown(preview)}</pre>
        {!!preview.files.length && <ul className="skill-file-list">{preview.files.map(file => <li key={file.path}><code>{file.path}</code></li>)}</ul>}</>
        : <div><Button disabled={busy} onClick={() => { void run(async signal => {
          const bundle = await importSkillZip(await getZip(signal)); signal.throwIfAborted(); setPreview(bundle);
        }); }}>{t('Load SKILL.md')}</Button></div> },
    ]} />
    {error && <p role="alert" className="chat-error skill-panel">{t(error)}</p>}
    <footer className="agent-actions skill-dialog-actions">
      {onUpload && <SkillIconButton label={t('Upload')} icon="upload" disabled={busy} onClick={() => onUpload(version || undefined)} />}
      <SkillIconButton label={t('Download ZIP')} icon="download" disabled={busy} onClick={() => { void run(async signal => {
        const zip = await getZip(signal); signal.throwIfAborted(); downloadSkillZip(zip, `${current.name}${version ? `-${version}` : ''}`);
      }); }} />
      <SkillIconButton label={t('Save locally')} icon="input" disabled={busy} onClick={() => { void run(async signal => {
        const bundle = preview ?? await importSkillZip(await getZip(signal)); signal.throwIfAborted(); onImport(bundle);
      }); }} />
    </footer>
  </SkillDialog>;
}

export function DeleteRemoteSkill({ skill, gateway, onClose, onDelete }: {
  skill: RemoteSkill; gateway: Gateway; onClose: () => void; onDelete: () => void;
}) {
  const { t } = useAppTranslation();
  const { busy, error, run } = useSkillAction();
  return <SkillDialog title={t('Delete skill')} onClose={onClose} pending={busy}>
    <div className="skill-panel">
      <p>{t('Delete {{name}} and all its versions from {{provider}}?', { name: skill.name, provider: skill.id.split('/')[0] })}</p>
      {error && <p className="chat-error" role="alert">{t(error)}</p>}
    </div>
    <footer className="agent-actions skill-dialog-actions"><Button disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
      <Button variant="primary" disabled={busy} onClick={() => { void run(async signal => {
        await gateway.deleteSkill(skill.id, signal); signal.throwIfAborted(); onDelete();
      }, true); }}>{t('Delete')}</Button></footer>
  </SkillDialog>;
}
