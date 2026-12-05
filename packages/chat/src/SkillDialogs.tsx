import { Button, TabList, Tooltip } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import type { Gateway, RemoteSkill, SkillUploadTargets } from '@streaik/gateway';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import { buildSkillMarkdown, defaultSkillVersion, exportSkillZip, importSkillZip, skillRelativePath, validateSkillBundle } from './skillBundles';
import type { LocalSkill, SkillBundle, SkillFile, SkillVersion } from './skillBundles';

export const skillError = (error: unknown) => error instanceof Error ? error.message : 'Could not complete the skill action.';

export function downloadSkillZip(zip: Blob, name: string) {
  const url = URL.createObjectURL(zip);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = `${name.replace(/[^a-z0-9._-]+/gi, '-') || 'skill'}.zip`;
  document.body.append(anchor); anchor.click(); anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function SkillTabs({ label, tabs, onChange, initialTab = 0 }: {
  label: string; tabs: readonly { title: string; panel: ReactNode }[]; onChange?: (index: number) => void; initialTab?: number;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const [active, setActive] = useState(initialTab);
  function select(index: number) { setActive(index); onChange?.(index); }
  return <>
    <TabList className="catalog-tabs skill-tabs" label={label} moreLabel={t('More tabs')} value={String(active)} onValueChange={key => select(Number(key))}
      items={tabs.map(({ title }, index) => ({ value: String(index), id: `${id}-tab-${index}`, panelId: `${id}-panel-${index}`, label: title }))} />
    {tabs.map(({ panel }, index) => <section key={index} className="skill-panel" role="tabpanel" id={`${id}-panel-${index}`}
      aria-labelledby={`${id}-tab-${index}`} hidden={index !== active}>{panel}</section>)}
  </>;
}

export function SkillDialog({ title, onClose, children, pending }: { title: string; onClose: () => void; children: ReactNode; pending?: boolean }) {
  const { t } = useAppTranslation();
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  return <dialog ref={ref} aria-labelledby={id} onClose={onClose} className="chat-settings agent-dialog skill-dialog"
    onCancel={event => { if (pending) event.preventDefault(); }}>
    <header className="chat-settings-header"><h2 id={id}>{title}</h2>
      <Button variant="subtle" className="chat-close" aria-label={t('Close')} disabled={pending} onClick={() => ref.current?.close()}><ChatIcon name="close" /></Button>
    </header>
    {children}
  </dialog>;
}

export function SkillIconButton({ label, icon, onClick, disabled, type = 'button' }: {
  label: string; icon: IconName; onClick?: () => void; disabled?: boolean; type?: 'button' | 'submit';
}) {
  return <Tooltip content={label} visualOnly><Button type={type} className="skill-icon-button" variant="subtle" aria-label={label}
    disabled={disabled} onClick={onClick}><ChatIcon name={icon} /></Button></Tooltip>;
}

export function SkillSummary({ description, metadata }: { description: string; metadata?: [string, ReactNode][] }) {
  return <div className="skill-summary">
    {description && <p>{description}</p>}
    {!!metadata?.length && <dl className="skill-metadata">{metadata.map(([label, value]) => <div key={label}>
      <dt>{label}</dt><dd>{value}</dd>
    </div>)}</dl>}
  </div>;
}

export function SkillEditor({ skill, onSave, onClose }: { skill?: LocalSkill; onSave: (skill: SkillBundle) => void; onClose: () => void }) {
  const { t } = useAppTranslation();
  const existing = skill && defaultSkillVersion(skill);
  const [fields, setFields] = useState(() => ({ name: existing?.metadata.name ?? '', description: existing?.metadata.description ?? '',
    license: existing?.metadata.license ?? '', compatibility: existing?.metadata.compatibility ?? '',
    allowedTools: existing?.metadata['allowed-tools'] ?? '' }));
  const [instructions, setInstructions] = useState(existing?.instructions ?? '');
  const [files, setFiles] = useState<SkillFile[]>(existing?.files ?? []);
  const [file, setFile] = useState<File>();
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const field = (key: keyof typeof fields, value: string) => setFields(previous => ({ ...previous, [key]: value }));

  function bundle(nextFiles = files) {
    return validateSkillBundle({ metadata: { name: fields.name.trim(), description: fields.description.trim(),
      ...(fields.license.trim() && { license: fields.license.trim() }), ...(fields.compatibility.trim() && { compatibility: fields.compatibility.trim() }),
      ...(fields.allowedTools.trim() && { 'allowed-tools': fields.allowedTools.trim() }),
      metadata: existing?.metadata.metadata }, instructions: instructions.trim(), files: nextFiles });
  }

  function addFile() {
    if (!file) return;
    try {
      const relative = skillRelativePath(path.trim());
      if (file.size > 16 * 1024 * 1024) throw new Error('A skill file cannot exceed 16 MiB.');
      if (relative.toLowerCase() === 'skill.md' || relative.toLowerCase().endsWith('/skill.md')) throw new Error('Edit the manifest in the SKILL.md tab.');
      setFiles([...files.filter(item => item.path.toLowerCase() !== relative.toLowerCase()), { path: relative, data: file }]);
      setFile(undefined); setPath(''); if (fileInput.current) fileInput.current.value = ''; setError('');
    } catch (error) { setError(skillError(error)); }
  }

  return <SkillDialog title={t(skill ? 'Edit skill' : 'Create skill')} onClose={onClose}>
    <form className="agent-form" noValidate onSubmit={event => {
      event.preventDefault();
      try { onSave(bundle()); onClose(); } catch (error) { setError(skillError(error)); }
    }}>
      <SkillTabs label={t('Skill editor')} tabs={[
        { title: t('General'), panel: <div className="skill-fields">
          <label>{t('Name')}<input value={fields.name} maxLength={64} placeholder={t('e.g. weekly-digest')}
            onChange={event => field('name', event.currentTarget.value)} /></label>
          <label>{t('Description')}<textarea rows={3} maxLength={1024} value={fields.description} placeholder={t('Describe what the skill does and when to use it')}
            onChange={event => field('description', event.currentTarget.value)} /></label>
          <label>{t('License')}<input value={fields.license} placeholder={t('e.g. MIT (optional)')}
            onChange={event => field('license', event.currentTarget.value)} /></label>
          <label>{t('Compatibility')}<input value={fields.compatibility} maxLength={500} placeholder={t('e.g. Requires internet access (optional)')}
            onChange={event => field('compatibility', event.currentTarget.value)} /></label>
          <label>{t('Allowed tools')}<input value={fields.allowedTools} placeholder={t('e.g. Read Search (optional)')}
            onChange={event => field('allowedTools', event.currentTarget.value)} /></label>
        </div> },
        { title: 'SKILL.md', panel: <div className="skill-fields"><label>{t('Instructions')}
          <textarea className="skill-markdown-input" rows={13} value={instructions} onChange={event => setInstructions(event.currentTarget.value)} />
        </label></div> },
        { title: t('Files'), panel: <div className="skill-fields">
          {files.length > 0 && <ul className="skill-file-list">{files.map(item => <li key={item.path}><code>{item.path}</code>
            <Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: item.path })}
              onClick={() => setFiles(files.filter(file => file.path !== item.path))}><ChatIcon name="trash" /></Button></li>)}</ul>}
          <label>{t('Choose resource file')}<input ref={fileInput} type="file" onChange={event => {
            const next = event.currentTarget.files?.[0]; setFile(next); setPath(next?.name ?? '');
          }} /></label>
          <label>{t('Resource path')}<input value={path} placeholder={t('e.g. references/guide.md')} onChange={event => setPath(event.currentTarget.value)} /></label>
          <Button type="button" disabled={!file} onClick={addFile}>{t('Add or replace file')}</Button>
        </div> },
      ]} />
      {error && <p className="chat-error agent-save-error" role="alert">{t(error)}</p>}
      <div className="agent-actions"><Button type="button" onClick={onClose}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary">{t(skill ? 'Save' : 'Create')}</Button></div>
    </form>
  </SkillDialog>;
}

