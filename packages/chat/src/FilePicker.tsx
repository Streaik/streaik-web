import { Button } from '@streaik/themes';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { conversationTitle } from './conversations';
import { useFileLibrary, useLibraryFiles } from './FileLibraryProvider';
import { pickLibraryFile } from './fileLibrary';
import type { LibraryFile, PickedFile } from './fileLibrary';
import { useAppTranslation } from './i18n';

export function isSelectableLibraryFile(file: LibraryFile) {
  return !('reference' in file && file.reference);
}

export function FilePicker({ accepts, onPick, close }: {
  accepts: (file: LibraryFile) => boolean; onPick: (files: PickedFile[]) => void; close: () => void;
}) {
  const { t } = useAppTranslation();
  const library = useFileLibrary();
  const files = useLibraryFiles(library).filter(file => isSelectableLibraryFile(file) && accepts(file));
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const run = useRef<AbortController>(undefined);
  const latestPick = useRef(onPick);
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState(false);
  const term = query.trim().toLocaleLowerCase();
  const visible = term ? files.filter(file => file.name.toLocaleLowerCase().includes(term)) : files;
  const selected = files.filter(file => selection.includes(file.id));

  useLayoutEffect(() => { latestPick.current = onPick; }, [onPick]);
  useLayoutEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    return () => {
      run.current?.abort();
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  async function pick() {
    if (!selected.length || run.current) return;
    const controller = new AbortController();
    run.current = controller;
    setBusy(true);
    setIssue(false);
    try {
      const picked = await Promise.all(selected.map(file => pickLibraryFile(file, controller.signal)));
      if (controller.signal.aborted) return;
      latestPick.current(picked);
      close();
    } catch { if (!controller.signal.aborted) setIssue(true); }
    finally {
      run.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <dialog ref={dialog} className="chat-settings files-picker" aria-labelledby={title} onCancel={event => { event.preventDefault(); close(); }}>
    <header className="chat-settings-header"><h2 id={title}>{t('Browse Files')}</h2></header>
    <div className="catalog-filters"><input type="search" aria-label={t('Search files')} placeholder={t('Search files')} autoFocus
      value={query} onChange={event => setQuery(event.currentTarget.value)} /></div>
    {library?.issue && <p className="chat-error" role="alert">{t(library.issue)}</p>}
    {visible.length ? <ul className="files-picker-list" aria-label={t('Files')}>{visible.map(file => <li key={file.id}>
      <label><input type="checkbox" disabled={busy} checked={selection.includes(file.id)} onChange={event => {
        const { checked } = event.currentTarget;
        setSelection(items => checked ? [...items, file.id] : items.filter(id => id !== file.id));
      }} /><span>{file.name}<small>{file.source === 'upload' ? t('Uploaded file') : conversationTitle(file.conversation, t('Conversation'))}</small></span></label>
    </li>)}</ul> : <p role="status">{t(library?.loading ? 'Loading files…' : term ? 'No matching files.' : 'No compatible files.')}</p>}
    {issue && <p className="chat-error" role="alert">{t('Could not read the selected files.')}</p>}
    <footer className="chat-tool-footer">
      <Button type="button" variant="subtle" onClick={close}>{t('Cancel')}</Button>
      <Button type="button" variant="primary" disabled={!selected.length || busy} onClick={() => { void pick(); }}>{t('Add')}</Button>
    </footer>
  </dialog>;
}
