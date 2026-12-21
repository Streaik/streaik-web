import { Button, TabList } from '@streaik/themes';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChatIcon } from './ChatIcon';
import { conversationTitle } from './conversations';
import { FilePreviewDialog, filePreviewKind } from './FilePreviewDialog';
import { useFileLibrary, useLibraryFiles } from './FileLibraryProvider';
import type { LibraryFile } from './fileLibrary';
import { useAppTranslation } from './i18n';
import { listMemory, memoryChange } from './memoryStore';

const fileTabs = [['all', 'All', 'grid'], ['input', 'Input', 'input'], ['output', 'Output', 'output'], ['memory', 'Memory', 'brain']] as const;
type FileTab = typeof fileTabs[number][0];

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function FileCard({ file }: { file: LibraryFile }) {
  const { t } = useAppTranslation();
  const [preview, setPreview] = useState<{ file: LibraryFile; kind: NonNullable<ReturnType<typeof filePreviewKind>> }>();
  const kind = filePreviewKind(file);
  const external = 'url' in file && !!file.origin && (file.reference || file.origin !== window.location.origin);
  const label = t(external ? 'Open file: {{filename}}' : 'Download {{filename}}', { filename: file.name });
  const previewLabel = t('Preview {{filename}}', { filename: file.name });
  const source = file.source === 'output' ? 'output' : 'input';
  return <article className="catalog-card" aria-label={file.name}>
    <header className="catalog-card-title">
      <span className="catalog-mark"><ChatIcon name="attachment" /></span>
      <div className="file-card-heading">
        <h2>{file.name}</h2>
        <div className="catalog-badges">
          <span className="catalog-type-badge"><ChatIcon name={source} />{t(source === 'input' ? 'Input' : 'Output')}</span>
          {file.source !== 'upload' && <span>{conversationTitle(file.conversation, t('Conversation'))}</span>}
        </div>
      </div>
    </header>
    <div className="catalog-badges"><span>{file.mediaType}</span></div>
    <div className="catalog-links">
      {'blob' in file ? <Button type="button" variant="subtle" aria-label={label} title={label} onClick={() => downloadBlob(file.blob, file.name)}>
        <ChatIcon name="download" />
      </Button> : <a href={file.url} aria-label={label} title={label} download={external ? undefined : file.name}
        target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}>
        <ChatIcon name={external ? 'link' : 'download'} />
      </a>}
      {kind && <Button type="button" variant="subtle" aria-label={previewLabel} title={previewLabel} aria-haspopup="dialog"
        onClick={event => { event.currentTarget.focus(); setPreview({ file, kind }); }}>
        <ChatIcon name="preview" />
      </Button>}
    </div>
    {preview && <FilePreviewDialog {...preview} onClose={() => setPreview(undefined)} />}
  </article>;
}

