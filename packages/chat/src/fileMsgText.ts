import { parse } from '@molotochok/msg-viewer';
import { createTextOutput } from './fileTextOutput.ts';

type Message = {
  content?: {
    subject?: unknown; senderName?: unknown; senderEmail?: unknown;
    toRecipients?: unknown; ccRecipients?: unknown; date?: unknown; body?: unknown; bodyHTML?: unknown;
  };
  attachments?: readonly { fileName?: unknown; displayName?: unknown }[];
};

const signature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const clean = (value: unknown) => typeof value === 'string' ? value.replace(/\0+$/, '').trim() : '';

function plainHtml(source: string) {
  if (!source) return '';
  // Template contents are inert: no script execution or remote images/frames.
  const template = document.createElement('template');
  template.innerHTML = source;
  for (const node of template.content.querySelectorAll('style,script,noscript,template,head')) node.remove();
  for (const node of template.content.querySelectorAll('br,p,div,li,tr,blockquote,h1,h2,h3,h4,h5,h6')) node.after('\n');
  return clean(template.content.textContent);
}

export async function readMsgText(blob: Blob, maxChars: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const buffer = await blob.arrayBuffer();
  signal.throwIfAborted();
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 512 || !signature.every((byte, index) => byte === bytes[index])) {
    throw new Error('This file is not an Outlook MSG message.');
  }
  const { content, attachments } = parse(new DataView(buffer)) as Message;
  signal.throwIfAborted();
  if (!content) throw new Error('This file does not contain a readable Outlook message.');
  const output = createTextOutput(maxChars);
  const senderName = clean(content.senderName);
  const senderEmail = clean(content.senderEmail);
  const sender = senderName && senderEmail && senderName !== senderEmail ? `${senderName} <${senderEmail}>` : senderName || senderEmail;
  const rawDate = content.date;
  const date = rawDate instanceof Date ? rawDate : typeof rawDate === 'string' || typeof rawDate === 'number' ? new Date(rawDate) : undefined;
  const headers = [
    ['Subject', clean(content.subject)], ['From', sender], ['To', clean(content.toRecipients)], ['Cc', clean(content.ccRecipients)],
    ['Date', date && Number.isFinite(date.getTime()) ? date.toISOString() : ''],
  ].flatMap(([name, value]) => value ? [`${name}: ${value}`] : []);
  output.append(headers.join('\n'));
  const body = clean(content.body) || plainHtml(clean(content.bodyHTML));
  if (body) output.append(`${headers.length ? '\n\n' : ''}${body}`);
  // Only describe attached files; never extract, open or recurse into them.
  if (Array.isArray(attachments)) {
    let heading = true;
    for (const item of attachments) {
      const name = clean(item?.fileName) || clean(item?.displayName);
      if (!name) continue;
      if (heading) output.append(`${headers.length || body ? '\n\n' : ''}Attachments:`);
      heading = false;
      output.append(`\n- ${JSON.stringify(name)}`);
      if (!output.remaining && output.truncated) break;
    }
  }
  signal.throwIfAborted();
  return output.result();
}
