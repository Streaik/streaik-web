import { createParser } from 'eventsource-parser';
import { asRecord } from './directMetrics.ts';
import { GatewayError } from './index.ts';
import type { ChatMessage, NativeChatEndpoint } from './index.ts';

type Item = Record<string, unknown>;
export type AsyncDialect = 'responses' | 'messages';
export type NativeAsyncTurn = { id: string; stop?: string; items: Item[] };
export type NativeAsyncReplay = { model: string; dialect: AsyncDialect; items: Item[]; agent?: string };
export const nativeAsyncKey = 'streaikNativeAsyncTurn';
export const nativeAsyncReplayKey = 'streaikNativeAsyncReplay';
export const asyncWaitSeconds = 600;
const handle = 'task_handle';

export function asyncDialect(endpoint: string | undefined, model: string | undefined): AsyncDialect | undefined {
  if (endpoint === '/v1/responses' && model?.startsWith('openai/')) return 'responses';
  if (endpoint === '/v1/messages' && model?.startsWith('anthropic/') && model !== 'anthropic/agent' && !model.startsWith('anthropic/agent/')) return 'messages';
}

export const asyncWaitName = (dialect: AsyncDialect) => dialect === 'messages' ? 'wait' : 'wait_for_tasks';
export const waitInputSchema = { type: 'object' as const, properties: { task_handles: { type: 'array' as const, items: { type: 'string' as const } } },
  required: ['task_handles'], additionalProperties: false };

export function withAsyncTaskHandle(parameters: unknown) {
  const schema = asRecord(parameters);
  const properties = asRecord(schema?.properties) ?? {};
  const required = Array.isArray(schema?.required) ? schema.required : [];
  if (schema?.type !== 'object' || Object.hasOwn(properties, handle) || required.includes(handle))
    throw new GatewayError('An async tool needs an object schema without a reserved task_handle field.');
  return { ...schema, properties: { ...properties, [handle]: {
    type: 'string', description: 'Choose a fresh task handle, never reused in this conversation.',
  } }, required: [...required, handle] };
}

export function configureNativeAsync(body: RequestInit['body'], definitions: readonly unknown[], dialect: AsyncDialect) {
  if (typeof body !== 'string') return body;
  const request = JSON.parse(body);
  const tools = Array.isArray(request.tools) ? request.tools : [];
  const waitName = asyncWaitName(dialect);
  if (tools.filter((tool: Item) => tool.name === waitName).length !== 1)
    throw new GatewayError('The async Wait name conflicts with a configured tool.');
  const names = new Set(definitions.map(asRecord).filter(entry => entry?.async === true &&
    (!Array.isArray(entry.allowed_callers) || !entry.allowed_callers.includes('programmatic'))).map(entry => entry?.name));
  const convert = (raw: Item): Item => {
    if (dialect === 'messages') return raw.name === waitName
      ? { type: 'wait_20261101', name: 'wait', max_wait_seconds: asyncWaitSeconds } : raw;
    if (raw.type === 'namespace' && Array.isArray(raw.tools)) return { ...raw, tools: raw.tools.map(convert) };
    if (raw.type !== 'function' || !names.has(raw.name)) return raw;
    return { ...raw, async: true, parameters: withAsyncTaskHandle(raw.parameters) };
  };
  const configured = tools.map(convert);
  if (dialect === 'responses') {
    request.store = false;
    delete request.previous_response_id;
    delete request.conversation;
    request.include = [...new Set([...(Array.isArray(request.include) ? request.include : []), 'reasoning.encrypted_content'])];
  }
  return JSON.stringify({ ...request, tools: configured });
}

