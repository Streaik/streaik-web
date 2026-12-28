import type { InferUIMessageChunk } from 'ai';
import { createParser } from 'eventsource-parser';
import { asRecord } from './directMetrics.ts';
import { isContainerDownload } from './hostedActivity.ts';
import { GatewayError } from './index.ts';
import type { ChatMessage } from './index.ts';
import { copilotModel, isCopilotCreationPart } from './copilotHistory.ts';
import { isAnthropicHostedSearch } from './anthropicToolSearchHistory.ts';
import { clientVideoCall, nativeVideoReceipt, videoCallName, videoItem, videoOutput, videoReceipt } from './videoRead.ts';

type Part = ChatMessage['parts'][number];
type Chunk = InferUIMessageChunk<ChatMessage>;
type Item = Record<string, unknown>;
const records = (values: unknown[]): Item[] => values.map(asRecord).filter((item): item is Item => item !== undefined);
const replayKey = 'responsesReplay';
const hostedKey = 'responsesHosted';
const compactionTool = 'openai_compaction';
const compactionItem = (item: Item) => item.type === 'compaction' && typeof item.id === 'string' && !!item.id &&
  typeof item.encrypted_content === 'string' && !!item.encrypted_content;
const programItem = (item: Item) => item.type === 'program' || item.type === 'program_output';
const legacyProgram = (part: Part) => 'toolCallId' in part && part.providerExecuted === true &&
  (part.type === 'dynamic-tool' && part.toolName === 'programmatic_tool_calling' || part.type === 'tool-programmatic_tool_calling') && !isOpenAIHostedTool(part);
export const isHostedMcpExecution = (item: Item) => item.type === 'mcp_call' && item.approval_request_id == null
  && typeof item.id === 'string' && item.id.startsWith('mcp_streaik_') && !nativeVideoReceipt(item);
type Replay = { model: string; items: Item[]; programPending?: boolean; containers?: Item[]; automaticCompaction?: boolean; videoResults?: Item[] };
const hostedShell = (item: Item) => item.type === 'shell_call' &&
  ['container_auto', 'container_reference'].includes(String(asRecord(item.environment)?.type));
const programInterpreter = (item: Item) => item.type === 'code_interpreter_call' && asRecord(item.caller)?.type === 'program';
const nativeHosted = (item: Item) =>
  ((item.type === 'tool_search_call' || item.type === 'tool_search_output') && item.execution === 'server') ||
  (typeof item.server_label === 'string' && item.server_label !== 'streaik' &&
    (item.type === 'mcp_list_tools' || item.type === 'mcp_call' && item.approval_request_id == null &&
      !(typeof item.id === 'string' && item.id.startsWith('mcp_streaik_'))));
const clientSearchItem = (item: Item) => (item.type === 'tool_search_call' || item.type === 'tool_search_output') &&
  item.execution === 'client' && typeof item.call_id === 'string' && !!item.call_id;
const gatewayClientSearch = (tools: Item[]) => tools.some(tool => tool.type === 'tool_search' && tool.name === 'tool_search') &&
  tools.some(tool => tool.type === 'tool_search' && tool.execution === 'client' && tool.name !== 'tool_search');
const collaboration = new Set(['multi_agent_call', 'multi_agent_call_output', 'agent_message']);
const needsMultiAgent = (item: Item) => collaboration.has(String(item.type)) || openAIResponseAgent(item) !== '/root';
const scopedItem = (part: Part) => 'toolCallId' in part ? asRecord(part.callProviderMetadata?.openai?.nativeItem) : undefined;

export function isOpenAIHostedTool(part: Part) {
  return 'toolCallId' in part && part.providerExecuted === true && !part.approval && part.callProviderMetadata?.openai?.[hostedKey] === true;
}

export function isOpenAICompaction(part: Part) {
  return part.type === 'dynamic-tool' && part.toolName === compactionTool && isOpenAIHostedTool(part) &&
    part.toolCallId.startsWith('openai-compaction:');
}

function readReplay(part: Part) {
  const metadata = 'toolCallId' in part
    ? isOpenAIHostedTool(part) || videoCallName(scopedItem(part)?.type) ? ('resultProviderMetadata' in part && part.resultProviderMetadata?.openai?.[replayKey]
      ? part.resultProviderMetadata : part.callProviderMetadata) : undefined
    : part.type === 'text' || part.type === 'reasoning' ? part.providerMetadata : undefined;
  const replay = asRecord(asRecord(metadata?.openai)?.[replayKey]);
  if (typeof replay?.model !== 'string' || !Array.isArray(replay.items)) return;
  return { model: replay.model, items: records(replay.items), programPending: replay.programPending === true, automaticCompaction: replay.automaticCompaction === true,
    containers: Array.isArray(replay.containers) ? records(replay.containers) : undefined };
}

export function openAIProgramContinuation(parts: ChatMessage['parts'], model: string) {
  return parts.some(part => {
    const replay = readReplay(part);
    return replay?.model === model && replay.programPending;
  });
}

