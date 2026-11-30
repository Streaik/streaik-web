import type { ChatMessage } from '@streaik/gateway';
import { httpLink } from './chatAttachments.ts';
import { base64, csvResourceDataUrl, csvResources, filename, mime, record, resourceBlock, resourceName, toolResult, urlFilename, utf8Base64 } from './toolResources.ts';

type Preview = 'image' | 'video';
type FileCandidate = {
  id: string;
  url: string;
  origin?: string;
  name?: string;
  mediaType: string;
  preview?: Preview;
  reference?: boolean;
  resource?: { uri: string; rank: number };
};
export type OutputAttachment = Omit<FileCandidate, 'resource'> & { name: string };

const rasterImages = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/x-icon']);
const extensions: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'audio/mpeg': 'mp3', 'video/quicktime': 'mov',
  'application/msword': 'doc', 'application/vnd.ms-excel': 'xls', 'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt', 'text/markdown': 'md', 'application/octet-stream': 'bin',
};

function previewKind(type: string): Preview | undefined {
  return rasterImages.has(type) ? 'image' : type.startsWith('video/') ? 'video' : undefined;
}

function urlFile(id: string, value: unknown, type: unknown, name?: unknown, reference = false): FileCandidate | undefined {
  if (typeof value !== 'string') return;
  let mediaType = mime(type) ?? 'application/octet-stream';
  if (!reference && /^data:/i.test(value)) {
    const comma = value.indexOf(',');
    if (comma < 5 || comma > 256) return;
    const header = value.slice(5, comma);
    const dataType = mime(header) ?? 'text/plain';
    const encoded = /;base64$/i.test(header);
    if (encoded && comma < value.length - 1 && !base64(value.slice(comma + 1))) return;
    if (mediaType === 'application/octet-stream') mediaType = dataType;
    return { id, url: value, name: filename(name), mediaType, preview: mediaType === dataType ? previewKind(mediaType) : undefined };
  }
  const url = httpLink(value);
  if (url) return { id, url: url.href, origin: url.origin, name: filename(name) ?? urlFilename(url.href), mediaType,
    reference, preview: reference ? undefined : previewKind(mediaType) };
}

function embeddedFile(id: string, data: unknown, type: unknown, name?: unknown, allowEmpty = false): FileCandidate | undefined {
  if (typeof data !== 'string' || !(base64(data) || allowEmpty && data === '')) return;
  const mediaType = mime(type) ?? 'application/octet-stream';
  return { id, url: `data:${mediaType};base64,${data}`, name: filename(name), mediaType, preview: previewKind(mediaType) };
}

function withResource(file: FileCandidate | undefined, uri: string, rank: number): FileCandidate[] {
  return file ? [{ ...file, resource: { uri, rank } }] : [];
}

function toolFiles(id: string, value: unknown, includeTextResources: boolean): FileCandidate[] {
  const result = toolResult(value);
  if (!result || result.isError === true || result.is_error === true) return [];
  const read = !Array.isArray(result.content);
  const blocks = read ? result.contents : result.content;
  if (!Array.isArray(blocks)) return [];
  const structured = record(result.structuredContent);
  const csv = new Map(csvResources(result).flatMap(resource => resource.indices.map(index => [index, resource] as const)));
  return blocks.flatMap((value, index) => {
    const block = record(value);
    if (!block) return [];
    const key = `${id}:${index}`;
    const table = csv.get(index);
    if (table) return index === table.indices[0] ? withResource(
      { id: key, url: csvResourceDataUrl(table), mediaType: table.mediaType, name: table.name, preview: previewKind(table.mediaType) },
      table.uri, table.blob === undefined ? 1 : 2) : [];
    const resource = resourceBlock(block, read);
    if (resource && typeof resource.uri === 'string') {
      const name = resourceName(resource, block, structured);
      const blob = embeddedFile(key, resource.blob, resource.mimeType, name, true);
      if (blob) return withResource(blob, resource.uri, 2);
      if (typeof resource.text !== 'string') return withResource(urlFile(key, resource.uri, resource.mimeType, name, true), resource.uri, 0);
      return includeTextResources ? withResource(
        embeddedFile(key, utf8Base64(resource.text), mime(resource.mimeType) ?? 'text/plain', name, true), resource.uri, 1) : [];
    }
    if (block.type === 'resource_link' && typeof block.uri === 'string') {
      return withResource(urlFile(key, block.uri, block.mimeType, block.name, true), block.uri, 0);
    }
    const file = block.type === 'image' || block.type === 'audio' ? embeddedFile(key, block.data, block.mimeType, block.name ?? block.filename) : undefined;
    return file ? [file] : [];
  });
}

// Messages are immutable SDK snapshots. Don't revalidate large files in older replies on every streamed text delta.
const filesByMessage = new WeakMap<ChatMessage, FileCandidate[]>();
const libraryFilesByMessage = new WeakMap<ChatMessage, FileCandidate[]>();
function messageFiles(message: ChatMessage, includeTextResources: boolean) {
  const cache = includeTextResources ? libraryFilesByMessage : filesByMessage;
  const cached = cache.get(message);
  if (cached) return cached;
  const files = message.parts.flatMap((part, index) => {
    const id = `${message.id}:${index}`;
    if (part.type === 'file') {
      const file = urlFile(id, part.url, part.mediaType, part.filename ?? part.providerMetadata?.streaik?.attachmentName);
      return file ? [file] : [];
    }
    if ('toolCallId' in part && part.state === 'output-available' && !part.preliminary) {
      return toolFiles(id, part.output, includeTextResources);
    }
    return [];
  });
  cache.set(message, files);
  return files;
}

function namedFile({ resource: _resource, ...file }: FileCandidate, index: number): OutputAttachment {
  const subtype = file.mediaType.split('/')[1];
  const ext = extensions[file.mediaType] ?? (/^[a-z0-9]{1,8}$/.test(subtype) ? subtype : 'bin');
  return { ...file, name: file.name ?? `${file.preview ?? 'attachment'}-${index + 1}.${ext}` };
}

export function inputFileAttachments(message: ChatMessage) {
  return messageFiles(message, false).map(namedFile);
}

/** A turn can span several assistant messages if a tool continuation starts a new response ID. */
export function outputAttachmentsByReply(messages: readonly ChatMessage[], includeTextResources = false) {
  const replies = new Map<string, OutputAttachment[]>();
  let files: FileCandidate[] = [];
  const positions = new Map<string, number>();
  messages.forEach((message, index) => {
    if (message.role !== 'assistant') return;
    for (const file of messageFiles(message, includeTextResources)) {
      const uri = file.resource?.uri;
      const position = uri ? positions.get(uri) : undefined;
      if (position === undefined) {
        if (uri) positions.set(uri, files.length);
        files.push(file);
      } else {
        const existing = files[position];
        const preferred = file.resource!.rank > existing.resource!.rank ? file : existing;
        files[position] = { ...preferred, id: existing.id, name: preferred.name ?? existing.name ?? file.name };
      }
    }
    if (messages[index + 1]?.role === 'assistant' || !files.length) return;
    replies.set(message.id, files.map(namedFile));
    files = [];
    positions.clear();
  });
  return replies;
}