export function useSkillAction() {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [writing, setWriting] = useState(false);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  async function run(action: (signal: AbortSignal) => Promise<void>, write = false) {
    if (active.current) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setWriting(write); setError('');
    try { await action(controller.signal); }
    catch (error) { if (!controller.signal.aborted) setError(skillError(error)); }
    finally { if (active.current === controller) { active.current = null; setBusy(false); setWriting(false); } }
  }
  return { run, busy, writing, error, clearError: () => setError('') };
}

type TransferSource = { local: SkillVersion } | { remote: RemoteSkill; version?: string };
export function SkillUploadDialog({ source, gateway, targets: configuredTargets, onClose, onUploaded }: {
  source: TransferSource; gateway: Gateway; targets?: SkillUploadTargets; onClose: () => void; onUploaded: (skill: RemoteSkill) => void;
}) {
  const { t } = useAppTranslation();
  const [selection, setSelection] = useState('');
  const [discovery, setDiscovery] = useState<{ gateway: Gateway; targets?: SkillUploadTargets; error?: string }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (configuredTargets) return;
    const controller = new AbortController();
    void gateway.listSkillUploadTargets(controller.signal).then(targets => {
      if (!controller.signal.aborted) setDiscovery({ gateway, targets });
    }, error => {
      if (!controller.signal.aborted) setDiscovery({ gateway, error: skillError(error) });
    });
    return () => controller.abort();
  }, [configuredTargets, gateway, retry]);
  const current = discovery?.gateway === gateway ? discovery : undefined;
  const targets = configuredTargets ?? current?.targets;
  const discoveryError = !configuredTargets && current?.error;
  const provider = targets?.providers.includes(selection) ? selection : '';
  const { busy, writing, error, run } = useSkillAction();
  return <SkillDialog title={t('Upload skill')} onClose={onClose} pending={writing}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!provider || !targets) return;
      void run(async signal => {
        const snapshot = 'local' in source ? source.local : await importSkillZip(await gateway.downloadSkill(source.remote.id, source.version, signal));
        signal.throwIfAborted();
        const zip = await exportSkillZip(snapshot);
        signal.throwIfAborted();
        const item = await gateway.uploadSkill(provider, zip, targets, signal);
        signal.throwIfAborted(); onUploaded(item);
      }, true);
    }}>
      <div className="skill-panel skill-fields">
        {!targets && (discoveryError ? <><p className="chat-error" role="alert">{t(discoveryError)}</p>
          <Button type="button" onClick={() => { setDiscovery(undefined); setRetry(retry + 1); }}>{t('Retry')}</Button></>
          : <p role="status">{t('Loading upload destinations…')}</p>)}
        {targets?.providers.length === 0 && <p role="status">{t('No providers are available.')}</p>}
        {!!targets?.providers.length && <label>{t('Destination provider')}<select value={provider} disabled={busy}
          onChange={event => setSelection(event.currentTarget.value)}>
          <option value="">{t('Select provider')}</option>
          {targets.providers.map(id => <option key={id} value={id}>{id}</option>)}
        </select></label>}
        {error && <p className="chat-error" role="alert">{t(error)}</p>}
        {busy && <p role="status">{t('Uploading…')}</p>}
      </div>
      <footer className="agent-actions skill-dialog-actions">
        <SkillIconButton label={t('Upload')} icon="upload" type="submit" disabled={!provider || busy} />
      </footer>
    </form>
  </SkillDialog>;
}

