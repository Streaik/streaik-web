import { useEffect, useRef, useState } from 'react';
import type { AgentPlugin, InstalledPlugin } from './agentPlugins';

async function pluginDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('streaik-agent-plugins', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('libraries');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Browser plugin storage is blocked.'));
  });
}

async function pluginLibrary(scope: string, next?: InstalledPlugin[]): Promise<InstalledPlugin[]> {
  const db = await pluginDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('libraries', next ? 'readwrite' : 'readonly');
      const store = tx.objectStore('libraries');
      const request = next ? store.put(next, scope) : store.get(scope);
      tx.oncomplete = () => resolve(next ?? (Array.isArray(request.result) ? request.result : []));
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

// Mounted inside the same account scope as the Skills library, but stored independently.
export function useAgentPlugins(scope?: string) {
  const [items, setItems] = useState<InstalledPlugin[]>([]);
  const [ready, setReady] = useState(!scope);
  const [notice, setNotice] = useState(scope ? '' : 'Plugins are kept only for this session.');
  const current = useRef<InstalledPlugin[]>([]);
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    if (!scope) return;
    let active = true;
    void pluginLibrary(scope).then(value => {
      if (active) { current.current = value; setItems(value); setReady(true); }
    }, () => { if (active) setNotice('Could not read browser plugin storage.'); });
    return () => { active = false; };
  }, [scope]);

  function update(change: (plugins: InstalledPlugin[]) => InstalledPlugin[]) {
    const write = writes.current.then(async () => {
      if (!ready) throw new Error('The plugin library is not available.');
      const next = change(current.current);
      if (scope) try { await pluginLibrary(scope, next); }
      catch { throw new Error('Could not save changes to browser plugin storage.'); }
      current.current = next;
      setItems(next);
    });
    writes.current = write.catch(() => {});
    return write;
  }

  return { items, ready, notice, save(plugin: AgentPlugin, id?: string) {
    return update(plugins => {
      if (plugins.some(item => item.id !== id && item.manifest.name === plugin.manifest.name)) throw new Error('A plugin with this name is already installed. Edit it or remove it before importing another copy.');
      if (id && !plugins.some(item => item.id === id)) throw new Error('This plugin no longer exists.');
      const item = { ...plugin, id: id ?? crypto.randomUUID(), revision: crypto.randomUUID() };
      return id ? plugins.map(existing => existing.id === id ? item : existing) : [...plugins, item];
    });
  }, remove: (id: string) => update(plugins => plugins.filter(item => item.id !== id)) };
}

export type AgentPlugins = ReturnType<typeof useAgentPlugins>;