/** These UI projections and opaque metadata are for native OpenAI Responses only. */
export function apiChatResponsesHistory(messages: ChatMessage[], model: unknown, metadata: unknown) {
  const compatible = typeof model === 'string' && model.startsWith('openai/');
  const multiAgent = isOpenAIMultiAgent(metadata);
  return messages.flatMap(message => {
    const parts = message.parts.flatMap((part): Part[] => {
      if (part.type.startsWith('data-') || message.role === 'assistant' && (isContainerDownload(part) || videoReceipt(part))) return [];
      if (isCopilotCreationPart(part) && (model !== copilotModel || message.role !== 'assistant' || message.metadata?.model !== copilotModel)) return [];
      if ('toolCallId' in part && isAnthropicHostedSearch(part) &&
        (typeof model !== 'string' || !model.startsWith('anthropic/') || (part.callProviderMetadata?.anthropic?.model ?? message.metadata?.model) !== model)) return [];
      const replay = readReplay(part);
      if (isOpenAIHostedTool(part) && 'toolCallId' in part) {
        const scope = part.callProviderMetadata?.openai?.model ?? replay?.model ?? message.metadata?.model;
        if (isOpenAICompaction(part)) return compatible && scope === model ? [part] : [];
        const native = scopedItem(part);
        return compatible && (scope === model || scope == null && multiAgent) &&
          (multiAgent || !!native && (nativeHosted(native) || clientSearchItem(native) || programItem(native) || videoItem(native)) && !needsMultiAgent(native)) ? [part] : [];
      }
      if (videoItem(scopedItem(part)) && (!compatible || (replay?.model ?? message.metadata?.model) !== model)) return [];
      if (legacyProgram(part) && (!compatible || message.metadata?.model !== model)) return [];
      if (part.type === 'text' || part.type === 'reasoning') {
        const providerMetadata = replay && (!compatible || replay.model !== model) ? withoutReplay(part.providerMetadata) : part.providerMetadata;
        if (providerMetadata?.openai && (!compatible || message.metadata?.model != null && message.metadata.model !== model)) {
          if (part.type === 'reasoning') return [];
          const { openai: _openai, ...rest } = providerMetadata;
          return [{ ...part, providerMetadata: rest }];
        }
        if (providerMetadata !== part.providerMetadata) return [{ ...part, providerMetadata }];
      }
      return [part];
    });
    return parts.length === message.parts.length && parts.every((part, i) => part === message.parts[i]) ? [message]
      : parts.some(part => part.type !== 'step-start') ? [{ ...message, parts }] : [];
  });
}

function withoutReplay(metadata: Extract<Part, { type: 'text' }>['providerMetadata']) {
  if (!metadata?.openai || !(replayKey in metadata.openai)) return metadata;
  const { [replayKey]: _replay, ...openai } = metadata.openai;
  return { ...metadata, openai };
}

export function isOpenAIMultiAgent(providerMetadata: unknown) {
  return asRecord(asRecord(asRecord(providerMetadata)?.openai)?.multi_agent)?.enabled === true;
}

export function openAIResponseAgent(item?: Item) {
  const name = asRecord(item?.agent)?.agent_name;
  return typeof name === 'string' && name.length ? name : '/root';
}

const activity = (item: Item) => collaboration.has(String(item.type)) || item.type === 'web_search_call';
const internalMessage = (item: Item) => (item.type === 'message' || item.type === 'reasoning') && openAIResponseAgent(item) !== '/root';

function jsonObject(value: unknown) {
  if (typeof value !== 'string') return;
  try { return asRecord(JSON.parse(value)); } catch { return; }
}

function routingFields(value: Item | undefined) {
  return Object.fromEntries(Object.entries(value ?? {}).filter(([key, field]) =>
    ['task_name', 'target', 'timeout_ms', 'timed_out', 'fork_turns'].includes(key) && ['string', 'number', 'boolean'].includes(typeof field)));
}

type ActivityResult = Extract<Chunk, { type: 'tool-output-available' }>;
const replayMetadata = (replay: Replay) => ({ [replayKey]: replay }) as unknown as NonNullable<ActivityResult['providerMetadata']>['openai'];