export function LocalSkillDetails({ skill, onDefault, onUpload, onClose }: {
  skill: LocalSkill; onDefault: (version: SkillVersion) => void; onUpload?: (version: SkillVersion) => void; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const [version, setVersion] = useState(skill.defaultVersion);
  const selected = skill.versions.find(item => item.version === version) ?? defaultSkillVersion(skill);
  const { description, license, compatibility, 'allowed-tools': tools, metadata } = selected.metadata;
  const attributes: [string, ReactNode][] = [];
  if (license) attributes.push([t('License'), license]);
  if (compatibility) attributes.push([t('Compatibility'), compatibility]);
  if (tools) attributes.push([t('Allowed tools'), tools]);
  if (metadata && Object.keys(metadata).length) attributes.push([t('Metadata'), <ul className="skill-file-list">
    {Object.entries(metadata).map(([key, value]) => <li key={key}>{key}: {value}</li>)}
  </ul>]);
  const { busy, error, run } = useSkillAction();
  return <SkillDialog title={selected.metadata.name} onClose={onClose}>
    <SkillTabs label={t('Skill details')} tabs={[
      { title: t('General'), panel: <SkillSummary description={description} metadata={attributes} /> },
      { title: t('Versions'), panel: <div className="skill-fields"><label>{t('Version')}<select value={selected.version}
        onChange={event => setVersion(Number(event.currentTarget.value))}>
        {[...skill.versions].reverse().map(item => <option key={item.version} value={item.version}>{item.version}{item.version === skill.defaultVersion ? ` (${t('Default')})` : ''}</option>)}
      </select></label><Button disabled={selected.version === skill.defaultVersion || busy}
        onClick={() => { void run(async () => onDefault(selected)); }}>{t('Set as default')}</Button></div> },
      { title: 'SKILL.md', panel: <><pre className="skill-manifest">{buildSkillMarkdown(selected)}</pre>
        {!!selected.files.length && <ul className="skill-file-list">{selected.files.map(file => <li key={file.path}><code>{file.path}</code></li>)}</ul>}</> },
    ]} />
    {error && <p role="alert" className="chat-error skill-panel">{t(error)}</p>}
    <footer className="agent-actions skill-dialog-actions">
      {onUpload && <SkillIconButton label={t('Upload')} icon="upload" disabled={busy} onClick={() => onUpload(selected)} />}
      <SkillIconButton label={t('Download ZIP')} icon="download" disabled={busy} onClick={() => { void run(async signal => {
        const zip = await exportSkillZip(selected); signal.throwIfAborted(); downloadSkillZip(zip, `${selected.metadata.name}-v${selected.version}`);
      }); }} />
    </footer>
  </SkillDialog>;
}
