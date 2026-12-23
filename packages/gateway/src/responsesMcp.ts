import type { ChatMessage } from './index.ts';
import { GatewayError } from './index.ts';
import { asRecord } from './directMetrics.ts';
import { isHostedMcpExecution, openAIResponseAgent } from './openAIResponsesHistory.ts';

const approvalKey = 'streaik_mcp_approvals';
const historyKey = 'streaik_mcp_history';
type Invocation = Extract<ChatMessage['parts'][number], { toolCallId: string }>;

export function isResponsesMcpApproval(part: Invocation) {
  return part.providerExecuted === true && !!part.approval &&
    (part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5)).startsWith('mcp.');
}

export function responsesMcpReplay(messages: ChatMessage[], url: string, model: string | undefined, route: 'gateway' | 'direct' | 'agent') {
  const gateway = route === 'gateway';
  const records = new Map<string, { item: Record<string, unknown>; beforeUser: number }>();
  const anchors = new Map<string, Record<string, unknown>[]>();
  const positioned = new Set<string>();
  const messageAnchors = new Map<ChatMessage, Map<number, string>>();
  const decisions: Record<string, unknown>[] = [];
  const proofs: Record<string, string> = Object.create(null);
  const historyProofs: Record<string, string> = Object.create(null);
  const hostedHistory = new Map<string, Record<string, unknown>>();
  const sent = new Set<string>();
  let beforeUser = 0;
  for (const message of messages) {
    if (message.role === 'user') beforeUser++;
    if (message.role !== 'assistant') continue;
    const replay = model === undefined ? undefined : asRecord(message.metadata?.responsesMcp);
    if (route !== 'agent' && replay?.url === url && replay.model === model && Array.isArray(replay.completed)) {
      const receipts = asRecord(replay.receipts);
      const positions = gateway && model?.startsWith('anthropic/') ? asRecord(replay.positions) : undefined;
      const steps = message.parts.filter(part => part.type === 'step-start').length;
      for (const value of replay.completed) {
        const item = asRecord(value);
        if (item?.type !== 'mcp_call' || typeof item.id !== 'string' || positioned.has(item.id)) continue;
        const receipt = receipts?.[item.id];
        if (item.id.startsWith('mcp_streaik_')) {
          if (!gateway || typeof receipt !== 'string') continue;
          historyProofs[item.id] = receipt;
          if (isHostedMcpExecution(item)) hostedHistory.set(item.id, item);
          const position = positions?.[item.id];
          if (typeof position === 'number' && Number.isInteger(position) && position >= 0 && position < Math.max(steps, 1)) {
            // The bridge emits the hidden rounds before this step's public answer.
            // Anchor them before SDK conversion so consecutive HTTP steps in a single
            // UI message don't move earlier tool results behind the later answer.
            const markers = messageAnchors.get(message) ?? new Map<number, string>();
            const marker = markers.get(position) ?? `streaik-responses-mcp:${crypto.randomUUID()}`;
            markers.set(position, marker);
            messageAnchors.set(message, markers);
            const items = anchors.get(marker) ?? [];
            items.push(item);
            anchors.set(marker, items);
            positioned.add(item.id);
            records.delete(item.id);
            continue;
          }
        }
        records.set(item.id, { item, beforeUser });
      }
    }
    for (const part of message.parts) {
      if (!('toolCallId' in part) || !isResponsesMcpApproval(part) || part.state !== 'approval-responded') continue;
      const { id, approved } = part.approval;
      if (sent.has(id)) continue;
      const current = replay?.url === url && replay.model === model && Array.isArray(replay.pending) ? replay.pending : [];
      const entry = current.map(asRecord).find(entry => asRecord(entry?.item)?.id === id);
      const item = asRecord(entry?.item);
      if (item?.type !== 'mcp_approval_request' || gateway && typeof entry?.proof !== 'string') {
        throw new GatewayError('The MCP approval context is unavailable. The tool has not been approved by this request.');
      }
      sent.add(id);
      if (gateway) proofs[id] = entry!.proof as string;
      // Agents track issued approvals server-side and accept only the decision, not the original request or call history.
      if (route !== 'agent') decisions.push(item);
      decisions.push({ type: 'mcp_approval_response', approval_request_id: id, approve: approved });
    }
  }

  return {
    hostedHistory,
    messages: messages.map(message => {
      const markers = messageAnchors.get(message);
      const parts: ChatMessage['parts'] = [];
      let step = 0;
      const insert = (index: number) => {
        const text = markers?.get(index);
        if (text) parts.push({ type: 'text', text });
      };
      if (markers && !message.parts.some(part => part.type === 'step-start')) insert(0);
      for (const part of message.parts) {
        if ('toolCallId' in part && (isResponsesMcpApproval(part) || positioned.has(part.toolCallId))) continue;
        parts.push(part);
        if (part.type === 'step-start') insert(step++);
      }
      return { ...message, parts };
    }),
    body(value: RequestInit['body']) {
      if ((!records.size && !decisions.length && !anchors.size) || typeof value !== 'string') return value;
      const body = JSON.parse(value);
      const input: unknown[] = Array.isArray(body.input) ? body.input : [];
      const alreadyIncluded = new Set(input.map(item => asRecord(item)?.id));
      const history = [...records.values()].filter(({ item }) => !alreadyIncluded.has(item.id));
      const output: unknown[] = [];
      const inserted = new Set<string>();
      let users = 0;
      for (const item of input) {
        const entry = asRecord(item);
        if (entry?.role === 'user' && openAIResponseAgent(entry) === '/root') {
          output.push(...history.filter(record => record.beforeUser === users).map(record => record.item));
          users++;
        }
        if (entry?.type === 'mcp_call' && typeof entry.id === 'string' && positioned.has(entry.id)) continue;
        if (entry?.role === 'assistant' && typeof entry.content === 'string') {
          const items = anchors.get(entry.content);
          if (items) { output.push(...items); inserted.add(entry.content); continue; }
        }
        if (anchors.size && entry?.role === 'assistant' && Array.isArray(entry.content)) {
          let content: unknown[] = [];
          for (const part of entry.content) {
            const text = asRecord(part)?.text;
            const items = typeof text === 'string' ? anchors.get(text) : undefined;
            if (!items || typeof text !== 'string') { content.push(part); continue; }
            if (content.length) { output.push({ ...entry, content }); content = []; }
            output.push(...items);
            inserted.add(text);
          }
          if (content.length) output.push({ ...entry, content });
          continue;
        }
        output.push(item);
      }
      if (inserted.size !== anchors.size) throw new GatewayError('Could not place hosted MCP history in its Responses step.');
      output.push(...history.filter(record => record.beforeUser >= users).map(record => record.item), ...decisions);
      return JSON.stringify({ ...body, input: output, ...(gateway && decisions.length > 0 && { [approvalKey]: proofs }),
        ...(gateway && Object.keys(historyProofs).length > 0 && { [historyKey]: historyProofs }) });
    },
  };
}

