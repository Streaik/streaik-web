export const memoryRoot = '/memories';
export const memoryFileLimit = 256 * 1024;
export const memoryChange = 'streaik-memory-change';
export const memoryCommands = ['view', 'create', 'str_replace', 'insert', 'delete', 'rename'] as const;
type Command = typeof memoryCommands[number];
type Files = Map<string, string | null>;
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;
const imagePath = (path: string) => /\.(png|jpe?g)$/i.test(path);

export function memoryPath(raw: unknown) {
  if (raw === memoryRoot) return raw;
  if (typeof raw !== 'string' || raw.length > 240 || !raw.startsWith(`${memoryRoot}/`) ||
      raw.slice(memoryRoot.length + 1).split('/').some(part => !part || part.length > 80 || part === '.' || part === '..' ||
        part.endsWith('.') || part.trim() !== part || part.toLowerCase().startsWith('.streaik-memory-') || /[\x00-\x1f\x7f\\%:<>"|?*~]/.test(part) ||
        /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error('Invalid memory path. Use a path inside /memories.');
  }
  return raw;
}

function text(value: unknown, key: string, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value.length > memoryFileLimit || bytes(value) > memoryFileLimit || value.includes('\0')) {
    throw new Error(`Invalid ${key}. Expected text within the memory file size limit.`);
  }
  return value;
}

function write(files: Files, path: string, value: string) {
  if (bytes(value) > memoryFileLimit) throw new Error('Memory files are limited to 256 KiB.');
  files.set(path, value);
  if (files.size > 512 || [...files.values()].reduce((total, file) => total + (file === null ? 0 : bytes(file)), 0) > 4 * 1024 * 1024) {
    throw new Error('Memory is limited to 512 entries and 4 MiB of text.');
  }
}

function parents(files: Files, path: string) {
  const segments = path.split('/');
  for (let i = 3; i < segments.length; i++) {
    const parent = segments.slice(0, i).join('/');
    if (typeof files.get(parent) === 'string') throw new Error(`Not a directory: ${parent}`);
    files.set(parent, null);
  }
}

function size(n: number) {
  return n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)}M` : n >= 1024 ? `${(n / 1024).toFixed(1)}K` : `${n}B`;
}

function lines(text: string) {
  const all = text.split(/\r\n|\n|\r/);
  if (!all.at(-1)) all.pop();
  return all;
}

function numbered(all: string[], start: number, end: number, header: string) {
  let output = header;
  for (let i = start; i <= end; i++) {
    const prefix = `\n${String(i).padStart(6)}\t`;
    const budget = 16_000 - output.length - prefix.length - 96;
    if (all[i - 1].length > budget) {
      const partial = i === start && budget > 0 ? prefix + all[i - 1].slice(0, budget).replace(/[\uD800-\uDBFF]$/, '') : '';
      return `${output}${partial}\n[View truncated at line ${i}. Use view_range to read a later range.]`;
    }
    output += prefix + all[i - 1];
  }
  return output;
}

const fields = {
  view: ['path', 'view_range'], create: ['path', 'file_text'], str_replace: ['path', 'old_str', 'new_str'],
  insert: ['path', 'insert_line', 'insert_text'], delete: ['path'], rename: ['old_path', 'new_path'],
} as const;

export function memoryOperation(input: unknown, fixed?: Command) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected memory arguments as a JSON object.');
  const args = input as Record<string, unknown>;
  const command = fixed ?? args.command;
  if (typeof command !== 'string' || !Object.hasOwn(fields, command)) throw new Error('Unknown memory command.');
  const op = command as Command;
  const known: readonly string[] = fields[op];
  if (Object.keys(args).some(key => !known.includes(key) && !(key === 'command' && !fixed))) throw new Error('Unknown memory argument.');
  const path = memoryPath(op === 'rename' ? args.old_path : args.path);
  const destination = op === 'rename' ? memoryPath(args.new_path) : undefined;
  if ((path === memoryRoot && op !== 'view') || destination === memoryRoot) throw new Error('The /memories root cannot be changed.');

  function run(files: Files) {
    const entry = files.get(path);
    const missing = `The path ${path} does not exist`;
    if (op === 'view') {
      if (entry === undefined && path !== memoryRoot) throw new Error(`${missing}. Please provide a valid path.`);
      if (typeof entry !== 'string') {
        const header = `Here're the files and directories up to 2 levels deep in ${path}, excluding hidden items and node_modules:`;
        const listing = [...files].filter(([key]) => key.startsWith(`${path}/`) && (() => {
          const parts = key.slice(path.length + 1).split('/');
          return parts.length <= 2 && parts.every(part => !part.startsWith('.') && part.toLowerCase() !== 'node_modules');
        })()).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1);
        let output = `${header}\n0B\t${path}`;
        for (const [key, file] of listing) {
          const row = `\n${size(file === null ? 0 : bytes(file))}\t${key}`;
          if (output.length + row.length > 15_950) return output + '\n[Listing truncated.]';
          output += row;
        }
        return output;
      }
      const all = lines(entry);
      if (all.length > 999_999) throw new Error(`File ${path} exceeds maximum line limit of 999,999 lines.`);
      const range = args.view_range;
      let start = 1, end = all.length;
      if (range !== undefined) {
        if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger) || range[0] < 1 ||
            range[0] > all.length || (range[1] !== -1 && range[1] < range[0])) throw new Error('Invalid view_range.');
        start = range[0]; end = range[1] === -1 ? all.length : Math.min(range[1], all.length);
      }
      return numbered(all, start, end, `Here's the content of ${path} with line numbers:`);
    }
    if (op === 'create') {
      if (entry !== undefined) throw new Error(`File ${path} already exists`);
      if (imagePath(path)) throw new Error('Memory create supports text files only.');
      const value = text(args.file_text, 'file_text');
      parents(files, path);
      write(files, path, value);
      return `File created successfully at: ${path}`;
    }
    if (entry === undefined || ((op === 'insert' || op === 'str_replace') && entry === null)) throw new Error(`${missing}. Please provide a valid path.`);
    if (op === 'delete' || op === 'rename') {
      const moving = [...files].filter(([key]) => key === path || key.startsWith(`${path}/`));
      if (destination) {
        if (files.has(destination)) throw new Error(`The destination ${destination} already exists`);
        if (destination.startsWith(`${path}/`)) throw new Error('Cannot move a directory into itself.');
        if (typeof entry === 'string' && imagePath(destination)) throw new Error('Memory cannot rename a text file as an image.');
        if (moving.some(([key]) => destination.length + key.length - path.length > 240)) throw new Error('A destination memory path is too long.');
        parents(files, destination);
      }
      for (const [key] of moving) files.delete(key);
      if (!destination) return `Successfully deleted ${path}`;
      for (const [key, file] of moving) files.set(destination + key.slice(path.length), file);
      if (files.size > 512) throw new Error('Memory is limited to 512 entries.');
      return `Successfully renamed ${path} to ${destination}`;
    }
    if (entry === null) throw new Error(missing);
    if (op === 'str_replace') {
      const old = text(args.old_str, 'old_str');
      const replacement = text(args.new_str, 'new_str', true);
      if (!old) throw new Error('old_str must not be empty.');
      const index = entry.indexOf(old);
      if (index < 0) throw new Error(`No replacement was performed; old_str did not appear verbatim in ${path}.`);
      const line = lines(entry.slice(0, index) + 'x').length;
      let next = entry.indexOf(old, index + 1);
      if (next >= 0) {
        const occurrences = [line];
        for (; next >= 0 && occurrences.length < 12; next = entry.indexOf(old, next + 1)) occurrences.push(lines(entry.slice(0, next) + 'x').length);
        throw new Error(`No replacement was performed. Multiple occurrences of old_str in lines: ${occurrences.join(', ')}${next >= 0 ? ', …' : ''}. Please ensure it is unique.`);
      }
      const updated = entry.slice(0, index) + replacement + entry.slice(index + old.length);
      write(files, path, updated);
      const all = lines(updated);
      return numbered(all, Math.max(line - 2, 1), Math.min(line + 2, all.length), 'The memory file has been edited.');
    }
    const after = args.insert_line;
    const inserted = text(args.insert_text, 'insert_text');
    const all = lines(entry);
    if (typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0 || after > all.length) {
      throw new Error(`Invalid insert_line. Use a line in [0, ${all.length}].`);
    }
    if (inserted) {
      const breaks = entry.matchAll(/\r\n|\n|\r/g);
      let index = 0;
      for (let i = 0; i < after; i++) {
        const match = breaks.next().value;
        index = match ? match.index + match[0].length : entry.length;
      }
      const newline = entry.match(/\r\n|\n|\r/)?.[0] ?? '\n';
      const before = entry.slice(0, index), rest = entry.slice(index);
      write(files, path, before + (before && !/[\r\n]$/.test(before) ? newline : '') + inserted +
        (rest && !/[\r\n]$/.test(inserted) ? newline : '') + rest);
    }
    return `The file ${path} has been edited.`;
  }
  return { write: op !== 'view', run };
}

