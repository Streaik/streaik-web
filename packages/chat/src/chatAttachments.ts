import type { ChatMessage } from '@streaik/gateway';
import { inferMediaType, mediaTypeForFile } from './fileMediaTypes.ts';
import { createFileTextConverter } from './fileText.ts';

export { inferMediaType } from './fileMediaTypes.ts';
export { isTextAttachment } from './fileText.ts';
export { attachmentCountLimit } from './chatAttachmentPolicy.ts';

export type AttachmentPart = Extract<ChatMessage['parts'][number], { type: 'file' | 'text' }>;
export type DraftAttachment = { id: number; name: string } & (
  { file: File; mediaType: string } | { url: string; mediaType: string }
);

// Independent media-input and text-extraction budgets; chat upload limits live in chatAttachmentPolicy.
export const attachmentByteLimit = 10 * 1024 * 1024;

export function fileMediaType(file: File) {
  return mediaTypeForFile(file.type, file.name);
}

export function httpLink(value: string) {
  if (value.length > 4096 || !/^https?:\/\//i.test(value.trim())) return;
  try {
    const url = new URL(value.trim());
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url;
  } catch { /* Show inline validation instead. */ }
}

export function linkMediaType(url: URL) {
  return inferMediaType(url.pathname) ?? 'text/html';
}

export function asDataUrl(file: Blob, mediaType: string) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(new Error('File reading was cancelled.'));
    reader.readAsDataURL(file.slice(0, file.size, mediaType));
  });
}

export function convertedAttachmentName(part: ChatMessage['parts'][number]) {
  if (part.type !== 'text') return;
  const name = part.providerMetadata?.streaik?.attachmentName;
  if (typeof name === 'string') return name;
}

export async function composeAttachmentParts(text: string, attachments: readonly DraftAttachment[], convert: boolean, signal?: AbortSignal) {
  const parts: AttachmentPart[] = [];
  if (text.trim()) parts.push({ type: 'text', text: text.trim() });
  const converter = convert ? createFileTextConverter({ ocr: true, signal, maxChars: attachmentByteLimit }) : undefined;
  try {
    for (const attachment of attachments) {
      signal?.throwIfAborted();
      const { name, mediaType } = attachment;
      if ('file' in attachment && converter) {
        const result = await converter.read(attachment.file, mediaType, name).catch(() => undefined);
        signal?.throwIfAborted();
        if (result?.text.trim()) {
          const content = result.truncated ? `${result.text}\n\n[Text extraction limit reached.]` : result.text;
          parts.push({ type: 'text', text: `\n\nFile: ${JSON.stringify(name)}\n${content}`,
            providerMetadata: { streaik: { attachmentName: name } } });
          continue;
        }
      }
      const url = 'file' in attachment ? await asDataUrl(attachment.file, mediaType) : attachment.url;
      signal?.throwIfAborted();
      parts.push({ type: 'file', mediaType, url, filename: name });
    }
    return parts;
  } finally { await converter?.close(); }
}
