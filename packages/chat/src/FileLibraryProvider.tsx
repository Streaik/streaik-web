import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Conversation } from './conversations';
import { conversationFiles, listUploadedFiles, saveUploadedFiles } from './fileLibrary';
import type { UploadedFile } from './fileLibrary';

type FileLibrary = { scope?: string; history: readonly Conversation[]; uploads: readonly UploadedFile[];
  loading: boolean; issue: string; add: (files: readonly File[]) => Promise<void> };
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
  const value = useMemo<FileLibrary>(() => ({ scope, history, uploads, loading, issue, async add(files) {
    if (!scope || loading || !files.length) return;
    const added = await saveUploadedFiles(scope, files);
    setUploads(rows => [...added, ...rows]);
  } }), [scope, history, uploads, loading, issue]);
  return <Library.Provider value={value}>{children}</Library.Provider>;
}

export function useFileLibrary() {
  return useContext(Library);
}

export function useLibraryFiles(library: FileLibrary | undefined) {
  const { scope, history, uploads } = library ?? {};
  return useMemo(() => scope && history ? [...uploads ?? [], ...conversationFiles(history)] : [], [scope, history, uploads]);
}