async function transaction<T>(scope: string, write: boolean, update: (files: Files) => T, signal?: AbortSignal): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('streaik-memory', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('profiles');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(new Error('Could not open browser memory.'));
  });
  try {
    signal?.throwIfAborted();
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('profiles', write ? 'readwrite' : 'readonly');
      const store = tx.objectStore('profiles');
      const read = store.get(scope);
      let result: T, error: unknown;
      const abort = () => { try { tx.abort(); } catch { /* Already settled. */ } };
      const detach = () => signal?.removeEventListener('abort', abort);
      signal?.addEventListener('abort', abort, { once: true });
      read.onsuccess = () => {
        try {
          signal?.throwIfAborted();
          const files: Files = read.result ?? new Map();
          result = update(files);
          if (write) store.put(files, scope);
        } catch (issue) { error = issue; abort(); }
      };
      tx.oncomplete = () => { detach(); resolve(result); };
      tx.onabort = () => { detach(); reject(error ?? signal?.reason ?? new Error('Could not access browser memory.')); };
    });
  } finally { db.close(); }
}

export async function runMemory(scope: string, input: unknown, fixed?: Command, signal?: AbortSignal) {
  const operation = memoryOperation(input, fixed);
  const value = await transaction(scope, operation.write, operation.run, signal);
  if (operation.write && typeof window !== 'undefined') window.dispatchEvent(new Event(memoryChange));
  return value;
}

export function listMemory(scope: string) {
  return transaction(scope, false, files => [...files].flatMap(([path, value]) => value === null ? [] : [{ path, size: bytes(value) }])
    .sort((a, b) => a.path.localeCompare(b.path)));
}