/** Only the native Responses transport needs the raw SSE tap. Other routes keep their original codecs. */
export function openAIResponsesCapture(model: string, multiAgent: boolean, observeMcp?: (frame: unknown) => void,
  includeEncryptedReasoning = true) {
  const visibleItem = (item: Item) => {
    if (includeEncryptedReasoning || item.type !== 'reasoning' || !Object.hasOwn(item, 'encrypted_content')) return item;
    const { encrypted_content: _encrypted, ...visible } = item;
    return visible;
  };
  const replayableReasoning = (item: Item) => item.type !== 'reasoning' ||
    typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0;
  const indexed = new Map<number, Item>();
  const ids = new Map<string, Item>();
  const textSeen = new Set<string>();
  const added = new Set<string>();
  const done = new Set<string>();
  const pending: Chunk[] = [];
  let write = (chunk: Chunk) => { pending.push(chunk); };
  const tools = new Map<string, { available: boolean; input?: string; output?: ActivityResult }>();
  const started = new Set<string>();
  const hostedCalls = new Set<string>();
  const searchOutputs = new Set<string>();
  const savedReceipts = new Set<string>();
  const pendingSearches: { id: string; callId: unknown }[] = [];
  const compactionStarted = new Set<string>();
  const compactionCompleted = new Set<string>();
  let automaticCompaction = false;
  let hostedClientSearch = false;
  let fallback: Replay | undefined;

  const startCompaction = (item: Item) => {
    const id = String(item.id);
    if (compactionStarted.has(id)) return;
    compactionStarted.add(id);
    write({ type: 'tool-input-available', toolCallId: `openai-compaction:${id}`, toolName: compactionTool, dynamic: true,
      providerExecuted: true, input: {}, providerMetadata: { openai: { [hostedKey]: true, model, itemId: id } } });
  };

  function uploadReceipt(item: Item) {
    if (!nativeVideoReceipt(item) || item.status !== 'completed' || typeof item.id !== 'string' || savedReceipts.has(item.id)) return;
    const input = jsonObject(item.arguments), output = jsonObject(item.output);
    if (!input || !output) return;
    savedReceipts.add(item.id);
    const flags = { toolCallId: item.id, providerExecuted: true, dynamic: true } as const;
    write({ type: 'tool-input-available', toolName: 'upload_video', ...flags, input });
    write({ type: 'tool-output-available', ...flags, output });
  }

  function projectVideos(replay: Replay, complete: boolean) {
    const handles = new Map<string, string>();
    let anchor = false;
    for (const item of replay.items) {
      if (!videoItem(item) || typeof item.call_id !== 'string') continue;
      if (videoCallName(item.type) && typeof item.id === 'string') {
        const isClient = clientVideoCall(item, item.call_id);
        if (isClient ? !complete : item.execution !== 'server' && typeof item.file_id !== 'string') continue;
        const toolCallId = isClient ? String(item.call_id) : item.id;
        handles.set(`${item.type}_output:${String(item.call_id)}`, toolCallId);
        const providerMetadata = { openai: { model, [hostedKey]: !isClient, nativeItem: item,
          ...(!anchor && replayMetadata(replay)) } } as ActivityResult['providerMetadata'];
        write({ type: 'tool-input-available', toolName: String(item.type), toolCallId, dynamic: true, providerExecuted: !isClient,
          input: item, providerMetadata });
        anchor = true;
      } else {
        const toolCallId = handles.get(`${String(item.type)}:${item.call_id}`);
        if (toolCallId && typeof item.output !== 'undefined')
          write({ type: 'tool-output-available', toolCallId, dynamic: true, providerExecuted: true, output: item.output });
      }
    }
    return anchor;
  }

  const completeCompactions = (items: Item[], replay?: Replay) => {
    for (const item of items) {
      const id = String(item.id);
      if (compactionCompleted.has(id)) continue;
      compactionCompleted.add(id);
      startCompaction(item);
      write({ type: 'tool-output-available', toolCallId: `openai-compaction:${id}`, dynamic: true, providerExecuted: true,
        output: { status: 'completed' }, ...(replay && { providerMetadata: { openai: replayMetadata(replay) } }) });
      replay = undefined;
    }
  };

  function projectPrograms(replay: Replay) {
    const programs = new Map(replay.items.filter(item => item.type === 'program').map(item => [item.call_id, item]));
    const results = new Map(replay.items.filter(item => item.type === 'program_output').map(item => [item.call_id, item]));
    let anchor = true;
    for (const item of replay.items.filter(programItem)) {
      if (item.type === 'program_output' && programs.has(item.call_id)) continue;
      const result = item.type === 'program_output' ? item : results.get(item.call_id);
      const toolCallId = `openai-program:${String(item.id ?? item.call_id)}`;
      const flags = { toolCallId, dynamic: true, providerExecuted: true } as const;
      const metadata = (nativeItem: Item, includeReplay = false) => ({ openai: { [hostedKey]: true, model, nativeItem,
        ...(includeReplay && replayMetadata(replay)) }
      }) as ActivityResult['providerMetadata'];
      write({ type: 'tool-input-available', ...flags, toolName: 'programmatic_tool_calling',
        input: typeof item.code === 'string' ? { code: item.code } : {}, providerMetadata: metadata(item, anchor) });
      if (result) write({ type: 'tool-output-available', ...flags, output: { result: result.result, status: result.status }, providerMetadata: metadata(result) });
      anchor = false;
    }
  }

  function observeNative(item: Item, finished: boolean, fallbackId?: string, gatewaySearch = false) {
    if (!nativeHosted(item) && !gatewaySearch) return;
    const id = typeof item.id === 'string' ? item.id : fallbackId;
    if (!id) return;
    const metadata = { openai: { [hostedKey]: true, model, itemId: id, nativeItem: item } } as unknown as ActivityResult['providerMetadata'];
    const flags = { dynamic: true, providerExecuted: true } as const;
    if (item.type === 'tool_search_output') {
      if (!finished || searchOutputs.has(id) || item.status !== 'completed') return;
      const index = pendingSearches.findIndex(call => (call.callId ?? null) === (item.call_id ?? null));
      if (index < 0) return;
      const [{ id: toolCallId }] = pendingSearches.splice(index, 1);
      searchOutputs.add(id);
      const output = { type: 'tool-output-available', ...flags, toolCallId, output: { tools: item.tools }, providerMetadata: metadata } as const;
      tools.get(toolCallId)!.output = output;
      write(output);
      return;
    }
    const toolCallId = item.type === 'tool_search_call' && typeof item.call_id === 'string' ? item.call_id : id;
    const toolName = item.type === 'tool_search_call' ? 'tool_search' : item.type === 'mcp_list_tools' ? 'mcp_list_tools' : item.name;
    if (typeof toolName !== 'string' || !toolName) return;
    if (!finished) {
      if (!started.has(id) && !hostedCalls.has(id)) {
        started.add(id);
        write({ type: 'tool-input-start', ...flags, toolCallId, toolName });
      }
      return;
    }
    if (item.type === 'tool_search_call' && item.status !== 'completed' || hostedCalls.has(id)) return;
    hostedCalls.add(id);
    tools.set(toolCallId, { available: true });
    const input = item.type === 'tool_search_call' ? { arguments: item.arguments, call_id: item.call_id ?? null }
      : item.type === 'mcp_list_tools' ? { server_label: item.server_label } : jsonObject(item.arguments) ?? {};
    write({ type: 'tool-input-available', ...flags, toolCallId, toolName, input, providerMetadata: metadata });
    if (item.type === 'tool_search_call') { pendingSearches.push({ id: toolCallId, callId: item.call_id }); return; }
    const output = { type: 'tool-output-available', ...flags, toolCallId, output: item, providerMetadata: metadata } as const;
    tools.get(toolCallId)!.output = output;
    write(output);
  }

  function observeTool(item: Item, finished: boolean, terminal = false) {
    const search = item.type === 'web_search_call';
    const action = item.type === 'multi_agent_call' || item.type === 'multi_agent_call_output';
    if (!search && !action) return;
    const toolCallId = search ? item.id : item.call_id;
    const toolName = search ? 'web_search' : item.action;
    if (typeof toolCallId !== 'string' || typeof toolName !== 'string' || !toolCallId || !toolName) return;
    const agent = openAIResponseAgent(item);
    const call = { toolCallId, dynamic: true, providerExecuted: true } as const;
    let state = tools.get(toolCallId);
    const providerMetadata = { openai: { [hostedKey]: true, agent } };
    if (!state) {
      tools.set(toolCallId, state = { available: false });
      if (!finished) write({ type: 'tool-input-start', ...call, toolName, providerMetadata });
    }
    if (!finished) return;
    let inputChanged = false;
    if (!state.available || item.type !== 'multi_agent_call_output') {
      const { type, query, queries, url, pattern } = asRecord(item.action) ?? {};
      const input = { agent, ...(search ? { type, query, queries, url, pattern } : routingFields(jsonObject(item.arguments))) };
      const key = JSON.stringify(input);
      if (state.input !== key) {
        write({ type: 'tool-input-available', ...call, toolName, input, providerMetadata });
        state.input = key;
        inputChanged = true;
      }
      state.available = true;
    }
    if (item.type === 'multi_agent_call_output' || search || terminal && !state.output) {
      const detail = search ? {} : routingFields(jsonObject(records(Array.isArray(item.output) ? item.output : []).find(part => part.type === 'output_text')?.text));
      const output = { ...detail, status: search ? (item.status === 'searching' || item.status === 'in_progress' ? 'stopped' : item.status)
        : item.type === 'multi_agent_call_output' ? 'completed' : 'no_result', ...(item.status === 'failed' && { isError: true }) };
      if (!state.output || JSON.stringify(output) !== JSON.stringify(state.output.output)) {
        state.output = { type: 'tool-output-available', ...call, output };
        inputChanged = true;
      }
    }
    if (inputChanged && state.output) write(state.output);
  }

  return {
    request(value: RequestInit['body']) {
      if (typeof value !== 'string') return;
      const request = JSON.parse(value);
      hostedClientSearch = Array.isArray(request.tools) && gatewayClientSearch(records(request.tools));
      automaticCompaction = isStateless(request) && Array.isArray(request.context_management) &&
        records(request.context_management).some(rule => rule.type === 'compaction');
    },
    tap(response: Response) {
      if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response;
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      let reader: (bytes: Uint8Array) => void;
      let finish: () => void;
      const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        start(controller) {
          const send = (data: string, event?: string) => controller.enqueue(encoder.encode(
            `${event ? `event: ${event}\n` : ''}${data.split('\n').map(line => `data: ${line}\n`).join('')}\n`));
          const emit = (frame: Item) => send(JSON.stringify(frame));
          const missingText = (item: Item, output_index: number) => {
            const item_id = item.id;
            if (item.type !== 'message' || item.role !== 'assistant' || internalMessage(item) || typeof item_id !== 'string' || !Array.isArray(item.content)) return;
            for (const [content_index, value] of item.content.entries()) {
              const part = asRecord(value);
              const key = JSON.stringify([item_id, content_index]);
              if (part?.type !== 'output_text' || typeof part.text !== 'string' || !part.text || textSeen.has(key)) continue;
              textSeen.add(key);
              emit({ type: 'response.output_text.delta', item_id, output_index, content_index, delta: part.text, logprobs: [] });
            }
          };
          const parser = createParser({ onEvent(event) {
            const forward = () => send(event.data, event.event);
            let frame: Item | undefined;
            try { frame = asRecord(JSON.parse(event.data)); } catch { forward(); return; }
            if (!frame || typeof frame.type !== 'string') { forward(); return; }
            const type = frame.type;
            const response = asRecord(frame.response);
            if (observeMcp && (type === 'response.completed' || type === 'response.incomplete')) observeMcp(frame);
            const index = typeof frame.output_index === 'number' ? frame.output_index : undefined;
            const original = asRecord(frame.item);
            const streamed = original && visibleItem(original);
            let item = typeof frame.item_id === 'string' ? ids.get(frame.item_id) : undefined;
            item ??= index === undefined ? undefined : indexed.get(index);
            if (streamed && index !== undefined && (type === 'response.output_item.added' || type === 'response.output_item.done')) {
              const agent = streamed.agent ?? frame.agent ?? item?.agent;
              item = agent == null ? { ...streamed } : { ...streamed, agent };
              indexed.set(index, item);
              if (typeof item.id === 'string') {
                ids.set(item.id, item);
                if (type === 'response.output_item.added') added.add(item.id);
                else {
                  done.add(item.id);
                  if (!added.has(item.id) && item.type === 'message' && item.role === 'assistant' && !internalMessage(item)) {
                    emit({ type: 'response.output_item.added', output_index: index, item: { ...item, content: [], status: 'in_progress' } });
                    added.add(item.id);
                  }
                  if (added.has(item.id)) missingText(item, index);
                }
              }
              // The output item only contains a result on done; give the actual action the visible slot.
              if (type === 'response.output_item.done' && compactionItem(item)) startCompaction(item);
              if (type === 'response.output_item.done') uploadReceipt(item);
              observeNative(item, type === 'response.output_item.done');
              if (multiAgent && (item.type !== 'multi_agent_call_output' || type === 'response.output_item.done'))
                observeTool(item, type === 'response.output_item.done');
            }
            const agent = frame.agent == null ? openAIResponseAgent(item) : openAIResponseAgent(frame);
            if (type === 'response.output_text.delta' && agent === '/root' && typeof frame.item_id === 'string')
              textSeen.add(JSON.stringify([frame.item_id, frame.content_index]));
            if (response && (type === 'response.completed' || type === 'response.incomplete') && Array.isArray(response.output)) {
              const terminal = records(response.output);
              const items = (terminal.length || ![...indexed.values()].some(timingItem) ? terminal
                : [...indexed.entries()].sort(([a], [b]) => a - b).map(([, entry]) => entry)
                  .filter(entry => typeof entry.id === 'string' && done.has(entry.id))).map(entry => {
                const agent = typeof entry.id === 'string' ? ids.get(entry.id)?.agent : undefined;
                return visibleItem(entry.agent == null && agent != null ? { ...entry, agent } : entry);
              });
              const compactions = items.filter(compactionItem);
              const results = new Set(items.filter(entry => entry.type === 'multi_agent_call_output').map(entry => entry.call_id));
              const gatewaySearch = pairedSearchItems(items, new Set<string>(), false, hostedClientSearch);
              for (const [index, item] of items.entries()) {
                observeNative(item, true, `openai-hosted:${String(response.id ?? model)}:${index}`, gatewaySearch.has(item));
                if (multiAgent) observeTool(item, true, !results.has(item.call_id));
              }
              for (const [output_index, entry] of items.entries()) {
                if (typeof entry.id !== 'string' || done.has(entry.id) || internalMessage(entry)
                  || !(entry.type === 'message' && entry.role === 'assistant' || entry.type === 'function_call')) continue;
                if (!added.has(entry.id)) emit({ type: 'response.output_item.added', output_index, item: { ...entry, status: 'in_progress',
                  ...(entry.type === 'message' ? { content: [] } : { arguments: '' }) } });
                missingText(entry, output_index);
                emit({ type: 'response.output_item.done', output_index, item: entry });
              }
              const hidden = (item: Item) => !!observeMcp && isHostedMcpExecution(item);
              if (items.some(programItem)) {
                const shellCalls = new Set(items.filter(hostedShell).map(item => item.call_id));
                const containers = asRecord(asRecord(response.metadata)?.streaik)?.containers;
                const replay = { model, items: items.filter(item => replayableReasoning(item) && (item.type === 'function_call' || replayTypes.has(String(item.type)) || nativeHosted(item) || gatewaySearch.has(item) || hidden(item) ||
                  hostedShell(item) || item.type === 'shell_call_output' && shellCalls.has(item.call_id) || programInterpreter(item))),
                  ...(Array.isArray(containers) && { containers: records(containers) }),
                  programPending: type === 'response.completed' && !items.some(item => item.type === 'message' && item.role === 'assistant' && !internalMessage(item)),
                  ...(automaticCompaction && compactions.length > 0 && { automaticCompaction: true }) };
                completeCompactions(compactions);
                projectPrograms(replay);
              } else {
                const replay = { model, items: items.filter(item => replayableReasoning(item) &&
                  (item.type === 'function_call' || replayTypes.has(String(item.type)) || nativeHosted(item) || gatewaySearch.has(item) || hidden(item) || videoItem(item))),
                  ...(automaticCompaction && compactions.length > 0 && { automaticCompaction: true }) };
                const anchor = [...tools.values()].findLast(tool => tool.output)?.output;
                const videoAnchor = projectVideos(replay, type === 'response.completed');
                if (compactions.length) completeCompactions(compactions, replay);
                else if (replay.items.length && anchor) write({ ...anchor, providerMetadata: { openai: { ...anchor.providerMetadata?.openai, ...replayMetadata(replay) } } });
                else if (!videoAnchor && replay.items.length) fallback = replay;
              }
              // The SDK operates on the visible root transcript. Hosted actions use standard UI tool chunks.
              send(JSON.stringify({ ...frame, response: { ...response,
                 output: items.filter(entry => !isCompactionRecord(entry) && !programItem(entry) && !hidden(entry) && !nativeHosted(entry)
                   && !(hostedClientSearch && clientSearchItem(entry))
                   && !videoItem(entry) && !timingItem(entry) && !nativeVideoReceipt(entry) && (!multiAgent || !activity(entry) && !internalMessage(entry))) } }), event.event);
              return;
            }
            if (item && (isCompactionRecord(item) || programItem(item) || observeMcp && isHostedMcpExecution(item) || nativeHosted(item)
              || hostedClientSearch && clientSearchItem(item)
              || videoItem(item) || timingItem(item) || nativeVideoReceipt(item) || multiAgent && (internalMessage(item) || activity(item)))) return;
            if (multiAgent && agent !== '/root' && /^(response\.(output_text|refusal|reasoning|content_part))/.test(type)) return;
            if (streamed !== original) send(JSON.stringify({ ...frame, item: streamed }), event.event);
            else forward();
          } });
          reader = bytes => parser.feed(decoder.decode(bytes, { stream: true }));
          finish = () => parser.feed(decoder.decode());
        },
        transform(bytes) { reader(bytes); },
        flush() { finish(); },
      }));
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    },
    merge(stream: ReadableStream<Chunk>) {
      let lastEnd: Extract<Chunk, { type: 'text-end' | 'reasoning-end' }> | undefined;
      return stream.pipeThrough(new TransformStream<Chunk, Chunk>({ transform(chunk, controller) {
        if (chunk.type === 'start-step' || chunk.type === 'start') controller.enqueue(chunk);
        if (chunk.type !== 'start') {
          write = next => controller.enqueue(next);
          for (const item of pending.splice(0)) write(item);
        }
        if (chunk.type === 'text-end' || chunk.type === 'reasoning-end') {
          if (lastEnd) controller.enqueue(lastEnd);
          lastEnd = chunk;
        } else if (chunk.type !== 'start' && chunk.type !== 'start-step') {
          if (chunk.type === 'finish-step' || chunk.type === 'finish' || chunk.type === 'error' || chunk.type === 'abort') {
            if (lastEnd) {
              const providerMetadata = lastEnd.providerMetadata;
              controller.enqueue(fallback ? { ...lastEnd, providerMetadata: { ...providerMetadata,
                openai: { ...providerMetadata?.openai, ...replayMetadata(fallback) } } } : lastEnd);
            } else if (fallback && chunk.type === 'finish-step') {
              // Terminal-only reasoning or function calls may have no SDK text/reasoning part to hold the snapshot.
              const id = `openai-replay:${crypto.randomUUID()}`;
              controller.enqueue({ type: 'reasoning-start', id });
              controller.enqueue({ type: 'reasoning-end', id, providerMetadata: { openai: replayMetadata(fallback) } });
            }
            lastEnd = undefined;
            fallback = undefined;
          }
          controller.enqueue(chunk);
        }
        if (chunk.type === 'finish' || chunk.type === 'error' || chunk.type === 'abort') write = () => {};
      }, flush(controller) { if (lastEnd) controller.enqueue(lastEnd); write = () => {}; } }));
    },
  };
}

