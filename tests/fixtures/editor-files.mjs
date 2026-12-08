export function testEditorFiles() {
  const rows = new Map();
  let nextId = 0;
  return {
    async list() { return [...rows.values()]; },
    async read(id) { return rows.get(id); },
    async create(blob, { uniqueName, signal } = {}) {
      signal?.throwIfAborted();
      if (uniqueName && [...rows.values()].some(row => row.name === blob.name)) throw new Error('A file with this name already exists.');
      const id = String(++nextId);
      const row = { id, blob, name: blob.name, mediaType: blob.type, source: 'upload', addedAt: nextId };
      rows.set(id, row);
      return row;
    },
    async edit(id, change, signal) {
      signal?.throwIfAborted();
      const row = rows.get(id);
      const blob = await change(row);
      signal?.throwIfAborted();
      const next = { ...row, blob, mediaType: blob.type };
      rows.set(id, next);
      return next;
    },
    async removeUpload(id, signal) { signal?.throwIfAborted(); return rows.delete(id); },
  };
}
