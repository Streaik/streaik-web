import { createUIMessageStream } from 'ai';
import type { InferUIMessageChunk } from 'ai';
import { createParser } from 'eventsource-parser';
import { asRecord } from './directMetrics.ts';
import type { ChatMessage } from './index.ts';

const names = { openai: 'create_openai_agent_session', anthropic: 'create_managed_agent_session', moonshot: 'kimi_agent_session', scispace: 'scispace_task' } as const;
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
  if (model === 'scispace/agent') return 'scispace';
}

export function managedAgentOptions(provider: Provider, metadata: unknown) {
  if (provider === 'openai') return openAIManagedAgentOptions(metadata);
  if (provider === 'scispace') return asRecord(asRecord(metadata)?.scispace);
  return asRecord(asRecord(asRecord(metadata)?.[provider])?.[provider === 'moonshot' ? 'hosted_agents' : 'managed_agents']);
}

export function managedAgentRequestOptions(provider: Provider | 'omnara', options: Record<string, unknown>, vercel = false) {
  if (provider === 'omnara') return vercel ? { providerMetadata: { omnara: options } } : { omnara: options };
  if (provider === 'scispace') return vercel ? { providerMetadata: { scispace: options } } : { scispace: options };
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
  if (model.startsWith('omnara/agent/')) {
    const current = messages.at(-1);
    if (current?.role !== 'assistant' || current.metadata?.model !== model) return;
    const item = current.parts.findLast(p => 'toolCallId' in p && p.providerExecuted && p.state === 'output-available' &&
      p.toolCallId.startsWith('omnara-session-') && (p.type === 'tool-omnara_session' || p.type === 'dynamic-tool' && p.toolName === 'omnara_session'));
    const output = item && 'output' in item ? asRecord(item.output) : undefined;
    return output?.active === true && typeof output.receipt === 'string' ? output.receipt : undefined;
  }
  if (!provider) return;
  for (const message of [...messages].reverse()) {
    if (message.role !== 'assistant' || message.metadata?.model !== model) continue;
    for (const part of [...message.parts].reverse()) {
      if (!sessionTool(part) || !('state' in part) || part.state !== 'output-available') continue;
      const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5);
      const output = asRecord(part.output);
      if (provider === 'scispace' && name === names.scispace) return output?.active === true && typeof output.receipt === 'string' ? output.receipt : undefined;
      const token = output?.session_reference;
      if (name === names[provider] && typeof token === 'string' && token.length > 0) return token;
    }
  }
}

