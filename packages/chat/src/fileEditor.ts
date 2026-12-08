import { applyDiff } from './applyDiff.ts';
import { inferMediaType, isTextAttachment } from './chatAttachments.ts';
import type { EditableFileLibrary, FileToolLibrary, UploadedFile } from './fileLibrary.ts';

export type EditorFiles = EditableFileLibrary & Pick<FileToolLibrary, 'removeUpload'>;
type PatchResult = { status: 'completed' | 'failed'; output: string };
export type EditorResult = { text: string; isError?: true };

const maxFileBytes = 2_000_000;
const maxView = 64_000;
const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
const textExtension = /\.(bat|c|cc|cmd|conf|cpp|cs|go|h|hpp|ini|java|jsx?|mjs|log|php|py|rb|rs|scss|sh|sql|text|toml|tsx?|tsv|txt|ya?ml)$/i;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object.');
  return value as Record<string, unknown>;
}

function filename(value: unknown, kind: 'canvas' | 'anthropic' | 'patch') {
  if (typeof value !== 'string') throw new Error('A file name is required.');
  let name = kind === 'patch' ? value : value.replace(/^\//, '');
  if (!name || name !== name.trim() || name === '.' || name === '..' || /[\\/:<>"|?*\p{Cc}]/u.test(name))
    throw new Error('Use an exact name in Files, not a directory or a filesystem path.');
  if (kind === 'canvas' && !/\.md$/i.test(name)) name += '.md';
  if (name.length > 160) throw new Error('File name is too long.');
  return name;
}

function textType(name: string, mediaType?: string) {
  const type = mediaType || inferMediaType(name);
  if (/\.md$/i.test(name) && (!type || type === 'application/octet-stream' || isTextAttachment(type))) return 'text/markdown';
  if (type && isTextAttachment(type)) return type;
  if ((!type || type === 'application/octet-stream') && textExtension.test(name)) return 'text/plain';
  throw new Error('Only text files in Files can be edited.');
}

function textValue(value: unknown, field: string) {
  if (typeof value !== 'string' || value.length > maxFileBytes || value.includes('\0')) throw new Error(`Invalid ${field}.`);
  return value;
}

async function content(file: UploadedFile) {
  const type = textType(file.name, file.mediaType);
  if (file.blob.size > maxFileBytes) throw new Error('File exceeds the editor size limit.');
  const bytes = new Uint8Array(await file.blob.arrayBuffer());
  const hasBom = bom.every((value, index) => value === bytes[index]);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(hasBom ? bytes.subarray(3) : bytes);
  return { text: textValue(text, 'file text'), type, hasBom };
}

function blob(text: string, type: string, hasBom = false) {
  const data = new Blob(hasBom ? [bom, text] : [text], { type });
  if (data.size > maxFileBytes) throw new Error('File exceeds the editor size limit.');
  return data;
}

async function findFile(files: EditorFiles, name: string) {
  const matches = (await files.list()).filter(file => file.name === name);
  if (matches.length > 1) throw new Error('More than one file has this name. Rename the duplicates in Files.');
  if (!matches.length) throw new Error(`File not found: ${name}`);
  return matches[0];
}

async function create(files: EditorFiles, name: string, text: string, signal?: AbortSignal) {
  const type = textType(name);
  await files.create(new File([blob(text, type)], name, { type }), { uniqueName: true, signal });
  return `Created ${name}.`;
}

async function change(files: EditorFiles, name: string, apply: (text: string) => string, signal?: AbortSignal) {
  const { id } = await findFile(files, name);
  await files.edit(id, async file => {
    const { text, type, hasBom } = await content(file);
    return blob(textValue(apply(text), 'edited text'), type, hasBom);
  }, signal);
  return `Updated ${name}.`;
}

function view(text: string, range: unknown, maxCharacters: number) {
  let start = 1, end = -1;
  if (range !== undefined) {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger) || range[0] < 1 || (range[1] !== -1 && range[1] < range[0]))
      throw new Error('Use view_range: [startLine, endLine], or -1 for the end of the file.');
    [start, end] = range;
  }
  const lines = text.split(/\r?\n/);
  return truncate(lines.slice(start - 1, end === -1 ? undefined : end).map((line, i) => `${start + i}: ${line}`).join('\n'), maxCharacters);
}

function truncate(text: string, limit: number) {
  return text.length <= limit ? text : limit <= 3 ? text.slice(0, limit) : `${text.slice(0, limit - 3)}...`;
}

export async function editTextFile(files: EditorFiles, input: unknown, kind: 'canvas' | 'anthropic', signal?: AbortSignal, maxCharacters = maxView): Promise<string> {
  signal?.throwIfAborted();
  const { command, path, file_text, view_range, old_str, new_str, insert_line, insert_text } = record(input);
  const limit = Number.isSafeInteger(maxCharacters) && maxCharacters > 0 ? Math.min(maxCharacters, maxView) : maxView;
  if (command === 'view' && path === '/') {
    const names = (await files.list()).filter(file => {
      try { return kind === 'canvas' ? /\.md$/i.test(file.name) : !!textType(file.name, file.mediaType); } catch { return false; }
    }).map(file => file.name);
    return truncate(names.join('\n') || 'No editable files.', limit);
  }
  const name = filename(path, kind);
  switch (command) {
    case 'view': return view((await content(await findFile(files, name))).text, view_range, limit);
    case 'create': return create(files, name, textValue(file_text, 'file_text'), signal);
    case 'str_replace': {
      const old = textValue(old_str, 'old_str'), replacement = textValue(new_str ?? '', 'new_str');
      if (!old) throw new Error('old_str must not be empty.');
      return change(files, name, text => {
        const at = text.indexOf(old);
        if (at === -1) throw new Error('old_str was not found.');
        if (text.indexOf(old, at + 1) !== -1) throw new Error('old_str must match exactly once.');
        return text.slice(0, at) + replacement + text.slice(at + old.length);
      }, signal);
    }
    case 'insert': {
      const line = insert_line, insertion = textValue(insert_text ?? new_str, 'insert_text');
      if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 0) throw new Error('insert_line must be a nonnegative line number.');
      return change(files, name, text => {
        const newline = text.includes('\r\n') && !/(?<!\r)\n/.test(text) ? '\r\n' : '\n';
        const finalNewline = text.endsWith('\n');
        const lines = text ? text.split(/\r?\n/) : [];
        if (finalNewline) lines.pop();
        if (line > lines.length) throw new Error('insert_line is past the end of the file.');
        lines.splice(line, 0, insertion.replace(/\r?\n/g, newline));
        return lines.join(newline) + (finalNewline ? newline : '');
      }, signal);
    }
    default: throw new Error('Supported commands are view, create, str_replace, and insert.');
  }
}

