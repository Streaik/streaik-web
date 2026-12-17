import type { ChatMessage } from '@streaik/gateway';
import type { ToolOutputPreferences } from './chatPreferences.ts';
import type { MarkdownPreview } from './markdownPreview.ts';
import { csvResources, markdownResources, record, resourceBlock, toolResult } from './toolResources.ts';
import type { CsvResource } from './toolResources.ts';

type Category = keyof ToolOutputPreferences;
const omitted: Record<Category, string> = {
  text: 'Text content omitted by user settings.',
  links: 'Link content omitted by user settings.',
  images: 'Image content omitted by user settings.',
  audio: 'Audio content omitted by user settings.',
  video: 'Video content omitted by user settings.',
  documents: 'Document content omitted by user settings.',
};

const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
export const maxMcpImagePreviews = 4;

export function mcpImagePreview(mimeType: unknown, data: unknown): string | undefined {
  if (typeof mimeType === 'string' && imageTypes.includes(mimeType) && typeof data === 'string' &&
      data.length <= 7_000_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    return `data:${mimeType};base64,${data}`;
  }
}

function resourceContent(value: unknown) {
  const item = record(value);
  return item && typeof item.uri === 'string' && (typeof item.text === 'string' || typeof item.blob === 'string') ? item : undefined;
}

type ToolResultDisplay = {
  structured?: Record<string, unknown>;
  text?: string[];
  images?: string[];
  csv?: CsvResource[];
  markdown?: MarkdownPreview[];
  output?: unknown;
  isError?: boolean;
};

/** Project an MCP result for display only. Unsupported content and metadata remain inspectable in Output. */
export function describeToolOutput(value: unknown): ToolResultDisplay {
  const result = toolResult(value);
  if (!result) return { output: value };
  const key = Array.isArray(result.content) ? 'content' : Array.isArray(result.contents) &&
    result.contents.some(resourceContent) ? 'contents' : undefined;
  if (!key) return { output: value };

  const isError = result.isError === true || result.is_error === true;
  const structured = key === 'content' ? record(result.structuredContent) : undefined;
  const csv = csvResources(result);
  const markdown = markdownResources(result, key);
  const csvIndexes = new Set(csv.flatMap(file => file.indices));
  const text: string[] = [], images: string[] = [], unhandled: unknown[] = [];
  for (const [index, value] of (result[key] as unknown[]).entries()) {
    const block = record(value);
    if (!block) { unhandled.push(value); continue; }
    const resource = key === 'contents' ? resourceContent(block) : block.type === 'resource' ? resourceContent(block.resource) : undefined;
    if (resource) {
      const { text: body, blob, ...metadata } = resource;
      const preview = !isError && images.length < maxMcpImagePreviews && mcpImagePreview(resource.mimeType, blob);
      if (csvIndexes.has(index)) { /* The CSV viewer owns this payload. */ }
      else if (typeof body === 'string' && blob === undefined) text.push(body);
      else if (preview && body === undefined) images.push(preview);
      else { unhandled.push(value); continue; }
      unhandled.push(key === 'contents' ? metadata : { ...block, resource: metadata });
    } else if (block.type === 'text' && typeof block.text === 'string') {
      const { type, text: body, ...metadata } = block;
      text.push(body as string);
      if (Object.keys(metadata).length) unhandled.push({ type, ...metadata });
    } else {
      const preview = block.type === 'image' && !isError && images.length < maxMcpImagePreviews && mcpImagePreview(block.mimeType, block.data);
      if (!preview) { unhandled.push(value); continue; }
      images.push(preview);
      const { type, mimeType, data: _data, ...metadata } = block;
      if (Object.keys(metadata).length) unhandled.push({ type, mimeType, ...metadata });
    }
  }

  if (!structured && !text.length && !images.length && !csv.length && !markdown.length) return { output: value, isError };
  const remainder = Object.fromEntries(Object.entries(result).filter(([field, value]) => field !== key &&
    !(field === 'structuredContent' && structured) && !(field === 'isError' && typeof value === 'boolean')));
  if (unhandled.length) remainder[key] = unhandled;
  return { structured, text, images, isError, ...(csv.length > 0 && { csv }), ...(markdown.length > 0 && { markdown }),
    ...(Object.keys(remainder).length && { output: remainder }) };
}

function textResourceKey(resource: Record<string, unknown> | undefined) {
  return typeof resource?.uri === 'string' && resource.uri
    ? JSON.stringify([resource.uri, typeof resource.mimeType === 'string' ? resource.mimeType.trim().toLowerCase() : null]) : undefined;
}

function contentCategory(value: unknown): Category | undefined {
  const block = record(value);
  if (!block) return;
  if (block.type === 'text') return 'text';
  // A link stays a link even when its MIME type describes an image or document.
  if (block.type === 'resource_link') return 'links';
  const mime = block.type === 'resource' ? record(block.resource)?.mimeType : block.mimeType;
  if (typeof mime !== 'string') return;
  const type = mime.split(';', 1)[0].trim().toLowerCase();
  if (type.startsWith('text/') || type.endsWith('+json') || type.endsWith('+xml') ||
      ['application/json', 'application/xml', 'application/javascript', 'application/x-javascript', 'application/graphql'].includes(type)) return 'text';
  if (type.startsWith('image/')) return 'images';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('application/')) return 'documents';
}

export function withoutToolResultMetadata(value: unknown): unknown {
  const result = record(value);
  if (!result || !Object.hasOwn(result, '_meta')) return value;
  const { _meta, ...output } = result;
  return output;
}

/** Filter client tool results on the outbound copy, not the approved or saved transcript. */
export function filterToolOutputContent(messages: ChatMessage[], settings?: ToolOutputPreferences): ChatMessage[] {
  return messages.map(message => {
    if (message.role !== 'assistant') return message;
    let changed = false;
    const parts = message.parts.map(part => {
      // Some native routes omit providerExecuted for client calls instead of setting it to false.
      if (!('toolCallId' in part) || part.providerExecuted || part.state !== 'output-available') return part;
      const output = record(withoutToolResultMetadata(part.output));
      if (!output) return part;
      const withOutput = (value: unknown) => {
        if (value === part.output) return part;
        changed = true;
        return { ...part, output: value };
      };
      if (!settings) return withOutput(output);
      const key = Array.isArray(output.content) ? 'content' : Array.isArray(output.contents) ? 'contents' : undefined;
      if (!key) return withOutput(output);
      const blocks = output[key] as unknown[];
      const resource = (block: unknown) => resourceBlock(block, key === 'contents');
      const textResources = new Set(blocks.flatMap(block => {
        const item = resource(block);
        const id = textResourceKey(item);
        return id && typeof item?.text === 'string' && item.blob === undefined ? [id] : [];
      }));
      let filtered = false;
      const content = blocks.flatMap(block => {
        const item = resource(block);
        const id = textResourceKey(item);
        if (id && textResources.has(id) && typeof item?.blob === 'string' && item.text === undefined) {
          filtered = true;
          return [];
        }
        if (key !== 'content') return [block]; // Keep resource-read preference behavior unchanged.
        const category = contentCategory(block);
        if (!category || settings[category]) return [block];
        filtered = true;
        return [{ type: 'text', text: omitted[category] }];
      });
      return withOutput(filtered ? { ...output, [key]: content } : output);
    });
    return changed ? { ...message, parts } : message;
  });
}
