import { asDataUrl } from './chatAttachments.ts';
import { ContentStorageError } from './contentStorage.ts';
import type { ContentStorage } from './contentStorage.ts';
import type { Conversation } from './conversations.ts';
import type { ImageItem } from './imageLibrary.ts';
import { restoreSpeech, speechRecord } from './speechLibrary.ts';
import type { SavedSpeech, SpeechRecord } from './speechLibrary.ts';
import type { SavedTranscript } from './transcriptionLibrary.ts';
import type { VideoJob } from './videoLibrary.ts';
import { mediaUsageRecord, sumMediaUsage } from './mediaUsage.ts';
import { withoutMemoryActivity } from './memoryTools.ts';

export type CloudContentConfig = { base: URL; headers: () => Promise<HeadersInit> };

type RecordId = { id: string };
type Page = { items: RecordId[]; nextCursor?: string | null };
type Codec<T extends RecordId, Wire extends RecordId> = {
  encode: (item: T) => Wire | Promise<Wire>;
  decode: (item: Wire) => T | Promise<T>;
};

type SpeechDocument = SpeechRecord & { audio?: string };
type TranscriptDocument = Omit<SavedTranscript, 'audio'> & { audio?: string };
type CompletedVideo = Extract<VideoJob, { status: 'completed' }>;
type VideoDocument = Exclude<VideoJob, CompletedVideo> | (Omit<CompletedVideo, 'videos'> & {
  videos: ({ type: 'url'; url: string } | { type: 'file'; blob: string })[];
});

const identity = <T extends RecordId>(): Codec<T, T> => ({ encode: item => item, decode: item => item });
const encodeBlob = (blob: Blob) => asDataUrl(blob, blob.type || 'application/octet-stream');
const maxPagesWithoutNewIds = 10;

async function decodeBlob(value: string) {
  if (typeof value !== 'string' || !/^data:[^,]*;base64,/i.test(value)) throw new Error('Expected inline media.');
  return (await fetch(value)).blob();
}

const speechCodec: Codec<SavedSpeech, SpeechDocument> = {
  encode: speechRecord,
  decode: async ({ audio, ...item }) => item.speechResponse ? restoreSpeech(item) : { ...item, audio: await decodeBlob(audio!) },
};
const transcriptCodec: Codec<SavedTranscript, TranscriptDocument> = {
  encode: async item => ({ ...item, audio: item.audio == null ? undefined : await encodeBlob(item.audio) }),
  decode: async item => ({ ...item, audio: item.audio == null ? undefined : await decodeBlob(item.audio) }),
};
const videoCodec: Codec<VideoJob, VideoDocument> = {
  encode: async item => item.status !== 'completed' ? item : ({ ...item,
    videos: await Promise.all(item.videos.map(async video => video.type === 'url' ? video : { ...video, blob: await encodeBlob(video.blob) })),
  }),
  decode: async item => item.status !== 'completed' ? item : ({ ...item,
    videos: await Promise.all(item.videos.map(async video => video.type === 'url' ? video : { ...video, blob: await decodeBlob(video.blob) })),
  }),
};

function requireSuccess(response: Response) {
  if (response.ok) return;
  if (response.status === 401 || response.status === 403) {
    throw new ContentStorageError('Cloud storage access was denied. Check permissions and sign in again.');
  }
  if ([404, 409, 412].includes(response.status)) {
    throw new ContentStorageError('This cloud record has changed. Reload before trying again.');
  }
  if (response.status === 413) throw new ContentStorageError('This record is too large to save to cloud storage.');
  throw new Error(`Content API returned ${response.status}.`);
}

