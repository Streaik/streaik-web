import type { TextArchiveBudget } from './fileArchiveText.ts';
import { documentMediaTypes, isDocumentMediaType, isTextAttachment, mediaTypeForFile, zipMediaType } from './fileMediaTypes.ts';

export { isTextAttachment } from './fileMediaTypes.ts';

export type ExtractedFileText = { text: string; truncated: boolean };
type FileTextOptions = { ocr?: boolean; signal?: AbortSignal; maxChars?: number; maxPdfPages?: number };

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp']);
const binaryByteLimit = 25 * 1024 * 1024;

export function canExtractFileText(type: string, ocr = false) {
  const mediaType = mediaTypeForFile(type);
  return isTextAttachment(mediaType) || mediaType === 'application/pdf' || isDocumentMediaType(mediaType)
    || mediaType === zipMediaType || (ocr && imageTypes.has(mediaType));
}

async function readUtf8File(blob: Blob, maxChars: number, signal?: AbortSignal) {
  // UTF-8 uses at most three bytes per JS code unit, so read only as much as needed.
  const bytes = Math.min(blob.size, maxChars * 3 + 3);
  const text = await blob.slice(0, bytes).text();
  signal?.throwIfAborted();
  return { text: text.slice(0, maxChars), truncated: bytes < blob.size || text.length > maxChars };
}

async function readLocalText(blob: Blob, mediaType: string, maxChars: number, maxPdfPages: number, signal: AbortSignal,
  budget?: TextArchiveBudget) {
  signal.throwIfAborted();
  if (isTextAttachment(mediaType)) return readUtf8File(blob, maxChars, signal);
  if (mediaType === 'application/pdf') {
    const { readPdfText } = await import('./filePdfText.ts');
    return readPdfText(blob, maxChars, maxPdfPages, signal);
  }
  if (mediaType === documentMediaTypes.msg) {
    const { readMsgText } = await import('./fileMsgText.ts');
    return readMsgText(blob, maxChars, signal);
  }
  const { readOfficeText } = await import('./fileOfficeText.ts');
  return readOfficeText(blob, mediaType, maxChars, signal, budget);
}

export function createFileTextConverter({ ocr = false, signal, maxChars = 1_000_000, maxPdfPages = 100 }: FileTextOptions = {}) {
  let imageOcr: ReturnType<typeof import('./fileImageOcr.ts')['createImageOcr']> | undefined;
  return {
    async read(blob: Blob, type = blob.type, name = blob instanceof File ? blob.name : undefined): Promise<ExtractedFileText | undefined> {
      signal?.throwIfAborted();
      const mediaType = mediaTypeForFile(type, name);
      if (!canExtractFileText(mediaType, ocr)) return;
      if (isTextAttachment(mediaType)) return readUtf8File(blob, maxChars, signal);
      if (blob.size > binaryByteLimit) throw new Error('This file is too large to extract text in the browser.');
      const timeout = AbortSignal.timeout(45_000);
      const operation = signal ? AbortSignal.any([signal, timeout]) : timeout;
      if (mediaType === zipMediaType) {
        const { readZipText } = await import('./fileArchiveText.ts');
        return readZipText(blob, maxChars, operation, (entry, entryType, remaining, budget) =>
          readLocalText(entry, entryType, remaining, maxPdfPages, operation, budget));
      }
      if (!imageTypes.has(mediaType)) return readLocalText(blob, mediaType, maxChars, maxPdfPages, operation);
      if (!imageOcr) {
        const { createImageOcr } = await import('./fileImageOcr.ts');
        imageOcr ??= createImageOcr();
      }
      const text = await imageOcr.read(blob, operation);
      return { text: text.slice(0, maxChars), truncated: text.length > maxChars };
    },
    async close() { await imageOcr?.close(); },
  };
}

export async function extractFileText(blob: Blob, mediaType: string, options?: FileTextOptions) {
  const converter = createFileTextConverter(options);
  try { return await converter.read(blob, mediaType); }
  finally { await converter.close(); }
}
