export type ExtractedFileText = { text: string; truncated: boolean };
type FileTextOptions = { ocr?: boolean; signal?: AbortSignal; maxChars?: number; maxPdfPages?: number };

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp']);
const binaryByteLimit = 25 * 1024 * 1024;

export function isTextAttachment(mediaType: string) {
  return mediaType.startsWith('text/') || /^application\/(?:jsonl?|x-ndjson|xml|y(?:a)?ml|[\w.-]+\+(?:json|xml))$/.test(mediaType);
}

export function canExtractFileText(mediaType: string, ocr = false) {
  return isTextAttachment(mediaType) || mediaType === 'application/pdf' || (ocr && imageTypes.has(mediaType));
}

export function createFileTextConverter({ ocr = false, signal, maxChars = 1_000_000, maxPdfPages = 100 }: FileTextOptions = {}) {
  let imageOcr: ReturnType<typeof import('./fileImageOcr.ts')['createImageOcr']> | undefined;
  return {
    async read(blob: Blob, mediaType = blob.type): Promise<ExtractedFileText | undefined> {
      signal?.throwIfAborted();
      if (!canExtractFileText(mediaType, ocr)) return;
      if (isTextAttachment(mediaType)) {
        // UTF-8 uses at most three bytes per JS code unit, so read only as much as needed.
        const bytes = Math.min(blob.size, maxChars * 3 + 3);
        const text = await blob.slice(0, bytes).text();
        signal?.throwIfAborted();
        return { text: text.slice(0, maxChars), truncated: bytes < blob.size || text.length > maxChars };
      }
      if (blob.size > binaryByteLimit) throw new Error('This file is too large to extract text in the browser.');
      const timeout = AbortSignal.timeout(45_000);
      const operation = signal ? AbortSignal.any([signal, timeout]) : timeout;
      if (mediaType === 'application/pdf') {
        const { readPdfText } = await import('./filePdfText.ts');
        return readPdfText(blob, maxChars, maxPdfPages, operation);
      }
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
