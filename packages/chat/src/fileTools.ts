import { inferMediaType } from './chatAttachments.ts';
import { conversationTitle } from './conversations.ts';
import { localLibraryBlob } from './fileLibrary.ts';
import type { FileToolLibrary, LibraryFile } from './fileLibrary.ts';
import { isDocumentMediaType, mediaTypeForFile, zipMediaType } from './fileMediaTypes.ts';
import { extractFileText, isTextAttachment } from './fileText.ts';
import { define, string } from './localToolSpec.ts';
import { filename } from './toolResources.ts';

function requireLibrary(library: FileToolLibrary | undefined) {
  if (!library) throw new Error('The local file library is unavailable.');
  return library;
}

function fileInfo(file: LibraryFile) {
  return { id: file.id, name: file.name, mediaType: file.mediaType, source: file.source,
    localContent: 'blob' in file || /^data:/i.test(file.url),
    ...('blob' in file ? { size: file.blob.size } : {}),
    ...(file.source === 'upload' ? { addedAt: file.addedAt } : {
      conversationId: file.conversation.id, conversationName: conversationTitle(file.conversation).slice(0, 180),
    }),
  };
}

const filters = {
  source: { ...string('Optionally filter by source.'), enum: ['upload', 'input', 'output'] },
  offset: { type: 'integer' as const, description: 'Zero-based result offset (default 0).', minimum: 0 },
  limit: { type: 'integer' as const, description: 'Maximum results per page (default 20, maximum 50).' },
};

function paging(input: Record<string, unknown>) {
  return { offset: (input.offset as number | undefined) ?? 0, limit: Math.min((input.limit as number | undefined) ?? 20, 50) };
}

function filterFiles(files: readonly LibraryFile[], input: Record<string, unknown>) {
  const source = (input.source as string | undefined)?.trim().toLowerCase();
  return source ? files.filter(file => file.source === source) : files;
}

function pageResult<T>(items: T[], total: number, offset: number) {
  const next = offset + items.length;
  return { items, total, offset, ...(items.length && next < total ? { nextOffset: next } : {}) };
}

const fileId = string('Exact file ID returned by the list or search tool.');

export const fileTools = [
  define('local_files_list', 'Browse the current profile’s uploaded files and conversation input/output files.', filters, [],
    async (input, { fileLibrary, signal }) => {
      const files = filterFiles(await requireLibrary(fileLibrary).list(), input);
      signal?.throwIfAborted();
      const { limit, offset } = paging(input);
      return pageResult(files.slice(offset, offset + limit).map(fileInfo), files.length, offset);
    }),
  define('local_files_search', 'Full-text search the current profile’s files by name, type, and available document text. Use read for image OCR.',
    { query: string('Words or word prefixes to find.'), ...filters }, ['query'], async (input, { fileLibrary, signal }) => {
      const library = requireLibrary(fileLibrary);
      const { searchLibraryFiles } = await import('./fileSearch.ts');
      const files = filterFiles(await library.list(), input);
      const { offset, limit } = paging(input);
      const query = (input.query as string).trim();
      const { matches, total, contentSearchLimited } = await searchLibraryFiles(files, query, offset, limit, signal);
      return { query, ...pageResult(matches.map(({ file, snippet }) => ({ ...fileInfo(file), snippet })), total, offset), contentSearchLimited };
    }),
  define('local_files_read', 'Read a local file by ID. Supports text, PDF, DOCX, XLSX, PPTX, Outlook MSG, ZIP contents, and image OCR. Remote links are not fetched.', {
    id: fileId,
    offset: { ...filters.offset, description: 'Zero-based character offset in extracted text (default 0).' },
    limit: { ...filters.limit, description: 'Maximum characters to return (default 12000, maximum 16000).' },
  }, ['id'], async ({ id, offset = 0, limit = 12_000 }, { fileLibrary, signal }) => {
    const file = await requireLibrary(fileLibrary).read(id as string);
    if (!file) throw new Error('File not found.');
    const blob = await localLibraryBlob(file, signal);
    if (!blob) throw new Error('This file is a link and has no local content.');
    const mediaType = mediaTypeForFile(file.mediaType || blob.type, file.name);
    const extracted = await extractFileText(blob, mediaType, { ocr: true, signal });
    if (!extracted) throw new Error('Text extraction is not supported for this file type.');
    if (!extracted.text.trim() && !isTextAttachment(mediaType)) {
      if (mediaType === 'application/pdf') throw new Error('No PDF text layer could be read. Image-only PDFs are not OCR-scanned.');
      if (mediaType === zipMediaType) throw new Error(extracted.truncated ? 'No ZIP text was found within extraction limits.' : 'The ZIP contains no readable text files.');
      if (isDocumentMediaType(mediaType)) throw new Error('This document contains no readable text.');
      throw new Error('No text could be recognized in this image.');
    }
    const start = offset as number;
    const text = extracted.text.slice(start, start + Math.min(limit as number, 16_000));
    const next = start + text.length;
    return { file: fileInfo(file), text, offset: start, totalCharacters: extracted.text.length, extractionTruncated: extracted.truncated,
      ...(next < extracted.text.length ? { nextOffset: next } : {}) };
  }),
  define('local_files_create', 'Create a new UTF-8 text file in the current profile’s local uploads.', {
    name: string('Filename, e.g. notes.txt or summary.md.', { maxLength: 180 }),
    text: string('Text to write to the new file. Can be empty.', { minLength: 0, maxLength: 256 * 1024 }),
  }, ['name', 'text'], async ({ name, text }, { fileLibrary, signal }) => {
    const library = requireLibrary(fileLibrary);
    const safeName = filename(name);
    if (!safeName) throw new Error('Enter a valid filename.');
    const type = inferMediaType(safeName);
    if (type && !isTextAttachment(type)) throw new Error('Use a text filename, such as notes.txt or summary.md.');
    signal?.throwIfAborted();
    return { file: fileInfo(await library.create(new File([text as string], safeName, { type: type ?? 'text/plain' }))) };
  }),
  define('local_files_delete', 'Delete an uploaded file from the current profile by exact ID. Conversation attachments are read-only.',
    { id: fileId }, ['id'], async ({ id }, { fileLibrary, signal }) => {
      if (!await requireLibrary(fileLibrary).removeUpload(id as string, signal)) throw new Error('Uploaded file not found.');
      return { deletedId: id, status: 'deleted' };
    }),
] as const;
