import type { InferUIMessageChunk, JSONValue } from 'ai';
import { asRecord } from './directMetrics.ts';
import type { ChatMessage, NativeChatEndpoint } from './index.ts';

type Chunk = InferUIMessageChunk<ChatMessage>;
type Link = Extract<Chunk, { type: 'source-url' }>;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

// Only inspect protocol citation fields, never links in tool input/output or inline Markdown.
export function nativeSources(endpoint: NativeChatEndpoint) {
  const pending = new Map<string, Link>();
  const sent = new Set<string>();
  const documents = new Map<string, unknown>();
  function add(value: unknown) {
    const raw = asRecord(value);
    if (!raw) return;
    const citation = asRecord(raw.url_citation) ?? raw;
    const url = citation.url ?? (citation.type === 'search_result_location' ? citation.source : undefined);
    if (typeof url !== 'string') {
      documents.set(JSON.stringify(raw), raw);
      return;
    }
    if (sent.has(url) || pending.get(url)?.title || !/^https?:\/\//i.test(url)) return;
    const title = citation.title ?? citation.name ?? citation.document_title;
    pending.set(url, { type: 'source-url', sourceId: url, url, title: typeof title === 'string' ? title : undefined,
      providerMetadata: { native: { raw: raw as JSONValue } } });
  }
  function output(item: unknown) {
    const message = asRecord(item);
    if (message?.type === 'message' && message.role !== 'user')
      for (const part of list(message.content)) list(asRecord(part)?.annotations).forEach(add);
  }
  function block(value: unknown) {
    const part = asRecord(value);
    if (part?.type === 'text') list(part.citations).forEach(add);
  }
  function observe(value: unknown) {
    const frame = asRecord(value);
    if (!frame) return;
    if (endpoint === '/v1/responses') {
      if (frame.type === 'response.output_text.annotation.added') add(frame.annotation);
      list(asRecord(frame.part)?.annotations).forEach(add);
      output(frame.item);
      list((asRecord(frame.response) ?? frame).output).forEach(output);
    } else if (endpoint === '/v1/chat/completions') {
      const choice = list(frame.choices).map(asRecord).find(c => c && (c.index === 0 || c.index === undefined));
      list(asRecord(choice?.delta)?.annotations).forEach(add);
      list(asRecord(choice?.message)?.annotations).forEach(add);
    } else {
      block(frame.content_block);
      list((asRecord(frame.message) ?? frame).content).forEach(block);
      const delta = asRecord(frame.delta);
      if (delta?.type === 'citations_delta') add(delta.citation);
    }
  }
  // SDK adapters emit some (but not all) citations. Drain raw-only events before
  // finish, coalescing SDK sources and repeated native snapshots in wire order.
  const stream = new TransformStream<Chunk, Chunk>({ transform(chunk, controller) {
    if (chunk.type === 'start' || chunk.type === 'start-step') { controller.enqueue(chunk); return; }
    if (chunk.type === 'source-url' && pending.has(chunk.url)) {
      const link = pending.get(chunk.url)!;
      pending.set(chunk.url, { ...chunk, title: chunk.title || link.title,
        providerMetadata: { ...chunk.providerMetadata, ...link.providerMetadata } });
    }
    for (const link of pending.values()) { controller.enqueue(link); sent.add(link.url); }
    pending.clear();
    if (chunk.type === 'source-url') {
      if (sent.has(chunk.url)) return;
      sent.add(chunk.url);
    }
    if (chunk.type === 'finish' && documents.size) {
      const metadata = chunk.messageMetadata;
      controller.enqueue({ ...chunk, messageMetadata: { ...metadata, providerMetadata: { ...metadata?.providerMetadata,
        native: { citations: [...documents.values()] } } } });
    } else controller.enqueue(chunk);
  } });
  return { observe, stream };
}