export function sciSpaceNativeHistory(body: string, messages: readonly ChatMessage[], endpoint: string) {
  const request = JSON.parse(body);
  const boundary = messages.findLastIndex(message => message.role === 'user');
  if (boundary < 0) return body;
  const user = messages[boundary];
  const fields = endpoint === '/v1/responses' ? 'input' : 'messages';
  let receipt: Record<string, unknown> | undefined;
  for (const message of messages.slice(0, boundary).reverse()) {
    if (message.role !== 'assistant' || message.metadata?.model !== 'scispace/agent') continue;
    const part = message.parts.findLast(part => sessionTool(part) && 'state' in part && part.state === 'output-available' &&
      'toolCallId' in part && part.toolCallId.startsWith('scispace-task-'));
    if (part && 'toolCallId' in part && 'output' in part) {
      receipt = { type: 'mcp_call', id: part.toolCallId, name: names.scispace, server_label: 'scispace', status: 'completed', arguments: '{}', output: part.output };
      break;
    }
  }
  const content = user.parts.flatMap<Record<string, unknown>>(part => {
    if (part.type === 'text') return [{ type: endpoint === '/v1/responses' ? 'input_text' : 'text', text: part.text }];
    if (part.type !== 'file') return [];
    const name = part.filename ?? 'attachment';
    if (endpoint === '/v1/responses') return [{ type: 'input_file', filename: name,
      ...(/^https:\/\//i.test(part.url) ? { file_url: part.url } : { file_data: part.url }) }];
    if (endpoint === '/v1/chat/completions') return [{ type: 'file', file: { filename: name, file_data: part.url } }];
    const inline = /^data:([^;,]+);base64,(.*)$/is.exec(part.url);
    return [{ type: 'document', title: name, source: inline ? { type: 'base64', media_type: inline[1], data: inline[2] } : { type: 'url', url: part.url } }];
  });
  const history: object[] = [];
  if (receipt) {
    if (endpoint === '/v1/responses') history.push(receipt);
    else if (endpoint === '/v1/messages') history.push({ role: 'assistant', content: [
      { type: 'mcp_tool_use', id: receipt.id, name: names.scispace, server_name: 'scispace', input: {} },
      { type: 'mcp_tool_result', tool_use_id: receipt.id, content: JSON.stringify(receipt.output) },
    ] });
    else history.push({ role: 'assistant', content: '', scispace: receipt });
  }
  return JSON.stringify({ ...request, [fields]: [...history, { role: 'user', content }] });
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
  const sciSpaceCalls = new Map<string, Record<string, unknown>>();
  let research: Record<string, unknown> | undefined;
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
          if (provider === 'scispace') {
            const scope = asRecord(frame.response);
            const meta = asRecord(scope?.providerMetadata) ?? asRecord(frame.metadata);
            const native = asRecord(meta?.scispace);
            const choice = Array.isArray(frame.choices) ? asRecord(frame.choices[0]) : undefined;
            const delta = asRecord(choice?.delta);
            const progress = asRecord(native ?? asRecord(delta?.metadata)?.scispace);
            if (progress?.run) {
              research = progress;
              if (Array.isArray(progress.downloads)) progress.downloads.forEach(value => observeSciSpace(value));
            }
            if (delta?.scispace) observeSciSpace(delta.scispace);
            if (item?.type === 'mcp_call' && item.server_label === 'scispace') {
              if (frame.type === 'response.output_item.done') observeSciSpace(item);
              return;
            }
            if (frame.type === 'content_block_start' && typeof frame.index === 'number' && block) {
              if (block.type === 'mcp_tool_use' && block.server_name === 'scispace' && typeof block.id === 'string') {
                sciSpaceCalls.set(block.id, block); skippedBlocks.add(frame.index); return;
              }
              if (block.type === 'mcp_tool_result' && typeof block.tool_use_id === 'string') {
                const call = sciSpaceCalls.get(block.tool_use_id);
                if (call) {
                  observeSciSpace({ ...call, server_label: 'scispace', output: block.content });
                  skippedBlocks.add(frame.index); return;
                }
              }
            }
            if (asRecord(frame.delta)?.type === 'citations_delta') return; // Citations are emitted once from the native final run.
          }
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
      function observeSciSpace(value: unknown) {
        const call = asRecord(value);
        if (call?.server_label !== 'scispace' || typeof call.name !== 'string' || typeof call.id !== 'string') return;
        let output = call.output;
        if (typeof output === 'string') {
          try { output = JSON.parse(output); } catch { return; }
        }
        observe({ ...call, input: call.input ?? {}, output, provider_executed: true });
      }
      const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(bytes, controller) { out = controller; parser.feed(decoder.decode(bytes, { stream: true })); },
        flush(controller) { out = controller; parser.feed(decoder.decode()); },
      }));
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    },
    merge(stream: ReadableStream<Chunk>, originalMessages: ChatMessage[]) {
      return createUIMessageStream<ChatMessage>({ originalMessages, execute({ writer }) {
        writer.write({ type: 'start', ...((provider === 'moonshot' || provider === 'scispace') && model && { messageMetadata: { model } }) });
        write = chunk => writer.write(chunk);
        for (const chunk of pending.splice(0)) write(chunk);
        writer.merge(provider === 'scispace' ? stream.pipeThrough(new TransformStream<Chunk, Chunk>({ transform(chunk, controller) {
          if (chunk.type === 'source-url' || chunk.type === 'source-document') return;
          if (chunk.type === 'finish' && research) {
            const citations = asRecord(asRecord(research.run)?.output)?.citations;
            if (Array.isArray(citations)) citations.forEach((value, index) => {
              const citation = asRecord(value);
              if (!citation) return;
              const sourceId = `scispace:${research?.run_id ?? ''}:${index}`;
              const title = [citation.label, citation.title ?? citation.path].filter(value => typeof value === 'string').join(' ') || 'SciSpace source';
              const url = typeof citation.url === 'string' ? citation.url : typeof citation.doi === 'string' ?
                `https://doi.org/${citation.doi.split('/').map(encodeURIComponent).join('/')}` : undefined;
              const providerMetadata = { scispace: { raw: citation as never } };
              if (url && /^https?:\/\//i.test(url)) writer.write({ type: 'source-url', sourceId, title, url, providerMetadata });
              else writer.write({ type: 'source-document', sourceId, title, mediaType: 'application/octet-stream', providerMetadata });
            });
            const { downloads: _downloads, ...metadata } = research;
            controller.enqueue({ ...chunk, messageMetadata: { ...chunk.messageMetadata,
              providerMetadata: { ...chunk.messageMetadata?.providerMetadata, scispace: metadata } } });
          } else controller.enqueue(chunk);
        } })) : stream);
      } });
    },
  };
}
