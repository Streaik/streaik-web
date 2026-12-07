import { inferMediaType, isDocumentMediaType, isTextAttachment } from './fileMediaTypes.ts';
import type { ExtractedFileText } from './fileText.ts';
import { createTextOutput } from './fileTextOutput.ts';

const entryLimit = 2_048;
const memberLimit = 20;
const entryBytes = 8 * 1024 * 1024;
const archiveBytes = 24 * 1024 * 1024;

class ArchiveLimitError extends Error {}

export type TextArchive = ReadonlyMap<string, () => Promise<Blob>>;
export type TextArchiveBudget = { bytes: number; entries: number };

export async function withTextArchive<T>(blob: Blob, signal: AbortSignal, read: (archive: TextArchive) => Promise<T>,
  budget: TextArchiveBudget = { bytes: archiveBytes, entries: entryLimit }) {
  signal.throwIfAborted();
  const { BlobReader, ZipReader } = await import('@zip.js/zip.js');
  signal.throwIfAborted();
  const zip = new ZipReader(new BlobReader(blob));
  try {
    const files = new Map<string, () => Promise<Blob>>();
    for await (const entry of zip.getEntriesGenerator()) {
      signal.throwIfAborted();
      if (budget.entries-- <= 0) throw new ArchiveLimitError('The archive contains too many entries.');
      if (entry.directory || entry.encrypted || ((entry.unixExternalUpper ?? 0) & 0xf000) === 0xa000) continue;
      // No links, absolute paths or traversal. Nothing is written to disk.
      const path = entry.filename;
      if (/[:\\\u0000-\u001f\u007f]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) continue;
      if (files.has(path)) throw new Error('The archive contains duplicate file paths.');
      files.set(path, async () => {
        signal.throwIfAborted();
        const size = entry.uncompressedSize;
        if (!Number.isSafeInteger(size) || size < 0 || size > entryBytes || size > budget.bytes) {
          throw new ArchiveLimitError('The expanded archive exceeds text extraction limits.');
        }
        const chunks: BlobPart[] = [];
        let bytes = 0;
        await entry.getData(new WritableStream<Uint8Array>({ write(chunk) {
          signal.throwIfAborted();
          bytes += chunk.byteLength;
          budget.bytes -= chunk.byteLength;
          if (bytes > size || budget.bytes < 0) throw new ArchiveLimitError('The expanded archive exceeds text extraction limits.');
          chunks.push(new Uint8Array(chunk));
        } }), { checkSignature: true, signal, useWebWorkers: false });
        signal.throwIfAborted();
        if (bytes !== size) throw new Error('An archive entry has an invalid size.');
        return new Blob(chunks);
      });
    }
    return await read(files);
  } finally { await zip.close(); }
}

export async function readZipText(blob: Blob, maxChars: number, signal: AbortSignal,
  readMember: (blob: Blob, mediaType: string, maxChars: number, budget: TextArchiveBudget) => Promise<ExtractedFileText>) {
  // Office members are themselves packages. Their entries count against the same budget.
  const budget = { bytes: archiveBytes, entries: entryLimit };
  return withTextArchive(blob, signal, async archive => {
    const output = createTextOutput(maxChars);
    let found = false, attempted = 0;
    for (const [name, read] of archive) {
      signal.throwIfAborted();
      const type = inferMediaType(name);
      // Paths may contain folders, but never open a ZIP from inside another ZIP or run OCR.
      if (!type || !(isTextAttachment(type) || type === 'application/pdf' || isDocumentMediaType(type))) continue;
      if (++attempted > memberLimit || !output.remaining) { output.truncate(); break; }
      const label = `${found ? '\n\n' : ''}File: ${JSON.stringify(name)}\n`;
      const remaining = output.remaining - label.length;
      if (remaining < 1) { output.truncate(); break; }
      try {
        const result = await readMember(await read(), type, remaining, budget);
        signal.throwIfAborted();
        if (result.truncated) output.truncate();
        if (!result.text.trim()) continue;
        output.append(label);
        output.append(result.text);
        found = true;
      } catch (error) {
        signal.throwIfAborted();
        // A bad member does not discard text from other readable files.
        if (error instanceof ArchiveLimitError) output.truncate();
      }
    }
    return output.result();
  }, budget);
}
