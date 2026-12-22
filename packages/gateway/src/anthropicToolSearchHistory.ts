import type { InferUIMessageChunk } from 'ai';
import { createParser } from 'eventsource-parser';
import { asRecord } from './directMetrics.ts';
import { hostedActivityEvent } from './hostedActivity.ts';
import type { ChatMessage } from './index.ts';
import { codeCall, codeResult, programCall } from './anthropicProgramHistory.ts';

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

/** Keep provider-owned search/code events out of the SDK's client execution path. */
export function anthropicToolSearchCapture(model: string, previous: ChatMessage[] = []) {
  const pending: { chunk: Chunk; afterText: number }[] = [];
  const completion: Chunk[] = [];
  const programCalls = new Map<string, Block>();
  const parents = new Set(previous.flatMap(message => message.parts.flatMap(part => {
    const step = part.type === 'reasoning' ? asRecord(part.providerMetadata?.anthropic?.nativeMessagesStep) : undefined;
    return step?.model === model && Array.isArray(step.content) ? step.content.map(asRecord)
      .flatMap(block => block && codeCall(block) && typeof block.id === 'string' ? [block.id] : []) : [];
  })));
  const started = new Set<string>();
  const calls = new Set<string>();
  const results = new Set<string>();
  return {
    tap(response: Response) {
      if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      const active = new Map<number, { block: Block; input: string }>();
      const blocks = new Map<number, { block: Block; input: string }>();
      let id: unknown;
      let stopReason: unknown;
      let container: unknown;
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
            if (frame?.type === 'message_start') {
              const message = asRecord(frame.message);
              id = message?.id;
              container = message?.container;
              blocks.clear();
              stopReason = undefined;
            } else if (frame?.type === 'message_delta') {
              const delta = asRecord(frame.delta);
              stopReason = delta?.stop_reason ?? stopReason;
              container = delta?.container ?? container;
            } else if (frame?.type === 'message_stop' && typeof id === 'string') {
              const content = [...blocks].sort(([a], [b]) => a - b).map(([, entry]) => entry.block);
              const replayable = content.some(block => codeCall(block) || programCall(block)
                || codeResult(block) && typeof block.tool_use_id === 'string' && parents.has(block.tool_use_id));
              if (replayable) {
                const replayId = `${id}/anthropic-messages`;
                completion.push({ type: 'reasoning-start', id: replayId }, { type: 'reasoning-end', id: replayId,
                  providerMetadata: { anthropic: { nativeMessagesStep: { model, id, stopReason, container, content } } } as
                    NonNullable<Extract<Chunk, { type: 'reasoning-end' }>['providerMetadata']> });
              }
            }
            const index = frame?.index;
            if (typeof index === 'number' && frame) {
              if (frame.type === 'content_block_start') {
                const block = asRecord(frame.content_block);
                if (block?.type === 'text') text.add(index);
                if (block) blocks.set(index, { block, input: '' });
                if (block && (isSearch(block) || isResult(block) || codeCall(block) || codeResult(block))) {
                  active.set(index, blocks.get(index)!);
                  if ((isSearch(block) || codeCall(block)) && typeof block.id === 'string' && typeof block.name === 'string' && !started.has(block.id)) {
                    started.add(block.id);
                    push({ type: 'tool-input-start', toolName: codeCall(block) ? 'code_execution' : block.name,
                      toolCallId: block.id, dynamic: true, providerExecuted: true });
                  }
                  return;
                }
              }
              if (frame.type === 'content_block_stop' && text.delete(index)) afterText++;
              const current = blocks.get(index);
              if (current && frame.type === 'content_block_delta') {
                const delta = asRecord(frame.delta);
                if (typeof delta?.partial_json === 'string') current.input += delta.partial_json;
                for (const field of ['text', 'thinking', 'signature'] as const)
                  if (typeof delta?.[field] === 'string') current.block[field] = `${current.block[field] ?? ''}${delta[field]}`;
                if (delta?.citation) current.block.citations = [...(Array.isArray(current.block.citations) ? current.block.citations : []), delta.citation];
              }
              if (current && frame.type === 'content_block_stop') {
                if (current.input) {
                  try { current.block.input = JSON.parse(current.input); } catch { /* SDK handles malformed client tool input. */ }
                }
                if (programCall(current.block) && typeof current.block.id === 'string') programCalls.set(current.block.id, current.block);
              }
              const entry = active.get(index);
              if (entry) {
                if (frame.type === 'content_block_stop') {
                  active.delete(index);
                  const block = entry.block;
                  if ((isSearch(block) || codeCall(block)) && typeof block.id === 'string' && typeof block.name === 'string' && !calls.has(block.id)) {
                    calls.add(block.id);
                    if (codeCall(block)) parents.add(block.id);
                    // Keep the existing code-execution card name and distinguish subtools in its input.
                    const input = codeCall(block) && block.name !== 'code_execution' ? { type: block.name, ...asRecord(block.input) } : block.input ?? {};
                    push({ type: 'tool-input-available', toolName: codeCall(block) ? 'code_execution' : block.name, toolCallId: block.id, input,
                      dynamic: true, providerExecuted: true, providerMetadata: metadata(model, block) });
                  } else if ((isResult(block) && calls.has(String(block.tool_use_id)) || codeResult(block))
                    && typeof block.tool_use_id === 'string' && !results.has(block.tool_use_id)) {
                    results.add(block.tool_use_id);
                    const toolCallId = calls.has(block.tool_use_id) ? block.tool_use_id : `${String(id)}/${index}`;
                    if (!calls.has(block.tool_use_id)) push({ type: 'tool-input-available', toolCallId, toolName: 'code_execution',
                      input: {}, dynamic: true, providerExecuted: true });
                    push({ type: 'tool-output-available', toolCallId,
                      output: codeResult(block) && block.type !== 'code_execution_tool_result' ? block.content : block,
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
        if (chunk.type === 'tool-input-available' && programCalls.has(chunk.toolCallId)) {
          controller.enqueue({ ...chunk, providerExecuted: false, providerMetadata: { ...chunk.providerMetadata,
            ...metadata(model, programCalls.get(chunk.toolCallId)!) } });
          return;
        }
        if (chunk.type === 'finish-step' || chunk.type === 'finish') while (completion.length) controller.enqueue(completion.shift()!);
        controller.enqueue(chunk);
        if (chunk.type === 'text-end') { texts++; drain(); }
      } }));
    },
  };
}
