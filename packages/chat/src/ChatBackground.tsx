import { Button } from '@streaik/themes';
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';

const imageTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' } as const;
const accept = Object.keys(imageTypes).map(ext => `.${ext}`).join(',');
const maxImageBytes = 20 * 1024 * 1024;
const opacityKey = 'streaik-chat-background-opacity';

async function backgroundTransaction<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('streaik-chat-background', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('background');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('background', mode);
      const operation = request(transaction.objectStore('background'));
      transaction.oncomplete = () => resolve(operation.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

function readOpacity() {
  try {
    const value = Number(localStorage.getItem(opacityKey) ?? 25);
    if (Number.isInteger(value) && value >= 0 && value <= 100) return value;
  } catch { /* Use the default when storage is unavailable. */ }
  return 25;
}

async function readImage(file: File) {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!Object.hasOwn(imageTypes, ext) || !file.size || file.size > maxImageBytes) return undefined;
  const blob = file.slice(0, file.size, imageTypes[ext as keyof typeof imageTypes]);
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return blob;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

type BackgroundIssue = 'Invalid background image (max 20 MB).' | 'Could not save the background.';
type Background = {
  url: string | undefined;
  opacity: number;
  busy: boolean;
  issue: BackgroundIssue | undefined;
  changeImage: (file?: File) => Promise<void>;
  changeOpacity: (value: number) => void;
};
const BackgroundContext = createContext<Background | undefined>(undefined);

export function ChatBackgroundProvider({ children }: { children: ReactNode }) {
  const [image, setImage] = useState<Blob>();
  const [url, setUrl] = useState<string>();
  const [opacity, setOpacity] = useState(readOpacity);
  const [busy, setBusy] = useState(true);
  const [issue, setIssue] = useState<BackgroundIssue>();
  useEffect(() => {
    let active = true;
    void backgroundTransaction<Blob | undefined>('readonly', store => store.get('image'))
      .then(saved => { if (active && saved instanceof Blob) setImage(saved); })
      .catch(() => { /* Storage can be unavailable; leave the chat unchanged. */ })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const next = image ? URL.createObjectURL(image) : undefined;
    setUrl(next);
    return () => { if (next) URL.revokeObjectURL(next); };
  }, [image]);

  async function changeImage(file?: File) {
    if (busy) return;
    setBusy(true);
    setIssue(undefined);
    try {
      const next = file ? await readImage(file) : undefined;
      if (file && !next) { setIssue('Invalid background image (max 20 MB).'); return; }
      if (next) await backgroundTransaction('readwrite', store => store.put(next, 'image'));
      else await backgroundTransaction('readwrite', store => store.delete('image'));
      setImage(next);
    } catch {
      setIssue('Could not save the background.');
    } finally {
      setBusy(false);
    }
  }

  function changeOpacity(value: number) {
    setOpacity(value);
    try { localStorage.setItem(opacityKey, String(value)); } catch { /* Keep the session preference. */ }
  }

  return <BackgroundContext.Provider value={{ url, opacity, busy, issue, changeImage, changeOpacity }}>{children}</BackgroundContext.Provider>;
}

export function ChatBackgroundSettings() {
  const background = useContext(BackgroundContext);
  const { t, i18n } = useAppTranslation();
  const picker = useRef<HTMLInputElement>(null);
  const id = useId();
  if (!background) return null;
  const { url, opacity, busy, issue, changeImage, changeOpacity } = background;
  const percent = new Intl.NumberFormat(i18n.resolvedLanguage, { style: 'percent' }).format(opacity / 100);
  return <div className="chat-background-settings">
    <div className="appearance-row">
      <span>{t('Background')}</span>
      <div className="chat-background-actions">
        {url && <img src={url} alt="" />}
        <input ref={picker} type="file" accept={accept} hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void changeImage(file);
        }} />
        <Button type="button" disabled={busy} aria-label={url ? t('Change background') : undefined}
          onClick={() => picker.current?.click()}>{t(url ? 'Change' : 'Choose image')}</Button>
        {url && <Button type="button" disabled={busy} aria-label={t('Clear background')} title={t('Clear background')}
          onClick={() => { void changeImage(); }}><ChatIcon name="trash" /></Button>}
      </div>
    </div>
    {url && <div className="appearance-row">
      <label htmlFor={id}>{t('Opacity')}</label>
      <div className="chat-background-opacity">
        <input id={id} type="range" min={0} max={100} value={opacity} aria-valuetext={percent}
          onChange={event => changeOpacity(event.currentTarget.valueAsNumber)} />
        <span aria-hidden="true">{percent}</span>
      </div>
    </div>}
    {issue && <p role="alert">{t(issue)}</p>}
  </div>;
}

export function ChatBackdrop() {
  const background = useContext(BackgroundContext);
  return background?.url ? <div className="chat-backdrop" aria-hidden="true"
    style={{ backgroundImage: `url("${background.url}")`, opacity: background.opacity / 100 }} /> : null;
}
