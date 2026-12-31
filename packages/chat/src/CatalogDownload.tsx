import { Button, Tooltip } from '@streaik/themes';
import { useRef, useState } from 'react';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  try { anchor.click(); } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

export function CatalogDownload({ filename, disabled, build }: {
  filename: string; disabled?: boolean; build: () => Blob | Promise<Blob>;
}) {
  const { t } = useAppTranslation();
  const ref = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = t('Download {{filename}}', { filename });
  async function download() {
    setFailed(false);
    setBusy(true);
    try {
      const file = await build();
      if (ref.current?.isConnected) downloadBlob(file, filename);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <>
    <Tooltip content={label} visualOnly>
      <Button ref={ref} type="button" className="catalog-download" variant="subtle" aria-label={label}
        aria-busy={busy} disabled={disabled || busy} onClick={() => void download()}><ChatIcon name="download" /></Button>
    </Tooltip>
    {failed && <span className="chat-error" role="alert">{t('Could not download {{filename}}.', { filename })}</span>}
  </>;
}
