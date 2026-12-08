import { convertedAttachmentName, fileMediaType, inferMediaType, isTextAttachment } from './chatAttachments.ts';
import type { Conversation } from './conversations.ts';
import { newestFirst } from './conversations.ts';
import { inputFileAttachments, outputAttachmentsByReply } from './outputAttachments.ts';
import type { OutputAttachment } from './outputAttachments.ts';
import { filename } from './toolResources.ts';

type FileDetails = { id: string; name: string; mediaType: string };
export type UploadedFile = FileDetails & { source: 'upload'; blob: Blob; addedAt: number };
export type EditableFileLibrary = {
  list: () => Promise<readonly UploadedFile[]>;
  read: (id: string) => Promise<UploadedFile | undefined>;
  create: (file: File, options?: { uniqueName?: boolean; signal?: AbortSignal }) => Promise<UploadedFile>;
  edit: (id: string, change: (file: UploadedFile) => Promise<Blob>, signal?: AbortSignal) => Promise<UploadedFile>;
};
type ChatFile = FileDetails & { source: 'input' | 'output' } & (
  { url: string; origin?: string; reference?: boolean } | { blob: Blob }
);
export type LibraryFile = UploadedFile | (ChatFile & { conversation: Conversation });
export type PickedFile = File | { name: string; mediaType: string; url: string };
export type FileToolLibrary = Pick<EditableFileLibrary, 'create'> & {
  list: () => Promise<readonly LibraryFile[]>;
  read: (id: string) => Promise<LibraryFile | undefined>;
  removeUpload: (id: string, signal?: AbortSignal) => Promise<boolean>;
};

const byMessages = new WeakMap<Conversation['messages'], ChatFile[]>();

function fromAttachment(file: OutputAttachment, source: ChatFile['source']): ChatFile {
  const { id, name, mediaType, url, origin, reference } = file;
  return { id, name, mediaType, url, origin, reference, source };
}

function chatFiles(messages: Conversation['messages']) {
  const cached = byMessages.get(messages);
  if (cached) return cached;
  const outputs = outputAttachmentsByReply(messages, true);
  const entries = messages.flatMap((message): ChatFile[] => {
    if (message.role === 'assistant') return (outputs.get(message.id) ?? []).map(file => fromAttachment(file, 'output'));
    if (message.role !== 'user') return [];
    const converted = message.parts.flatMap((part, index): ChatFile[] => {
      if (part.type !== 'text') return [];
      const original = convertedAttachmentName(part);
      const name = filename(original);
      if (!name) return [];
      const type = inferMediaType(name);
      const mediaType = type && isTextAttachment(type) ? type : 'text/plain';
      const suffix = `${JSON.stringify(original)}\n`;
      const prefix = ['File: ', 'MCP resource: '].map(label => `\n\n${label}${suffix}`).find(value => part.text.startsWith(value));
      return [{ id: `${message.id}:${index}`, name, mediaType, source: 'input',
        blob: new Blob([prefix ? part.text.slice(prefix.length) : part.text], { type: mediaType }) }];
    });
    return [...inputFileAttachments(message).map(file => fromAttachment(file, 'input')), ...converted];
  }).reverse();
  byMessages.set(messages, entries);
  return entries;
}

export function conversationFiles(history: readonly Conversation[]): LibraryFile[] {
  return [...history].sort(newestFirst).flatMap(conversation => chatFiles(conversation.messages).map(file => ({
    ...file, id: JSON.stringify([conversation.id, file.id]), conversation,
  })));
}

export function isRemoteFile(file: LibraryFile) {
  return 'origin' in file && !!file.origin;
}

// A remote entry in the Files tab is a link, not permission to retrieve it.
export async function localLibraryBlob(file: LibraryFile, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if ('blob' in file) return file.blob;
  if (/^data:/i.test(file.url)) return (await fetch(file.url, { signal })).blob();
}

export async function pickLibraryFile(file: LibraryFile, signal: AbortSignal): Promise<PickedFile> {
  if ('url' in file && file.origin && !file.reference) return { name: file.name, mediaType: file.mediaType, url: file.url };
  const blob = await localLibraryBlob(file, signal);
  if (!blob) throw new Error('No local file content');
  return new File([blob], file.name, { type: file.mediaType });
}

async function filesTransaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => () => T): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('streaik-files', 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('uploads'); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('uploads', mode);
      const read = action(tx.objectStore('uploads'));
      tx.oncomplete = () => resolve(read());
      tx.onabort = () => reject(tx.error ?? new Error('Files transaction aborted.'));
    });
  } finally { db.close(); }
}

export function listUploadedFiles(scope: string) {
  return filesTransaction('readonly', store => {
    const request = store.getAll(IDBKeyRange.bound([scope], [scope, []], false, true));
    return () => (request.result as UploadedFile[]).sort((a, b) => b.addedAt - a.addedAt);
  });
}

export function readUploadedFile(scope: string, id: string) {
  return filesTransaction('readonly', store => {
    const request = store.get([scope, id]);
    return () => request.result as UploadedFile | undefined;
  });
}

export function editUploadedFile(scope: string, id: string, change: (file: UploadedFile) => Promise<Blob>, signal?: AbortSignal) {
  const update = async () => {
    signal?.throwIfAborted();
    const original = await readUploadedFile(scope, id);
    if (!original) throw new Error('Local library file not found.');
    const blob = await change(original);
    signal?.throwIfAborted();
    const updated = { ...original, blob, mediaType: blob.type || original.mediaType };
    return filesTransaction('readwrite', store => {
      const key = [scope, id];
      const existing = store.getKey(key);
      existing.onsuccess = () => { if (existing.result !== undefined) store.put(updated, key); };
      return () => existing.result === undefined ? undefined : updated;
    });
  };
  // Blob decoding is asynchronous. Hold a lock across read, edit and write when supported, including across tabs.
  const locks = globalThis.navigator?.locks;
  return (locks ? locks.request(`streaik-files:${JSON.stringify([scope, id])}`, { signal }, update) : update()).then(updated => {
    if (!updated) throw new Error('Local library file not found.');
    return updated;
  });
}

export async function deleteUploadedFile(scope: string, id: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const deleted = await filesTransaction('readwrite', store => {
    if (signal?.aborted) return () => false;
    const key = [scope, id];
    const existing = store.getKey(key);
    store.delete(key);
    return () => existing.result !== undefined;
  });
  if (!deleted) signal?.throwIfAborted();
  return deleted;
}

export function saveUploadedFiles(scope: string, files: readonly File[], { uniqueName, signal }: { uniqueName?: boolean; signal?: AbortSignal } = {}) {
  signal?.throwIfAborted();
  const addedAt = Date.now();
  const rows = files.map((file): UploadedFile => ({ id: crypto.randomUUID(), name: filename(file.name) ?? 'file',
    mediaType: fileMediaType(file), blob: file, source: 'upload', addedAt }));
  return filesTransaction('readwrite', store => {
    let conflict = false;
    const add = () => { if (!signal?.aborted) for (const row of rows) store.add(row, [scope, row.id]); };
    if (uniqueName) {
      const existing = store.getAll(IDBKeyRange.bound([scope], [scope, []], false, true));
      existing.onsuccess = () => {
        conflict = (existing.result as UploadedFile[]).some(file => rows.some(row => row.name === file.name));
        if (!conflict) add();
      };
    } else add();
    return () => {
      // This callback runs after the transaction completes; report errors in the returned promise.
      return { conflict, rows };
    };
  }).then(result => {
    signal?.throwIfAborted();
    if (result.conflict) throw new Error('A file with this name already exists.');
    return result.rows;
  });
}
