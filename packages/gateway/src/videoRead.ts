import { asRecord } from './directMetrics.ts';
import type { ChatMessage } from './index.ts';

type Part = ChatMessage['parts'][number];
type Item = Record<string, unknown>;
type Mode = 'server' | 'client';

export const videoCallName = (name: unknown): name is 'video_metadata_call' | 'video_read_call' =>
  name === 'video_metadata_call' || name === 'video_read_call';
export const videoItem = (item?: Item) => videoCallName(item?.type) || item?.type === 'video_metadata_call_output' || item?.type === 'video_read_call_output';
export const nativeVideoReceipt = (item?: Item) => item?.type === 'mcp_call' && item.name === 'upload_video' && item.server_label === 'streaik' &&
  typeof item.id === 'string' && item.id.startsWith('mcp_streaik_video_');
export const videoReceipt = (part: Part) => part.type === 'dynamic-tool' && part.toolName === 'upload_video' && part.providerExecuted === true &&
  part.toolCallId.startsWith('mcp_streaik_video_');

export function videoReadMode(options: unknown): Mode | undefined {
  const tools = asRecord(options)?.tools;
  const video = Array.isArray(tools) ? tools.map(asRecord).filter(tool => tool?.type === 'video_read') : [];
  const execution = video.length === 1 ? video[0]?.execution : undefined;
  return execution === 'server' || execution === 'client' ? execution : undefined;
}

export function clientVideoCall(value: unknown, id: string): value is Item & { video_id: string } {
  const item = asRecord(value);
  return !!item && videoCallName(item.type) && item.call_id === id && typeof item.id === 'string' && item.id.length > 0 &&
    typeof item.video_id === 'string' && item.video_id.length > 0 && item.file_id == null &&
    (item.execution === 'client' || item.type === 'video_read_call' && item.execution == null) &&
    (item.type === 'video_metadata_call' || item.status === 'completed');
}

export function videoOutput(call: Item, output: unknown) {
  return { type: `${String(call.type)}_output`, execution: 'client', call_id: call.call_id,
    ...(call.type === 'video_read_call' && { status: 'completed' }), output };
}

const isLocalVideo = (part: Part): part is Extract<Part, { type: 'file' }> =>
  part.type === 'file' && part.mediaType.startsWith('video/') && /^data:video\/[^;,]+;base64,/iu.test(part.url);
const digests = new WeakMap<Part, Promise<string>>();
function digest(part: Extract<Part, { type: 'file' }>) {
  let value = digests.get(part);
  if (!value) {
    value = fetch(part.url).then(response => response.arrayBuffer()).then(bytes => crypto.subtle.digest('SHA-256', bytes))
      .then(bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join(''));
    digests.set(part, value);
  }
  return value;
}

export async function localVideoSource(messages: readonly ChatMessage[], videoId: string, signal: AbortSignal) {
  for (const message of messages) if (message.role === 'user') {
    for (const part of message.parts) if (isLocalVideo(part)) {
      signal.throwIfAborted();
      if (`video_${await digest(part)}` === videoId) return (await fetch(part.url, { signal })).blob();
    }
  }
}

function savedVideoIds(messages: readonly ChatMessage[]) {
  const ids = new Map<string, string>();
  for (const message of messages) if (message.role === 'assistant') {
    for (const part of message.parts) if (videoReceipt(part) && 'output' in part && part.state === 'output-available') {
      const hash = asRecord(part.input)?.sha256;
      const reference = asRecord(asRecord(part.output)?.structuredContent);
      if (typeof hash === 'string' && /^[\da-f]{64}$/u.test(hash) && reference?.type === 'input_video_reference' &&
          reference.execution === 'server' && typeof reference.file_id === 'string' && /^file-[\w-]+$/u.test(reference.file_id)) ids.set(hash, reference.file_id);
    }
  }
  return ids;
}

export async function prepareVideoAttachments(messages: ChatMessage[], mode: Mode | undefined, native: boolean) {
  const replacements = new Map<string, Item>();
  if (!mode) return { messages, replacements };
  const ids = savedVideoIds(messages);
  const prepared = await Promise.all(messages.map(async message => {
    if (message.role !== 'user') return { ...message, parts: message.parts.filter(part => !videoReceipt(part)) };
    return { ...message, parts: await Promise.all(message.parts.map(async (part): Promise<Part> => {
      if (!isLocalVideo(part)) return part;
      const hash = mode === 'client' || ids.size ? await digest(part) : undefined;
      const serverId = mode === 'server' && hash ? ids.get(hash) : undefined;
      const clientId = mode === 'client' ? `video_${hash}` : undefined;
      if (!native) return serverId || clientId ? { ...part, url: '', providerReference: { openai: serverId ?? clientId } } as Part : part;
      const marker = `streaik-video:${crypto.randomUUID()}`;
      replacements.set(marker, serverId || clientId ? { type: 'input_video_reference', execution: mode,
        ...(serverId ? { file_id: serverId } : { video_id: clientId }) } :
        { type: 'input_file', filename: part.filename ?? 'video', file_data: part.url });
      return { type: 'text', text: marker };
    })) };
  }));
  return { messages: prepared, replacements };
}

export function withVideoAttachments(value: RequestInit['body'], replacements: ReadonlyMap<string, Item>) {
  if (!replacements.size || typeof value !== 'string') return value;
  const body = JSON.parse(value);
  if (!Array.isArray(body.input)) return value;
  return JSON.stringify({ ...body, input: body.input.map((item: Item) => item.role === 'user' && Array.isArray(item.content) ?
    { ...item, content: item.content.map((part: Item) => part.type === 'input_text' && typeof part.text === 'string' ? replacements.get(part.text) ?? part : part) } : item) });
}