const isCompactionRecord = (item: Item) => item.type === 'compaction' || item.type === 'configuration_update';
const timingTypes = new Set(['reasoning_deadline', 'current_time_reminder', 'clock_call', 'clock_call_output']);
const timingItem = (item: Item) => timingTypes.has(String(item.type));
const replayTypes = new Set(['message', 'reasoning', 'program', 'program_output', 'web_search_call', 'file_search_call',
  'multi_agent_call', 'multi_agent_call_output', 'agent_message', 'compaction', 'configuration_update', ...timingTypes]);

const isStateless = (body: Item) => body.store !== true && body.previous_response_id == null && body.conversation == null &&
  !(Array.isArray(body.input) && records(body.input).some(item => item.type === 'compaction_trigger' || item.type === 'item_reference'));

function pruneCompaction(input: unknown[], checkpoints: Set<string>) {
  const boundary = input.findLastIndex(value => asRecord(value)?.type === 'compaction');
  const latest = asRecord(input[boundary]);
  if (!latest || !compactionItem(latest) || !checkpoints.has(String(latest.id))) return input;
  const firstTurn = input.findIndex(value => !['system', 'developer'].includes(String(asRecord(value)?.role)));
  if (firstTurn < 0 || firstTurn >= boundary) return input;
  const before = new Set<unknown>(), after = new Set<unknown>();
  const crosses = (key: unknown) => typeof key === 'string' && before.has(key) && !after.has(key);
  for (let index = firstTurn; index < input.length; index++) {
    const item = asRecord(input[index]);
    if (!item) continue;
    const type = String(item.type);
    const callKey = item.call_id ?? (item.execution === 'server' && (type === 'tool_search_call' || type === 'tool_search_output') ? 'tool_search:server' : undefined);
    const caller = asRecord(item.caller);
    if (index > boundary && (type.endsWith('_output') && crosses(callKey) || crosses(item.approval_request_id) ||
      caller?.type === 'program' && crosses(caller.caller_id))) return input;
    if (type.endsWith('_call') || type === 'program' || type === 'mcp_approval_request') {
      const retained = index < boundary ? before : after;
      retained.add(item.id);
      retained.add(callKey);
    }
  }
  // Keep the current leading instructions, then the native checkpoint and the tail verbatim.
  return [...input.slice(0, firstTurn), ...input.slice(boundary)];
}