export function createCloudContentStorage(config: CloudContentConfig, send: typeof fetch = fetch): ContentStorage {
  const base = new URL(config.base);
  base.pathname = `${base.pathname.replace(/\/+$/, '')}/`;

  async function request(url: URL, method: string, options: { body?: string; tag?: string; signal?: AbortSignal } = {}) {
    const { body, tag, signal } = options;
    signal?.throwIfAborted();
    const headers = new Headers(await config.headers().catch(() => {
      throw new ContentStorageError('Could not obtain a content access token. Check your cloud storage permissions or contact your administrator.');
    }));
    signal?.throwIfAborted();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (tag) headers.set('If-Match', tag);
    return send(url, { method, headers, body, signal, credentials: 'omit', redirect: 'error', cache: 'no-store' });
  }

  function library<T extends RecordId, Wire extends RecordId>(kind: keyof ContentStorage, codec: Codec<T, Wire>) {
    const collection = new URL(`v1/${kind}`, base);
    const revisions = new Map<string, string | null>();

    function recordUrl(id: string) {
      if (!/^[a-z0-9_-]{1,160}$/i.test(id) || (kind === 'conversations' && /^search$/i.test(id))) {
        throw new Error('Invalid content ID.');
      }
      return new URL(`${collection.href}/${id}`);
    }

    function revision(id: string) {
      const tag = revisions.get(id);
      if (!tag) throw new ContentStorageError('Cloud storage did not provide a record revision. Reload before trying again.');
      return tag;
    }

    async function add(item: T) {
      recordUrl(item.id);
      const response = await request(collection, 'POST', { body: JSON.stringify(await codec.encode(item)) });
      if (response.status === 409) return false;
      requireSuccess(response);
      revisions.set(item.id, response.headers.get('ETag'));
      // The API echoes the new document, including media. The caller already has it.
      await response.body?.cancel();
      return true;
    }

    async function project<Result>(read: (doc: Wire, revision: string | null) => Result | Promise<Result>, signal?: AbortSignal) {
        const records: Result[] = [];
        const seen = new Set<string>();
        const seenCursors = new Set<string>();
        let pagesWithoutNewIds = 0;
        let cursor: string | null | undefined;
        do {
          const url = new URL(collection);
          if (cursor) url.searchParams.set('cursor', cursor);
          const response = await request(url, 'GET', { signal });
          requireSuccess(response);
          const page: Page = await response.json();
          const items = page.items.filter(({ id }) => !seen.has(id) && seen.add(id));
          pagesWithoutNewIds = items.length ? 0 : pagesWithoutNewIds + 1;
          if (page.nextCursor) {
            // Empty pages can be valid, and opaque cursors can change even when the server position doesn't.
            if (seenCursors.has(page.nextCursor) || pagesWithoutNewIds >= maxPagesWithoutNewIds) {
              throw new Error('Content API pagination did not advance.');
            }
            seenCursors.add(page.nextCursor);
          }
          // Lists contain only summaries. Hydrate in small batches for existing history/search and library views.
          for (let i = 0; i < items.length; i += 4) {
            const batch = await Promise.all(items.slice(i, i + 4).map(async ({ id }) => {
              const full = await request(recordUrl(id), 'GET', { signal });
              if (full.status === 404) return; // Deleted between the list and detail reads.
              requireSuccess(full);
              const doc: Wire = await full.json();
              if (doc.id !== id) throw new Error('Content API returned the wrong record.');
              signal?.throwIfAborted();
              return read(doc, full.headers.get('ETag'));
            }));
            for (const item of batch) if (item !== undefined) records.push(item);
          }
          cursor = page.nextCursor;
        } while (cursor); // A page may be empty and still have a continuation.
        return records;
    }
    return {
      project,
      list: (signal?: AbortSignal) => project(async (doc, tag) => {
        const item = await codec.decode(doc);
        signal?.throwIfAborted();
        revisions.set(doc.id, tag);
        return item;
      }, signal),
      add,
      async save(item: T, existingOnly = false) {
        if (!revisions.has(item.id)) {
          if (existingOnly) throw new ContentStorageError('This cloud record has changed. Reload before trying again.');
          if (!await add(item)) throw new ContentStorageError('This cloud record has changed. Reload before trying again.');
          return;
        }
        const tag = revision(item.id);
        const response = await request(recordUrl(item.id), 'PUT', { tag, body: JSON.stringify(await codec.encode(item)) });
        requireSuccess(response);
        revisions.set(item.id, response.headers.get('ETag'));
      },
      async remove(id: string) {
        if (!revisions.has(id)) return; // Nothing was loaded or successfully created by this store.
        const response = await request(recordUrl(id), 'DELETE', { tag: revision(id) });
        if (response.status !== 404) requireSuccess(response);
        revisions.delete(id);
      },
    };
  }

  const libraries = {
    conversations: library('conversations', { ...identity<Conversation>(),
      encode: item => ({ ...item, messages: item.messages.map(withoutMemoryActivity) }) }),
    images: library('images', identity<ImageItem>()),
    speech: library('speech', speechCodec),
    transcriptions: library('transcriptions', transcriptCodec),
    videos: library('videos', videoCodec),
  };
  return { ...libraries,
    conversations: { ...libraries.conversations, updateSchedule: (_, next) => libraries.conversations.save(next, true) },
    usageConversations: signal => libraries.conversations.project(doc => doc, signal),
    usageMedia: async (kind, signal) => sumMediaUsage(await libraries[kind].project(doc => mediaUsageRecord(kind, doc), signal)),
  };
}
