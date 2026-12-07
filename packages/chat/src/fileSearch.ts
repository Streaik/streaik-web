import { create, insertMultiple, search } from '@orama/orama';
import { localLibraryBlob } from './fileLibrary.ts';
import type { LibraryFile } from './fileLibrary.ts';
import { createFileTextConverter, isTextAttachment } from './fileText.ts';
import { createSearchTokenizer, normalizeWord, tokenize, wordPattern } from './searchTokenizer.ts';

function excerpt(text: string, terms: readonly string[]) {
  for (const match of text.matchAll(wordPattern)) {
    const word = normalizeWord(match[0]);
    if (!terms.some(term => word.startsWith(term))) continue;
    const start = Math.max(0, match.index - 60);
    const end = start + 200;
    return `${start ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
  }
}

export async function searchLibraryFiles(files: readonly LibraryFile[], query: string, offset: number, limit: number, signal?: AbortSignal) {
  const terms = tokenize(query);
  if (!terms.length || !files.length) return { total: 0, matches: [], contentSearchLimited: false };
  const db = create({ schema: { name: 'string', mediaType: 'string', text: 'string' } as const,
    sort: { enabled: false }, components: { tokenizer: createSearchTokenizer() } });
  const pdfBudget = AbortSignal.timeout(6_000);
  const textReader = createFileTextConverter({ signal, maxChars: 64 * 1024 });
  const pdfReader = createFileTextConverter({ signal: signal ? AbortSignal.any([signal, pdfBudget]) : pdfBudget,
    maxChars: 64 * 1024, maxPdfPages: 10 });
  let remaining = 4 * 1024 * 1024;
  let pdfs = 10;
  let contentSearchLimited = false;
  const docs: { id: string; name: string; mediaType: string; text: string }[] = [];

  // All files are discoverable by name. Only locally available text and bounded PDF
  // text layers are searched; browsing does not run OCR or fetch linked files.
  for (const [position, file] of files.entries()) {
    signal?.throwIfAborted();
    let text = '';
    const pdf = file.mediaType === 'application/pdf';
    const hasLocalBytes = 'blob' in file || /^data:/i.test(file.url);
    if (hasLocalBytes && (pdf || isTextAttachment(file.mediaType))) {
      if (remaining <= 0 || pdf && (pdfs <= 0 || pdfBudget.aborted)) contentSearchLimited = true;
      else {
        if (pdf) pdfs--;
        try {
          const blob = await localLibraryBlob(file, signal);
          const extracted = blob && await (pdf ? pdfReader : textReader).read(blob, file.mediaType);
          if (extracted) {
            text = extracted.text.slice(0, remaining);
            remaining -= text.length;
            if (extracted.truncated || text.length !== extracted.text.length) contentSearchLimited = true;
          }
        } catch {
          signal?.throwIfAborted();
          contentSearchLimited = true;
        }
      }
    }
    docs.push({ id: String(position), name: file.name, mediaType: file.mediaType, text });
  }
  await insertMultiple(db, docs);
  signal?.throwIfAborted();
  const { count, hits } = await search(db, { mode: 'fulltext', term: query, properties: ['name', 'mediaType', 'text'],
    boost: { name: 3 }, threshold: 0, offset, limit });
  return { total: count, contentSearchLimited, matches: hits.map(({ id, document }) => ({
    file: files[Number(id)], snippet: excerpt(document.text, terms),
  })) };
}
