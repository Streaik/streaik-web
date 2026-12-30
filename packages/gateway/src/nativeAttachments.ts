import type { ChatMessage, NativeChatEndpoint } from './index.ts';
import { GatewayError } from './index.ts';

type WirePart = Record<string, unknown>;
type FilePart = Extract<ChatMessage['parts'][number], { type: 'file' }>;

export function withNativeAttachments(body: RequestInit['body'], endpoint: NativeChatEndpoint, replacements: ReadonlyMap<string, WirePart>) {
  if (!replacements.size || typeof body !== 'string') return body;
  const request = JSON.parse(body);
  const input = endpoint === '/v1/responses' ? 'input' : 'messages';
  const text = endpoint === '/v1/responses' ? 'input_text' : 'text';
  if (!Array.isArray(request[input])) return body;
  request[input] = request[input].map((item: WirePart) => {
    if (item.role !== 'user') return item;
    if (typeof item.content === 'string') {
      const attachment = replacements.get(item.content);
      return attachment ? { ...item, content: [attachment] } : item;
    }
    if (!Array.isArray(item.content)) return item;
    return { ...item, content: item.content.map((part: WirePart) => part.type === text && typeof part.text === 'string'
      ? replacements.get(part.text) ?? part : part) };
  });
  return JSON.stringify(request);
}

const thauraAudioFormats = new Map(Object.entries({
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg',
  'audio/webm': 'webm', 'audio/aac': 'aac', 'audio/x-aac': 'aac', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/opus': 'opus',
}));

function thauraAttachment(part: FilePart, endpoint: NativeChatEndpoint): WirePart {
  const { mediaType, url } = part;
  const inline = `data:${mediaType};base64,`;
  const data = url.startsWith(inline) && url.slice(inline.length);
  const image = mediaType.startsWith('image/');
  const remote = /^https?:\/\//i.test(url);
  const pdf = mediaType === 'application/pdf';
  if (!data && !(remote && (image || pdf && endpoint === '/v1/messages')))
    throw new GatewayError('Attach the file inline. Thaura chat only supports remote links for images or native Messages PDFs.');
  const filename = part.filename ?? (pdf ? 'attachment.pdf' : 'attachment');
  if (endpoint === '/v1/messages') return {
    type: image ? 'image' : 'document',
    source: remote ? { type: 'url', url } : { type: 'base64', media_type: mediaType, data },
    ...(!image && { title: filename }),
  };
  if (endpoint === '/v1/responses') return image ? { type: 'input_image', image_url: url, detail: 'auto' }
    : { type: 'input_file', filename, file_data: url };
  if (image) return { type: 'image_url', image_url: { url } };
  if (mediaType.startsWith('audio/')) {
    const format = thauraAudioFormats.get(mediaType);
    if (!format) throw new GatewayError('Unsupported Thaura audio format.');
    return { type: 'input_audio', input_audio: { data, format } };
  }
  return { type: 'file', file: { filename, file_data: url } };
}

// Let the SDK generate the other protocol fields, then insert attachments it cannot encode.
// Placeholders are request-local; the stored Vercel messages are never changed.
export function prepareThauraAttachments(messages: ChatMessage[], endpoint: NativeChatEndpoint, replacements: Map<string, WirePart>) {
  return prepareAttachments(messages, replacements, part => thauraAttachment(part, endpoint));
}

// File blocks retain the filename even for media the SDK normally maps to an anonymous image or audio part.
export function prepareExtractionAttachments(messages: ChatMessage[], endpoint: NativeChatEndpoint, replacements: Map<string, WirePart>, allowLinks = false) {
  return prepareAttachments(messages, replacements, ({ url, filename, mediaType }) => {
    if (allowLinks && /^https?:\/\//i.test(url)) {
      if (endpoint === '/v1/messages') return { type: 'document', title: filename, source: { type: 'url', url } };
      if (endpoint === '/v1/responses') return { type: 'input_file', filename, file_url: url };
      return { type: 'file', file: { filename, file_data: url } };
    }
    const prefix = `data:${mediaType};base64,`;
    if (!url.startsWith(prefix) || url.length === prefix.length) throw new GatewayError('Extraction requires inline attachments.');
    if (endpoint === '/v1/messages') return { type: 'document', title: filename,
      source: { type: 'base64', media_type: mediaType, data: url.slice(prefix.length) } };
    if (endpoint === '/v1/responses') return { type: 'input_file', filename, file_data: url };
    return { type: 'file', file: { filename, file_data: url } };
  });
}

function prepareAttachments(messages: ChatMessage[], replacements: Map<string, WirePart>, encode: (file: FilePart) => WirePart) {
  return messages.map(message => message.role !== 'user' ? message : { ...message, parts: message.parts.map(part => {
    if (part.type !== 'file') return part;
    const marker = `streaik-attachment:${crypto.randomUUID()}`;
    replacements.set(marker, encode(part));
    return { type: 'text' as const, text: marker };
  }) });
}