export function responsesMcpOutput(url: string, model: string, previous?: ChatMessage) {
  const pending = new Map<string, Record<string, unknown>>();
  const completed = new Map<string, Record<string, unknown>>();
  const stepIndex = previous?.parts.filter(part => part.type === 'step-start').length ?? 0;
  const prior = asRecord(previous?.metadata?.responsesMcp);
  if (prior?.url === url && prior.model === model && Array.isArray(prior.completed)) {
    for (const value of prior.completed) {
      const item = asRecord(value);
      if (item?.type === 'mcp_call' && typeof item.id === 'string') completed.set(item.id, item);
    }
  }
  let proofs: Record<string, unknown> | undefined;
  let receipts = prior?.url === url && prior.model === model ? asRecord(prior.receipts) : undefined;
  const positions: Record<string, unknown> = { ...(prior?.url === url && prior.model === model ? asRecord(prior.positions) : undefined) };
  function read(value: unknown) {
    const item = asRecord(value);
    if (typeof item?.id !== 'string') return;
    if (item.type === 'mcp_approval_request' && typeof item.name === 'string' && typeof item.server_label === 'string') {
      const { id, type, name, server_label, arguments: args } = item;
      pending.set(id, { type, id, name, server_label, ...(typeof args === 'string' && { arguments: args }) });
    } else if (isHostedMcpExecution(item)) {
      completed.set(item.id, item);
    } else if (item.type === 'mcp_call' && typeof item.approval_request_id === 'string') {
      const { id, type, name, server_label, arguments: args, output, error, status } = item;
      // The approval decision is single-use. Later turns replay only the completed result.
      completed.set(id, { type, id, name, server_label, arguments: args, output, error, status });
    }
  }
  return {
    observe(value: unknown) {
      const frame = asRecord(value);
      if (frame?.type === 'response.output_item.done') read(frame.item);
      if (frame?.type === 'response.completed' || frame?.type === 'response.incomplete') {
        const response = asRecord(frame.response);
        if (Array.isArray(response?.output)) response.output.forEach(read);
        proofs = asRecord(asRecord(response?.metadata)?.[approvalKey]);
        const issued = asRecord(asRecord(response?.metadata)?.[historyKey]);
        if (issued) {
          receipts = { ...receipts, ...issued };
          if (model.startsWith('anthropic/')) for (const id of Object.keys(issued)) {
            const item = completed.get(id);
            if (item && isHostedMcpExecution(item)) positions[id] = stepIndex;
          }
        }
      }
    },
    metadata(selectedModel = model) {
      return pending.size || completed.size || prior?.url === url && prior.model === model ? {
        responsesMcp: { url, model: selectedModel, pending: [...pending.values()].map(item => ({ item, proof: proofs?.[String(item.id)] })),
          completed: [...completed.values()], receipts, ...(Object.keys(positions).length > 0 && { positions }) },
      } : {};
    },
  };
}