export function captureNativeAsync(dialect: AsyncDialect) {
  const id = crypto.randomUUID();
  let captured: NativeAsyncTurn | undefined;
  let stop: string | undefined;
  const blocks = new Map<number, Item>();
  const argumentsByIndex = new Map<number, string>();
  return {
    value: () => captured,
    tap(response: Response) {
      if (!response.ok || !response.body) return response;
      const decoder = new TextDecoder();
      const parser = createParser({ onEvent(event) {
        let frame: Item | undefined;
        try { frame = asRecord(JSON.parse(event.data)); } catch { return; }
        if (!frame) return;
        if (dialect === 'responses') {
          const items = asRecord(frame.response)?.output;
          if (frame.type === 'response.completed' && Array.isArray(items)) captured = { id, items: items.map(asRecord).filter((item): item is Item => !!item) };
          return;
        }
        const index = frame.index;
        const delta = asRecord(frame.delta);
        if (frame.type === 'message_delta' && typeof delta?.stop_reason === 'string') stop = delta.stop_reason;
        if (frame.type === 'message_stop') captured = { id, stop, items: [...blocks].sort(([a], [b]) => a - b).map(([, value]) => value) };
        if (typeof index !== 'number') return;
        const block = asRecord(frame.content_block);
        if (frame.type === 'content_block_start' && block) blocks.set(index, { ...block });
        const current = blocks.get(index);
        if (!current) return;
        if (frame.type === 'content_block_delta' && delta) {
          const field = delta.type === 'text_delta' ? 'text' : delta.type === 'thinking_delta' ? 'thinking' : delta.type === 'signature_delta' ? 'signature' : undefined;
          if (field && typeof delta[field] === 'string') current[field] = String(current[field] ?? '') + delta[field];
          if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string')
            argumentsByIndex.set(index, (argumentsByIndex.get(index) ?? '') + delta.partial_json);
        }
        if (frame.type === 'content_block_stop' && argumentsByIndex.has(index)) {
          try { current.input = JSON.parse(argumentsByIndex.get(index)!); }
          catch { throw new GatewayError('Invalid async tool arguments.'); }
        }
      } });
      return new Response(response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) { parser.feed(decoder.decode(chunk, { stream: true })); controller.enqueue(chunk); },
        flush() { parser.feed(decoder.decode()); },
      })), { status: response.status, statusText: response.statusText, headers: response.headers });
    },
  };
}

export function prepareNativeAsyncReplay(messages: ChatMessage[], endpoint: NativeChatEndpoint, model: string) {
  const dialect = asyncDialect(endpoint, model);
  const replacements = new Map<string, Item[]>();
  const prepared: ChatMessage[] = messages.map(message => {
    const raw = asRecord(message.metadata?.[nativeAsyncReplayKey]);
    if (!dialect || message.role !== 'assistant' || raw?.agent !== undefined || raw?.model !== model || raw.dialect !== dialect || !Array.isArray(raw.items)) return message;
    const items = raw.items.map(asRecord).filter((item): item is Item => !!item);
    if (!items.length) return message;
    const marker = `streaik-async:${crypto.randomUUID()}`;
    replacements.set(marker, items);
    return { ...message, parts: [{ type: 'text', text: marker }] };
  });
  return {
    messages: prepared,
    body(body: RequestInit['body']) {
      if (typeof body !== 'string' || replacements.size === 0) return body;
      const request = JSON.parse(body);
      const key = dialect === 'responses' ? 'input' : 'messages';
      if (!Array.isArray(request[key])) throw new GatewayError('Unable to replay async tool history.');
      const seen = new Set<string>();
      request[key] = request[key].flatMap((value: Item) => {
        if (value.role !== 'assistant') return [value];
        const replace = (text: unknown) => {
          if (typeof text !== 'string' || !replacements.has(text) || seen.has(text)) return;
          seen.add(text);
          return replacements.get(text)!;
        };
        if (typeof value.content === 'string') return replace(value.content) ?? [value];
        if (!Array.isArray(value.content)) return [value];
        // The Messages SDK coalesces adjacent assistant entries before sending them.
        // A marker can expand into several alternating assistant and result messages.
        const output: Item[] = [];
        let blocks: unknown[] = [];
        const flush = () => { if (blocks.length) output.push({ ...value, content: blocks }); blocks = []; };
        for (const block of value.content) {
          const native = replace(asRecord(block)?.text);
          if (native) { flush(); output.push(...native); }
          else blocks.push(block);
        }
        flush();
        return output;
      });
      if (seen.size !== replacements.size) throw new GatewayError('Unable to replay async tool history.');
      return JSON.stringify(request);
    },
  };
}