export async function runAnthropicEditor(files: EditorFiles | undefined, input: unknown, signal?: AbortSignal, maxCharacters?: number): Promise<EditorResult> {
  try {
    if (!files) throw new Error('The editable Files library is unavailable.');
    return { text: await editTextFile(files, input, 'anthropic', signal, maxCharacters) };
  } catch (error) { return { isError: true, text: editorError(error) }; }
}

export async function runApplyPatch(files: EditorFiles | undefined, input: unknown, signal?: AbortSignal): Promise<PatchResult> {
  try {
    if (!files) throw new Error('The editable Files library is unavailable.');
    signal?.throwIfAborted();
    const { type, path, diff } = record(record(input).operation);
    const name = filename(path, 'patch');
    if (type === 'create_file') return { status: 'completed', output: await create(files, name, applyDiff('', textValue(diff, 'diff'), 'create'), signal) };
    if (type === 'update_file') return { status: 'completed', output: await change(files, name, text => applyDiff(text, textValue(diff, 'diff')), signal) };
    if (type === 'delete_file') {
      const file = await findFile(files, name);
      await content(file);
      if (!await files.removeUpload(file.id, signal)) throw new Error(`File not found: ${name}`);
      return { status: 'completed', output: `Deleted ${name}.` };
    }
    throw new Error('Expected create_file, update_file, or delete_file.');
  } catch (error) { return { status: 'failed', output: editorError(error) }; }
}

function editorError(error: unknown) {
  return truncate(error instanceof Error ? error.message : 'Could not edit the file.', 2048);
}