function pairedSearchItems(items: Item[], emitted: Set<string>, server: boolean, client: boolean) {
  const pairs = new Set<Item>();
  const pending = new Map<string, Item[]>();
  const ids = new Set(emitted);
  for (const item of items) {
    if ((item.type !== 'tool_search_call' && item.type !== 'tool_search_output') ||
      !(server && nativeHosted(item) || client && clientSearchItem(item)) || item.status !== 'completed' ||
      typeof item.id === 'string' && ids.has(item.id) || item.call_id != null && typeof item.call_id !== 'string') continue;
    if (typeof item.id === 'string') ids.add(item.id);
    const id = JSON.stringify([item.execution, item.call_id ?? null]);
    const queue = pending.get(id) ?? [];
    if (item.type === 'tool_search_call') { queue.push(item); pending.set(id, queue); }
    else {
      const call = queue.shift();
      if (call) { pairs.add(call); pairs.add(item); }
    }
  }
  return pairs;
}

function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, index) => equalJson(value, b[index]));
  const left = asRecord(a), right = asRecord(b);
  return !!left && !!right && Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(key => Object.hasOwn(right, key) && equalJson(left[key], right[key]));
}

function matchingArguments(a: unknown, b: unknown) {
  if (a === b) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  try { return equalJson(JSON.parse(a), JSON.parse(b)); } catch { return false; }
}