export function FilesView({ toolbar, historyIssue, scope }: { toolbar: HTMLDivElement | null; historyIssue: string; scope?: string }) {
  const { t } = useAppTranslation();
  const library = useFileLibrary();
  const files = useLibraryFiles(library);
  const title = useId();
  const resultsId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const writing = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<FileTab>('all');
  const [memory, setMemory] = useState<Awaited<ReturnType<typeof listMemory>>>();
  const [memoryIssue, setMemoryIssue] = useState(false);
  const hasFiles = files.length > 0;
  if (!hasFiles && tab !== 'memory' && query) setQuery('');
  if (!hasFiles && tab !== 'memory' && tab !== 'all') setTab('all');
  useEffect(() => {
    if (!scope || tab !== 'memory') return;
    let active = true;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void listMemory(scope).then(files => {
        if (active && request === revision) { setMemory(files); setMemoryIssue(false); }
      }, () => { if (active && request === revision) setMemoryIssue(true); });
    };
    setMemory(undefined);
    setMemoryIssue(false);
    refresh();
    window.addEventListener(memoryChange, refresh);
    window.addEventListener('focus', refresh);
    return () => { active = false; window.removeEventListener(memoryChange, refresh); window.removeEventListener('focus', refresh); };
  }, [scope, tab]);

  const term = query.trim().toLocaleLowerCase();
  const visible = files.filter(file => (tab === 'all' || (tab === 'input' ? file.source !== 'output' : file.source === 'output'))
    && (!term || file.name.toLocaleLowerCase().includes(term)));
  const empty = term ? 'No matching files.' : tab === 'input' ? 'No input files yet.' : tab === 'output' ? 'No output files yet.' : undefined;
  const canAdd = tab !== 'memory' && !!library?.scope && !library.loading && !saving;
  const visibleMemory = memory?.filter(file => !term || file.path.toLocaleLowerCase().includes(term));

  async function upload(files: FileList) {
    if (!library || !canAdd || writing.current || !files.length) return;
    writing.current = true;
    setSaving(true);
    setIssue('');
    try { await library.add([...files]); setQuery(''); }
    catch { setIssue('Could not save these files in this browser.'); }
    finally { writing.current = false; setSaving(false); }
  }

  return <main className="catalog-main files-main" aria-labelledby={title} data-file-drag={dragging || undefined}
    onDragEnter={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      dragDepth.current++;
      if (canAdd) setDragging(true);
    }} onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = canAdd ? 'copy' : 'none';
    }} onDragLeave={() => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    }} onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      void upload(event.dataTransfer.files);
    }}>
    <section className="catalog-content">
      {toolbar && tab !== 'memory' && createPortal(<Button type="button" className="agent-create" variant="primary" disabled={!canAdd}
        aria-label={t('Add files')} title={t('Add files')} onClick={() => picker.current?.click()}><ChatIcon name="add" /></Button>, toolbar)}
      <input ref={picker} type="file" multiple hidden onChange={event => {
        if (event.currentTarget.files) void upload(event.currentTarget.files);
        event.currentTarget.value = '';
      }} />
      <header className="catalog-overview-header"><h1 id={title}>{t('Files')}</h1></header>
      {(hasFiles || !!memory?.length && tab === 'memory') && <div className="catalog-filters"><input type="search" aria-label={t('Search files')} placeholder={t('Search files')}
        value={query} onChange={event => setQuery(event.currentTarget.value)} /></div>}
      {!library?.scope && <p className="catalog-count" role="status">{t('Files are available when local chat history is enabled.')}</p>}
      {library?.loading && <p role="status">{t('Loading files…')}</p>}
      {saving && <p role="status">{t('Saving files…')}</p>}
      {[library?.issue, historyIssue, issue].filter(Boolean).map(message => <p key={message} className="chat-error" role="alert">{t(message!)}</p>)}
      {(hasFiles || !!scope) && <>
        <TabList className="catalog-tabs" label={t('File sources')} moreLabel={t('More tabs')} value={tab} onValueChange={setTab}
          items={fileTabs.filter(([key]) => key === 'memory' ? !!scope : key === 'all' || hasFiles).map(([key, label, icon]) => ({
            value: key, id: `${resultsId}-${key}`, panelId: resultsId, label: t(label), icon: <ChatIcon name={icon} />,
          }))} />
        <section id={resultsId} role="tabpanel" aria-labelledby={`${resultsId}-${tab}`} tabIndex={0}>
          {tab === 'memory' ? memoryIssue ? <p className="chat-error" role="alert">{t('Could not read local memory.')}</p>
            : !visibleMemory ? <p role="status">{t('Loading files…')}</p>
            : visibleMemory.length ? <div className="catalog-grid">{visibleMemory.map(file => <article key={file.path} className="catalog-card" aria-label={file.path}>
              <header className="catalog-card-title"><span className="catalog-mark"><ChatIcon name="attachment" /></span>
                <div className="file-card-heading"><h2>{file.path}</h2><div className="catalog-badges"><span>{t('Memory')}</span></div></div>
              </header>
            </article>)}</div> : <p className="catalog-empty" role="status">{t(term ? 'No matching files.' : 'No memory files yet.')}</p>
            : visible.length ? <div className="catalog-grid">{visible.map(file => <FileCard key={file.id} file={file} />)}</div>
            : empty && library?.scope && !library.loading && !saving && <p className="catalog-empty" role="status">{t(empty)}</p>}
        </section>
      </>}
    </section>
  </main>;
}
