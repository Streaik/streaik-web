import { addConversation, deleteConversation, listConversations, saveConversation } from './conversations.ts';
import type { Conversation } from './conversations.ts';
import { listImages, saveImage } from './imageLibrary.ts';
import type { ImageItem } from './imageLibrary.ts';
import { deleteSpeech, listSpeech, saveSpeech } from './speechLibrary.ts';
import type { SavedSpeech } from './speechLibrary.ts';
import { deleteTranscript, listTranscripts, saveTranscript } from './transcriptionLibrary.ts';
import type { SavedTranscript } from './transcriptionLibrary.ts';
import { listVideoJobs, saveVideoJob } from './videoLibrary.ts';
import type { VideoJob } from './videoLibrary.ts';

export type StorageMode = 'cloud' | 'local';

type Library<T> = { list: (signal?: AbortSignal) => Promise<T[]>; save: (item: T) => Promise<void> };
type DeletableLibrary<T> = Library<T> & { remove: (id: string) => Promise<void> };

export type ContentStorage = {
  conversations: DeletableLibrary<Conversation> & { add: (item: Conversation) => Promise<boolean> };
  images: Library<ImageItem>;
  speech: DeletableLibrary<SavedSpeech>;
  transcriptions: DeletableLibrary<SavedTranscript>;
  videos: Library<VideoJob>;
};

export function createLocalContentStorage(scope: string): ContentStorage {
  return {
    conversations: { list: () => listConversations(scope), save: item => saveConversation(scope, item),
      add: item => addConversation(scope, item), remove: id => deleteConversation(scope, id) },
    images: { list: () => listImages(scope), save: item => saveImage(scope, item) },
    speech: { list: () => listSpeech(scope), save: async item => { await saveSpeech(scope, item); }, remove: id => deleteSpeech(scope, id) },
    transcriptions: { list: () => listTranscripts(scope), save: async item => { await saveTranscript(scope, item); }, remove: id => deleteTranscript(scope, id) },
    videos: { list: () => listVideoJobs(scope), save: item => saveVideoJob(scope, item) },
  };
}

export class ContentStorageError extends Error {}

export function contentStorageMessage(error: unknown, fallback: string) {
  return error instanceof ContentStorageError ? error.message : fallback;
}

const preferenceKey = (scope: string) => `streaik-storage:${scope}`;

export function readStorageMode(scope: string): StorageMode {
  try { if (localStorage.getItem(preferenceKey(scope)) === 'local') return 'local'; }
  catch { /* Browser storage may be blocked. */ }
  return 'cloud';
}

export function saveStorageMode(scope: string, mode: StorageMode) {
  try { localStorage.setItem(preferenceKey(scope), mode); }
  catch { /* Apply the choice for this session even if it cannot be remembered. */ }
}
