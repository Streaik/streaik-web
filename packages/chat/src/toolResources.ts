export function record(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function mime(value: unknown) {
  if (typeof value !== 'string') return;
  const type = value.split(';', 1)[0].trim().toLowerCase();
  if (/^[\w.+-]+\/[\w.+-]+$/.test(type)) return type;
}

export function filename(value: unknown) {
  if (typeof value !== 'string') return;
  const name = value.split(/[/\\]/).at(-1)?.replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, '').trim().replace(/\.+$/, '').slice(0, 180);
  return name || undefined;
}

export function urlFilename(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'urn:' || url.protocol === 'data:') return;
    return filename(decodeURIComponent(url.pathname.split('/').at(-1) ?? ''));
  } catch { return; }
}

export function base64(value: string) {
  return value.length % 4 !== 1 && /^[A-Za-z0-9+/]+={0,2}$/.test(value) && (!value.endsWith('=') || value.length % 4 === 0);
}

function parse(value: unknown) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value) as unknown; } catch { return; }
}

/** Native tool envelopes can wrap the same MCP result that client tools return directly. */
export function toolResult(value: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(value) && value.some(item => resourceBlock(item))) return { content: value };
  const result = record(value);
  if (result?.type === 'mcp_call' || result?.type === 'call' && typeof result.serverLabel === 'string') {
    const { output, ...metadata } = result;
    const embedded = parse(output);
    const inner: Record<string, unknown> | undefined = record(embedded) ?? (Array.isArray(embedded) ? { content: embedded } : undefined);
    if (inner && (Array.isArray(inner.content) || Array.isArray(inner.contents))) {
      return { ...metadata, ...inner, ...(metadata.error != null && { isError: true }) };
    }
  }
  return result;
}

export function resourceBlock(value: unknown, read = false) {
  const block = record(value);
  const resource = read ? block : block?.type === 'resource' ? record(block.resource) : undefined;
  return typeof resource?.uri === 'string' ? resource : undefined;
}

export function resourceName(resource: Record<string, unknown>, block: unknown, structured?: Record<string, unknown>) {
  const wrapper = record(block);
  return filename(resource.name) ?? filename(resource.filename) ?? filename(wrapper?.name) ?? filename(wrapper?.filename)
    ?? (structured?.uri === resource.uri ? filename(structured?.filename) : undefined)
    ?? (typeof resource.uri === 'string' ? urlFilename(resource.uri) : undefined);
}

export function utf8Base64(text: string) {
  const bytes = new TextEncoder().encode(text);
  const chunks: string[] = [];
  for (let index = 0; index < bytes.length; index += 16384) {
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + 16384)));
  }
  return btoa(chunks.join(''));
}

export type CsvResource = {
  uri: string;
  name?: string;
  mediaType: string;
  text?: string;
  blob?: string;
  indices: number[];
};

export function csvResourceDataUrl(file: CsvResource) {
  return `data:${file.mediaType};base64,${file.blob ?? utf8Base64(file.text ?? '')}`;
}

/** Pair text and bytes by resource identity, never by a shared filename. */
export function csvResources(result: ReturnType<typeof toolResult>): CsvResource[] {
  if (!result || result.isError === true || result.is_error === true) return [];
  const read = !Array.isArray(result.content);
  const blocks = read ? result.contents : result.content;
  if (!Array.isArray(blocks)) return [];
  const structured = record(result.structuredContent);
  const resources = new Map<string, CsvResource & { csv?: boolean }>();
  blocks.forEach((block, index) => {
    const resource = resourceBlock(block, read);
    if (!resource || typeof resource.uri !== 'string' || !resource.uri) return;
    const text = typeof resource.text === 'string' ? resource.text : undefined;
    const blob = typeof resource.blob === 'string' && (resource.blob === '' || base64(resource.blob)) ? resource.blob : undefined;
    if (text === undefined && blob === undefined) return;
    const name = resourceName(resource, block, structured);
    const media = mime(resource.mimeType);
    const csv = media === 'text/csv' || media === 'application/csv' || media === 'text/x-csv' || media === 'application/x-csv'
      || media === 'text/comma-separated-values' || /\.csv$/i.test(name ?? '');
    const entry: CsvResource & { csv?: boolean } = resources.get(resource.uri)
      ?? { uri: resource.uri, mediaType: media ?? 'text/csv', indices: [] };
    entry.indices.push(index);
    if (name && (!entry.name || /\.csv$/i.test(name) && !/\.csv$/i.test(entry.name))) entry.name = name;
    entry.text ??= text;
    if (blob !== undefined && entry.blob === undefined) {
      entry.blob = blob;
      if (media) entry.mediaType = media;
    }
    entry.csv ||= csv;
    resources.set(entry.uri, entry);
  });
  return [...resources.values()].filter(resource => resource.csv);
}
