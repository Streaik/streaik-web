import { useEffect, useRef, useState } from 'react';
import type { Structure, StructureFormat } from './structure.ts';

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('streaik-structure', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('structures');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('structures', mode);
      const request = action(tx.objectStore('structures'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

// ChatApp mounts this under its account/connection key. Each item is written separately
// so concurrent tabs cannot overwrite one another's other structures.
export function useStructures(scope?: string) {
  const [items, setItems] = useState<Structure[]>([]);
  const [ready, setReady] = useState(!scope);
  const [failed, setFailed] = useState(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => {
    if (!scope) return;
    let active = true;
    void transact('readonly', store => store.getAll(IDBKeyRange.bound([scope], [scope, []])))
      .then(items => { if (active) setItems(items); }, () => { if (active) setFailed(true); })
      .finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [scope]);

  async function save(format: StructureFormat, id: string = crypto.randomUUID()) {
    const item = { id, format };
    if (scope) await transact('readwrite', store => store.put(item, [scope, id]));
    setItems(previous => [...previous.filter(entry => entry.id !== id), item]);
    return item;
  }

  async function remove(id: string) {
    if (scope) await transact('readwrite', store => store.delete([scope, id]));
    setItems(previous => previous.filter(entry => entry.id !== id));
  }

  return { items, ready, failed, save, remove, read: () => itemsRef.current };
}

export type Structures = ReturnType<typeof useStructures>;