function replayableMessage(item: Item) {
  const allowed = item.role === 'assistant' ? ['output_text', 'refusal']
    : item.role === 'user' && internalMessage(item) ? ['input_text'] : [];
  return allowed.length > 0 && Array.isArray(item.content) && item.content.every(part => allowed.includes(String(asRecord(part)?.type)));
}

/** Keep SDK conversion for ordinary turns, attachments and client tool outputs. A marker replaces only a captured step. */
export function prepareOpenAIResponsesHistory(messages: ChatMessage[], model: string, enabled: boolean, multiAgent: boolean,
  hostedMcp?: ReadonlyMap<string, Item>, useContainerReferences = false, includeEncryptedReasoning = true) {
  const snapshots = new Map<string, Replay>();
  const checkpoints = new Set<string>();
  const mark = (snapshot: Replay): Part => {
    const marker = `streaik-native-history:${crypto.randomUUID()}`;
    snapshots.set(marker, snapshot);
    return { type: 'text', text: marker };
  };
  const prepared = messages.map(message => {
    let step: Part[] = [];
    const parts: Part[] = [];
    const flush = () => {
      const snapshot = enabled && message.role === 'assistant' ? step.map(readReplay).find(data => data?.model === model &&
        (multiAgent || !data.items.some(needsMultiAgent))) : undefined;
      const ordinary = step.filter(part => !isOpenAIHostedTool(part) && !videoItem(scopedItem(part)) && !videoReceipt(part) && !part.type.startsWith('data-') &&
        (!legacyProgram(part) || enabled && message.metadata?.model === model && !snapshot?.items.some(programItem))).map(part =>
        part.type === 'text' || part.type === 'reasoning' ? { ...part, providerMetadata: withoutReplay(part.providerMetadata) } : part);
      if (snapshot?.items.length) {
        const videoResults = snapshot.items.flatMap(native => {
          if (typeof native.call_id !== 'string' || !clientVideoCall(native, native.call_id)) return [];
          const part = step.find(part => 'toolCallId' in part && part.toolCallId === native.call_id && part.providerExecuted !== true);
          return part && 'state' in part && part.state === 'output-available' ? [videoOutput(native, part.output)] : [];
        });
        parts.push(mark({ ...snapshot, videoResults }));
        const coversText = snapshot.items.some(item => item.type === 'message' && item.role === 'assistant' && !internalMessage(item) && replayableMessage(item));
        parts.push(...ordinary.filter(part => (!coversText || part.type !== 'text') && part.type !== 'reasoning'));
      } else for (const part of ordinary) {
        // Older API Chat conversations stored native items on individual parts rather than on the step.
        const native = enabled && message.role === 'assistant' && message.metadata?.model === model &&
          (part.type === 'text' || part.type === 'reasoning') ? asRecord(part.providerMetadata?.openai?.nativeItem) : undefined;
        if (native && typeof native.id === 'string' && !internalMessage(native) &&
          (part.type === 'text' && native.type === 'message' && replayableMessage(native) ||
            part.type === 'reasoning' && native.type === 'reasoning' && includeEncryptedReasoning && typeof native.encrypted_content === 'string' && native.encrypted_content.length))
          parts.push(mark({ model, items: [native] }));
        else parts.push(part);
      }
      step = [];
    };
    for (const part of message.parts) {
      if (part.type === 'step-start') { flush(); parts.push(part); }
      else step.push(part);
    }
    flush();
    return { ...message, parts };
  });
  return {
    messages: prepared,
    body(value: RequestInit['body']) {
      if (!enabled || typeof value !== 'string') return value;
      const body = JSON.parse(value);
      if (!Array.isArray(body.input) && !snapshots.size) return value;
      if (!Array.isArray(body.input)) throw new GatewayError('Unable to assemble OpenAI Responses history.');
      const calls = new Map<string, Item>();
      for (const value of body.input) {
        const item = asRecord(value);
        if (item?.type === 'function_call' && typeof item.call_id === 'string') calls.set(item.call_id, item);
      }
      const emitted = new Set<string>();
      const replacedCalls = new Set<Item>();
      const callers = new Map<string, Item>();
      const replacedMarkers = new Set<string>();
      const input: unknown[] = [];
      const configured = Array.isArray(body.tools) ? records(body.tools) : [];
      const hostedSearch = configured.some(tool => tool.type === 'tool_search' && tool.execution !== 'client');
      const serverLabels = new Set(configured.filter(tool => tool.type === 'mcp').map(tool => tool.server_label));
      const interpreter = configured.find(tool => tool.type === 'code_interpreter');
      const shell = configured.find(tool => tool.type === 'shell');
      const clock = configured.some(tool => tool.type === 'clock');
      const append = ({ items, containers, automaticCompaction, videoResults }: Replay) => {
        const search = pairedSearchItems(items, emitted, hostedSearch, gatewayClientSearch(configured));
        const shellResults = new Set(items.filter(item => item.type === 'shell_call_output').map(item => item.call_id));
        const shellCalls = new Set(shell && asRecord(shell.environment)?.type !== 'local'
          ? items.filter(item => hostedShell(item) && shellResults.has(item.call_id)).map(item => item.call_id) : []);
        for (const native of items) {
          if (timingItem(native) && !clock) continue;
          const id = typeof native.id === 'string' ? native.id : undefined;
          if (native.type === 'program' && (!id || id === native.call_id || id.startsWith('call_'))) throw missingProgramId();
          if (id ? emitted.has(id) : native.type !== 'configuration_update' && !search.has(native) && !videoItem(native)) continue;
          if (id && isHostedMcpExecution(native)) {
            // The snapshot provides position, not a trusted result. Use the item paired with a receipt.
            const item = hostedMcp?.get(id);
            if (item) { emitted.add(id); input.push(item); }
            continue;
          }
          if (native.type === 'function_call') {
            const call = typeof native.call_id === 'string' ? calls.get(native.call_id) : undefined;
            if (!call || replacedCalls.has(call) || native.name !== call.name || (native.namespace ?? null) !== (call.namespace ?? null)
              || !matchingArguments(native.arguments, call.arguments)) continue;
            replacedCalls.add(call);
            const caller = asRecord(native.caller);
            if (caller) callers.set(String(native.call_id), caller);
          } else if (!replayTypes.has(String(native.type)) && !videoItem(native) && !search.has(native) &&
            !((hostedShell(native) || native.type === 'shell_call_output') && shellCalls.has(native.call_id)) &&
            !(interpreter && programInterpreter(native)) &&
            !(useContainerReferences && model === 'openai/gpt-audio-1.5' && id?.startsWith('mcp_openai_audio_') &&
              native.type === 'mcp_call' && native.server_label === 'openai' && native.name === 'audio_generation') &&
            !((native.type === 'mcp_call' || native.type === 'mcp_list_tools') && nativeHosted(native) && serverLabels.has(native.server_label))) continue;
          if (useContainerReferences && interpreter && programInterpreter(native)) {
            const reference = containers?.find(entry => entry.container_id === native.container_id)?.reference;
            if (typeof reference === 'string') interpreter.streaik_container_ref = reference;
          }
          if (native.type === 'reasoning' && (!includeEncryptedReasoning || typeof native.encrypted_content !== 'string' || !native.encrypted_content.length)) continue;
          if (native.type === 'compaction' && !compactionItem(native)) continue;
          if (native.type === 'message' && !replayableMessage(native)) continue;
          if (id) emitted.add(id);
          if (id && automaticCompaction && compactionItem(native)) checkpoints.add(id);
          if (typeof native.call_id === 'string' && clientVideoCall(native, native.call_id)) {
            if (videoResults?.some(output => output.call_id === native.call_id)) input.push({ ...native, execution: 'client' });
          } else input.push(native);
        }
        if (videoResults) input.push(...videoResults);
      };
      for (const value of body.input) {
        const item = asRecord(value);
        if (item && (replacedCalls.has(item) || typeof item.id === 'string' && emitted.has(item.id))) continue;
        if (item?.type === 'function_call' && typeof item.call_id === 'string') {
          const caller = asRecord(item.caller);
          if (caller) callers.set(item.call_id, caller);
        }
        if (item?.type === 'function_call_output' && typeof item.call_id === 'string' && callers.has(item.call_id)) {
          input.push({ ...item, caller: callers.get(item.call_id) });
          continue;
        }
        if (item?.role !== 'assistant') { input.push(value); continue; }
        if (typeof item.content === 'string') {
          const items = snapshots.get(item.content);
          if (items) { replacedMarkers.add(item.content); append(items); }
          else input.push(value);
          continue;
        }
        if (!Array.isArray(item.content)) { input.push(value); continue; }
        let remaining: unknown[] = [];
        const flush = () => { if (remaining.length) input.push({ ...item, content: remaining }); remaining = []; };
        for (const part of item.content) {
          const text = asRecord(part)?.text;
          if (typeof text !== 'string') { remaining.push(part); continue; }
          const items = snapshots.get(text);
          if (!items) { remaining.push(part); continue; }
          flush();
          replacedMarkers.add(text);
          append(items);
        }
        flush();
      }
      if (replacedMarkers.size !== snapshots.size) throw new GatewayError('Unable to assemble OpenAI Responses history.');
      if (records(input).some(item => item.type === 'program' &&
        (typeof item.id !== 'string' || item.id === item.call_id || item.id.startsWith('call_')))) throw missingProgramId();
      return JSON.stringify({ ...body, input });
    },
    prune(value: RequestInit['body']) {
      if (!checkpoints.size || typeof value !== 'string') return value;
      const body = JSON.parse(value);
      if (!Array.isArray(body.input) || !isStateless(body)) return value;
      const input = pruneCompaction(body.input, checkpoints);
      return input === body.input ? value : JSON.stringify({ ...body, input });
    },
  };
}

const missingProgramId = () => new GatewayError('This conversation is missing the original OpenAI program item ID. Start a new conversation or remove the affected turn.');
