import type { InferUIMessageChunk } from 'ai';
import { createParser } from 'eventsource-parser';
import { asRecord } from './directMetrics.ts';
import { hostedActivityEvent } from './hostedActivity.ts';
import type { ChatMessage } from './index.ts';

type Block = Record<string, unknown>;
type Chunk = InferUIMessageChunk<ChatMessage>;
type Part = ChatMessage['parts'][number];
const names = new Set(['tool_search_tool_regex', 'tool_search_tool_bm25']);
const isSearch = (block: Block | undefined) => block?.type === 'server_tool_use' && names.has(String(block.name));
const isResult = (block: Block | undefined) => block?.type === 'tool_search_tool_result';
const metadata = (model: string, block: Block) => ({ anthropic: { model, nativeBlock: block } }) as unknown as NonNullable<Extract<Chunk, { type: 'tool-output-available' }>['providerMetadata']>;

export function isAnthropicHostedSearch(part: Part) {
  return 'toolCallId' in part && part.providerExecuted === true && !part.approval &&
    isSearch(asRecord(part.callProviderMetadata?.anthropic?.nativeBlock));
}

/** The same nativeBlock metadata is emitted by the gateway's API chat adapter. */
export function prepareAnthropicToolSearchHistory(messages: ChatMessage[], model: string | undefined) {
  const blocks = new Map<string, Block[]>();
  const seen = new Set<string>();
  const prepared = messages.map(message => ({ ...message, parts: message.parts.flatMap((part): Part[] => {
    if (!('toolCallId' in part) || !isAnthropicHostedSearch(part)) return [part];
    if (!model || message.role !== 'assistant' || part.state !== 'output-available' || seen.has(part.toolCallId)) return [];
    if ((part.callProviderMetadata?.anthropic?.model ?? message.metadata?.model) !== model) return [];
    const call = asRecord(part.callProviderMetadata?.anthropic?.nativeBlock);
    const result = asRecord(part.resultProviderMetadata?.anthropic?.nativeBlock);
    if (!call || call.id !== part.toolCallId || !result || !isResult(result) || result.tool_use_id !== part.toolCallId) return [];
    seen.add(part.toolCallId);
    const marker = `streaik-messages-tool-history:${crypto.randomUUID()}`;
    blocks.set(marker, [call, result]);
    return [{ type: 'text', text: marker }];
  }) }));
  return { messages: prepared, body(value: RequestInit['body']) {
    if (typeof value !== 'string' || !blocks.size) return value;
    const request = JSON.parse(value);
    for (const message of request.messages ?? []) {
      if (message.role !== 'assistant') continue;
      const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;
      if (Array.isArray(content)) message.content = content.flatMap((block: unknown) => {
        const item = asRecord(block);
        return item?.type === 'text' && typeof item.text === 'string' ? blocks.get(item.text) ?? [block] : [block];
      });
    }
    return JSON.stringify(request);
  } };
}

/** Tap only the provider's hosted search blocks; its client tool and reasoning frames stay on the SDK path. */
export function anthropicToolSearchCapture(model: string) {
  const pending: { chunk: Chunk; afterText: number }[] = [];
  const started = new Set<string>();
  const calls = new Set<string>();
  const results = new Set<string>();
  return {
    tap(response: Response) {
      if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      const active = new Map<number, { block: Block; input: string }>();
      const text = new Set<number>();
      let afterText = 0;
      const push = (chunk: Chunk) => { pending.push({ chunk, afterText }); };
      let feed: ((text: string) => void) | undefined;
      const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        start(controller) {
          const parser = createParser({ onEvent(event) {
            if (event.event === hostedActivityEvent) return; // The opt-in hosted activity relay already consumed it.
            let frame: Block | undefined;
            try { frame = asRecord(JSON.parse(event.data)); } catch { /* Forward unknown events unchanged. */ }
            const index = frame?.index;
            if (typeof index === 'number' && frame) {
              if (frame.type === 'content_block_start') {
                const block = asRecord(frame.content_block);
                if (block?.type === 'text') text.add(index);
                if (block && (isSearch(block) || isResult(block))) {
                  active.set(index, { block, input: '' });
                  if (isSearch(block) && typeof block.id === 'string' && typeof block.name === 'string' && !started.has(block.id)) {
                    started.add(block.id);
                    push({ type: 'tool-input-start', toolName: block.name, toolCallId: block.id, dynamic: true, providerExecuted: true });
                  }
                  return;
                }
              }
              if (frame.type === 'content_block_stop' && text.delete(index)) afterText++;
              const entry = active.get(index);
              if (entry) {
                if (frame.type === 'content_block_delta') {
                  const delta = asRecord(frame.delta);
                  if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') entry.input += delta.partial_json;
                } else if (frame.type === 'content_block_stop') {
                  active.delete(index);
                  const block = entry.block;
                  if (isSearch(block) && typeof block.id === 'string' && typeof block.name === 'string' && !calls.has(block.id)) {
                    if (entry.input) {
                      try { block.input = JSON.parse(entry.input); } catch { return; }
                    }
                    calls.add(block.id);
                    push({ type: 'tool-input-available', toolName: block.name, toolCallId: block.id, input: block.input ?? {},
                      dynamic: true, providerExecuted: true, providerMetadata: metadata(model, block) });
                  } else if (isResult(block) && typeof block.tool_use_id === 'string' && calls.has(block.tool_use_id) && !results.has(block.tool_use_id)) {
                    results.add(block.tool_use_id);
                    push({ type: 'tool-output-available', toolCallId: block.tool_use_id, output: block,
                      dynamic: true, providerExecuted: true, providerMetadata: metadata(model, block) });
                  }
                }
                return;
              }
            }
            controller.enqueue(encoder.encode(`${event.event ? `event: ${event.event}\n` : ''}${event.data.split('\n').map(line => `data: ${line}\n`).join('')}\n`));
          } });
          feed = text => parser.feed(text);
        },
        transform(bytes) { feed?.(decoder.decode(bytes, { stream: true })); },
        flush() { feed?.(decoder.decode()); },
      }));
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    },
    merge(stream: ReadableStream<Chunk>) {
      let texts = 0;
      return stream.pipeThrough(new TransformStream<Chunk, Chunk>({ transform(chunk, controller) {
        if (chunk.type === 'start' || chunk.type === 'start-step') { controller.enqueue(chunk); return; }
        // Fetch can parse ahead of the SDK when multiple blocks share one SSE read.
        // Keep search blocks after any preceding text, not at the front of that batch.
        const closing = chunk.type === 'finish-step' || chunk.type === 'finish' || chunk.type === 'error' || chunk.type === 'abort';
        const drain = () => {
          while (pending[0] && (closing || pending[0].afterText <= texts)) controller.enqueue(pending.shift()!.chunk);
        };
        drain();
        controller.enqueue(chunk);
        if (chunk.type === 'text-end') { texts++; drain(); }
      } }));
    },
  };
}
