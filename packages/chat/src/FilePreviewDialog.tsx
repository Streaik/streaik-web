import { Button, JsonViewer } from '@streaik/themes';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { AttachmentImages } from './AssistantAttachments';
import { ChatIcon } from './ChatIcon';
import { DialogTabs } from './DialogTabs';
import { localLibraryBlob } from './fileLibrary';
import type { LibraryFile } from './fileLibrary';
import { isRasterImage, isTextAttachment } from './fileMediaTypes';
import { useAppTranslation } from './i18n';

const AssistantMarkdown = lazy(() => import('./AssistantMarkdown'));
type PreviewKind = 'image' | 'markdown' | 'json' | 'text';
type PreviewContent = { url: string } | { text: string } | { json: object } | { error: true };

export function filePreviewKind(file: LibraryFile): PreviewKind | undefined {
  // Link-only cards must not retrieve remote or same-origin content for a preview.
  if ('url' in file && !/^data:/i.test(file.url)) return;
  const { mediaType } = file;
  if (isRasterImage(mediaType)) return 'image';
  if (mediaType === 'text/markdown') return 'markdown';
  if (mediaType === 'application/json' || /^application\/[\w.-]+\+json$/.test(mediaType)) return 'json';
  if (isTextAttachment(mediaType)) return 'text';
}

function textContent(text: string, kind: PreviewKind): PreviewContent {
  if (kind === 'json') {
    try {
      const json: unknown = JSON.parse(text);
      if (json !== null && typeof json === 'object') return { json };
    } catch { /* Show the source for malformed JSON. */ }
  }
  return { text };
}

export function FilePreviewDialog({ file, kind, onClose }: { file: LibraryFile; kind: PreviewKind; onClose: () => void }) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [content, setContent] = useState<PreviewContent>();

  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | undefined;
    void localLibraryBlob(file, signal).then(async blob => {
      if (signal.aborted) return;
      if (!blob) throw new Error('No local file content');
      if (kind === 'image') {
        objectUrl = URL.createObjectURL(blob.slice(0, blob.size, file.mediaType));
        setContent({ url: objectUrl });
      } else {
        const text = await blob.text();
        if (!signal.aborted) setContent(textContent(text, kind));
      }
    }).catch(() => { if (!signal.aborted) setContent({ error: true }); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file, kind]);

  return <dialog ref={dialog} className="chat-settings file-preview-dialog" aria-label={t('File preview')} onClose={onClose}>
    <header className="chat-settings-header">
      <DialogTabs id={id} label={t('File preview')} tabs={[[ 'preview', file.mediaType ]]} value="preview" onChange={() => {}} />
      <Button type="button" variant="subtle" className="chat-close" aria-label={t('Close')} onClick={() => dialog.current?.close()}>
        <ChatIcon name="close" />
      </Button>
    </header>
    <div className="file-preview-panel" id={`${id}-preview-panel`} role="tabpanel" aria-labelledby={`${id}-preview-tab`} tabIndex={0} aria-busy={!content}>
      {content && ('error' in content ? <p className="chat-tool-error" role="status">{t('Could not preview this file.')}</p>
        : 'url' in content ? <AttachmentImages images={[{ id, url: content.url, name: t('Image preview') }]}
          onError={() => setContent({ error: true })} />
        : 'json' in content ? <JsonViewer value={content.json} />
        : kind === 'markdown' ? <div className="chat-tool-markdown">
          <Suspense fallback={<pre className="chat-tool-value">{content.text}</pre>}><AssistantMarkdown text={content.text} /></Suspense>
        </div>
        : <pre className="chat-tool-value">{content.text}</pre>)}
    </div>
  </dialog>;
}
