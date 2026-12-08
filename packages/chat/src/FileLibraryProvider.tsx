import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Conversation } from './conversations';
import { conversationFiles, deleteUploadedFile, editUploadedFile, listUploadedFiles, readUploadedFile, saveUploadedFiles } from './fileLibrary';
import type { EditableFileLibrary, FileToolLibrary, UploadedFile } from './fileLibrary';

type FileLibrary = { scope?: string; history: readonly Conversation[]; uploads: readonly UploadedFile[];
  loading: boolean; issue: string; add: (files: readonly File[]) => Promise<void>; editable?: EditableFileLibrary; tools?: FileToolLibrary };
const Library = createContext<FileLibrary | undefined>(undefined);

// The enclosing session is keyed by history profile, so profile changes also discard pending UI state.
export function FileLibraryProvider({ scope, history, children }: { scope?: string; history: readonly Conversation[]; children: ReactNode }) {
  const [uploads, setUploads] = useState<UploadedFile[]>([]);
  const [loading, setLoading] = useState(!!scope);
  const [issue, setIssue] = useState('');
  useEffect(() => {
    if (!scope) return;
    let active = true;
    void listUploadedFiles(scope).then(rows => { if (active) setUploads(rows); })
      .catch(() => { if (active) setIssue('Could not load uploaded files.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [scope]);
  const editable = useMemo<EditableFileLibrary | undefined>(() => scope && !loading && !issue ? {
    list: () => listUploadedFiles(scope),
    read: id => readUploadedFile(scope, id),
    async create(file, options) {
      const [added] = await saveUploadedFiles(scope, [file], options);
      setUploads(rows => [added, ...rows]);
      return added;
    },
    async edit(id, change, signal) {
      const updated = await editUploadedFile(scope, id, change, signal);
      setUploads(rows => rows.some(row => row.id === id) ? rows.map(row => row.id === id ? updated : row) : [updated, ...rows]);
      return updated;
    },
  } : undefined, [scope, loading, issue]);
  const tools = useMemo<FileToolLibrary | undefined>(() => {
    if (!scope || !editable) return;
    let historyFiles: ReturnType<typeof conversationFiles> | undefined;
    const files = () => historyFiles ??= conversationFiles(history);
    return {
      list: async () => [...await editable.list(), ...files()],
      read: async id => await editable.read(id) ?? files().find(file => file.id === id),
      create: editable.create,
      async removeUpload(id, signal) {
        if (files().some(file => file.id === id)) throw new Error('Conversation attachments are read-only.');
        const removed = await deleteUploadedFile(scope, id, signal);
        setUploads(rows => rows.filter(file => file.id !== id));
        return removed;
      },
    };
  }, [scope, editable, history]);
  const value = useMemo<FileLibrary>(() => ({ scope, history, uploads, loading, issue, editable, tools, async add(files) {
    if (!scope || loading || !files.length) return;
    const added = await saveUploadedFiles(scope, files);
    setUploads(rows => [...added, ...rows]);
  } }), [scope, history, uploads, loading, issue, editable, tools]);
  return <Library.Provider value={value}>{children}</Library.Provider>;
}

export function useFileLibrary() {
  return useContext(Library);
}

export function useLibraryFiles(library: FileLibrary | undefined) {
  const { scope, history, uploads } = library ?? {};
  return useMemo(() => scope && history ? [...uploads ?? [], ...conversationFiles(history)] : [], [scope, history, uploads]);
}
