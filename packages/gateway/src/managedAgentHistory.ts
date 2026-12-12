import { createUIMessageStream } from 'ai';
import type { InferUIMessageChunk } from 'ai';
import { createParser } from 'eventsource-parser';
import { asRecord } from './directMetrics.ts';
import type { ChatMessage } from './index.ts';

const names = { openai: 'create_openai_agent_session', anthropic: 'create_managed_agent_session', moonshot: 'kimi_agent_session' } as const;
type Provider = keyof typeof names;
type Part = ChatMessage['parts'][number];
type Chunk = InferUIMessageChunk<ChatMessage>;

export function openAIManagedAgentOptions(providerMetadata: unknown): Record<string, unknown> | undefined {
  const openai = asRecord(asRecord(providerMetadata)?.openai);
  if (!openai) return;
  const options = Object.fromEntries(['agent', 'environment', 'session_reference', 'session_input', 'session_id',
    'idempotency_key', 'metadata', 'spend_control', 'prompt_cache_options']
    .filter(name => Object.hasOwn(openai, name)).map(name => [name, openai[name]]));
  if (Object.keys(options).length > 0) return options;
}

export function managedAgentProvider(model?: string, providerMetadata?: unknown): Provider | undefined {
  if (model?.startsWith('openai/')) {
    const options = openAIManagedAgentOptions(providerMetadata);
    if (/^openai\/agent\/[\w-]+$/.test(model) || options?.agent != null || options?.session_reference != null) return 'openai';
  }
  if (/^anthropic\/agent\/agent_[\w-]+\/env_[\w-]+$/.test(model ?? '')) return 'anthropic';
  if (model?.startsWith('moonshot/agent/') && model.length > 'moonshot/agent/'.length) return 'moonshot';
}

export function managedAgentOptions(provider: Provider, metadata: unknown) {
  if (provider === 'openai') return openAIManagedAgentOptions(metadata);
  return asRecord(asRecord(asRecord(metadata)?.[provider])?.[provider === 'moonshot' ? 'hosted_agents' : 'managed_agents']);
}

export function managedAgentRequestOptions(provider: Provider, options: Record<string, unknown>, vercel = false) {
  if (vercel) return { providerMetadata: { [provider]: provider === 'openai' ? options
    : provider === 'moonshot' ? { hosted_agents: options } : { managed_agents: options } } };
  if (provider === 'moonshot') return { moonshot: { hosted_agents: options } };
  return provider === 'openai' ? options : { streaik_anthropic_managed_agents: options };
}

function sessionTool(part: Part) {
  return 'toolCallId' in part && part.providerExecuted === true &&
    Object.values(names).some(name => part.type === `tool-${name}` || part.type === 'dynamic-tool' && part.toolName === name);
}

export function managedSessionReference(messages: readonly ChatMessage[], model: string, provider = managedAgentProvider(model)) {
  if (!provider) return;
  for (const message of [...messages].reverse()) {
    if (message.role !== 'assistant' || message.metadata?.model !== model) continue;
    for (const part of [...message.parts].reverse()) {
      if (!sessionTool(part) || !('state' in part) || part.state !== 'output-available') continue;
      const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5);
      const token = asRecord(part.output)?.session_reference;
      if (name === names[provider] && typeof token === 'string' && token.length > 0) return token;
    }
  }
}

export function scopeManagedHistory(messages: ChatMessage[], model: string | undefined, keepSession: boolean) {
  return messages.flatMap(message => {
    if (message.role === 'user' && model && message.metadata?.steeredModel === model) return [];
    if (message.role !== 'assistant') return [message];
    const parts = message.parts.filter(part => !sessionTool(part) && !('toolCallId' in part && part.toolMetadata?.streaikManagedAgent === true) ||
      keepSession && sessionTool(part) && model === message.metadata?.model);
    return parts.length === message.parts.length ? [message] : parts.some(part => part.type !== 'step-start') ? [{ ...message, parts }] : [];
  });
}

// The native gateway exposes provider activities as protocol extensions. They
// are not client function calls and should not be parsed or replayed by an SDK.
export function nativeManagedAgentRelay(provider: Provider, model?: string) {
  const pending: Chunk[] = [];
  const opened = new Set<string>();
  const finished = new Set<string>();
  const skippedBlocks = new Set<number>();
  let write = (chunk: Chunk) => { pending.push(chunk); };
  const activityType = provider === 'openai' ? 'streaik_openai_agent_tool' : provider === 'moonshot' ? 'streaik_moonshot_tool' : 'streaik_anthropic_tool';
  const activityKey = provider === 'openai' ? 'streaik_openai_agent_tools' : provider === 'moonshot' ? 'streaik_moonshot_tools' : 'streaik_anthropic_tools';

  function observe(item: Record<string, unknown>) {
    const { name, input, output, provider_executed } = item;
    const id = item.call_id ?? (provider === 'moonshot' ? item.tool_use_id : undefined) ?? item.id;
    if (provider_executed !== true || typeof id !== 'string' || typeof name !== 'string') return;
    const tool = { toolCallId: id, dynamic: true, providerExecuted: true } as const;
    if (!opened.has(id)) {
      opened.add(id);
      write({ type: 'tool-input-available', ...tool, toolName: name, input, toolMetadata: { streaikManagedAgent: true } });
    }
    if (output != null && !finished.has(id)) {
      finished.add(id);
      write({ type: 'tool-output-available', ...tool, output });
    }
  }

  return {
    tap(response: Response) {
      if (!response.ok || !response.body) return response;
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let out: TransformStreamDefaultController<Uint8Array>;
      const parser = createParser({ onEvent(event) {
        let frame: Record<string, unknown> | undefined;
        try { frame = asRecord(JSON.parse(event.data)); } catch { /* Includes [DONE]. */ }
        if (frame) {
          const item = asRecord(frame.item);
          if (item?.type === activityType) { observe(item); return; }
          const block = asRecord(frame.content_block);
          if (frame.type === 'content_block_start' && typeof frame.index === 'number' &&
              (block?.type === activityType || provider !== 'openai' && block?.type === 'server_tool_use')) {
            skippedBlocks.add(frame.index);
            if (block.type === activityType) observe(block);
            else observe({ ...block, provider_executed: true });
            return;
          }
          if (typeof frame.index === 'number' && skippedBlocks.has(frame.index)) {
            if (frame.type === 'content_block_stop') skippedBlocks.delete(frame.index);
            return;
          }
          const choices = frame.choices;
          const delta = Array.isArray(choices) ? asRecord(asRecord(choices[0])?.delta) : undefined;
          const activities = delta?.[activityKey];
          if (Array.isArray(activities)) for (const value of activities) {
            const activity = asRecord(value);
            if (activity?.type === activityType) observe(activity);
          }
        }
        out.enqueue(encoder.encode(`${event.event ? `event: ${event.event}\n` : ''}${event.data.split('\n').map(line => `data: ${line}\n`).join('')}\n`));
      } });
      const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(bytes, controller) { out = controller; parser.feed(decoder.decode(bytes, { stream: true })); },
        flush(controller) { out = controller; parser.feed(decoder.decode()); },
      }));
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    },
    merge(stream: ReadableStream<Chunk>, originalMessages: ChatMessage[]) {
      return createUIMessageStream<ChatMessage>({ originalMessages, execute({ writer }) {
        writer.write({ type: 'start', ...(provider === 'moonshot' && model && { messageMetadata: { model } }) });
        write = chunk => writer.write(chunk);
        for (const chunk of pending.splice(0)) write(chunk);
        writer.merge(stream);
      } });
    },
  };
}
