import type { ChatMessage } from './index.ts';
import { GatewayError } from './index.ts';
import { asRecord } from './directMetrics.ts';

type Block = Record<string, unknown>;
type Part = ChatMessage['parts'][number];
type Step = { model: string; id: string; stopReason?: string; container?: Block; content: Block[] };
const programVersion = (type: unknown) => typeof type === 'string' && /^code_execution_\d{8}$/.test(type) && type >= 'code_execution_20260120';
export const programCall = (block: Block) => block.type === 'tool_use' && programVersion(asRecord(block.caller)?.type);
const codeNames = ['code_execution', 'bash_code_execution', 'text_editor_code_execution'];
export const codeCall = (block: Block) => block.type === 'server_tool_use' && codeNames.some(name => name === block.name);
export const codeResult = (block: Block) => codeNames.some(name => block.type === `${name}_tool_result`);
const programParent = (block: Block) => codeCall(block) && block.name === 'code_execution';
const codeTool = (tool: Block | undefined) => tool?.name === 'code_execution' && programVersion(tool.type);
const sandboxTool = (tool: Block | undefined) => tool?.name === 'code_execution' && typeof tool.type === 'string'
  && /^code_execution_\d{8}$/.test(tool.type);
const alias = (value: unknown) => typeof value === 'string' && value.toLowerCase() === 'programmatic';

/** The gateway accepts the alias itself. Direct Anthropic targets need the same substitution at the client boundary. */
export function normalizeDirectAnthropicCallers(value: RequestInit['body']) {
  if (typeof value !== 'string') return value;
  const request = JSON.parse(value);
  const tools: unknown[] = Array.isArray(request.tools) ? request.tools : [];
  const callerTools = tools.map(asRecord).filter(tool => Array.isArray(tool?.allowed_callers) && tool.allowed_callers.some(alias));
  if (!callerTools.length) return value;
  const versions = tools.map(asRecord).filter(tool => tool?.name === 'code_execution' && typeof tool.type === 'string' && /^code_execution_\d{8}$/.test(tool.type));
  if (versions.length !== 1 || !codeTool(versions[0]))
    throw new GatewayError('The programmatic caller requires exactly one code_execution tool at version 20260120 or later.');
  for (const tool of callerTools) {
    if (!tool || !Array.isArray(tool.allowed_callers)) continue;
    tool.allowed_callers = [...new Set(tool.allowed_callers.map(caller => alias(caller) ? versions[0]?.type : caller))];
  }
  return JSON.stringify(request);
}

function steps(parts: Part[]) {
  const groups: Part[][] = [[]];
  for (const part of parts) {
    if (part.type === 'step-start' && groups.at(-1)?.length) groups.push([]);
    groups.at(-1)!.push(part);
  }
  return groups;
}

const contentBlocks = (content: unknown) => typeof content === 'string' ? [{ type: 'text', text: content }]
  : Array.isArray(content) ? content.map(asRecord).filter((block): block is Block => !!block) : [];

function deferredSandbox(content: Block[]) {
  return content.some(call => codeCall(call) && typeof call.id === 'string' && !content.some(result =>
    result.type === `${call.name}_tool_result` && result.tool_use_id === call.id));
}

export function anthropicSandboxContinuation(parts: Part[], model: string) {
  return parts.some(part => {
    const step = part.type === 'reasoning' ? asRecord(part.providerMetadata?.anthropic?.nativeMessagesStep) : undefined;
    return step?.model === model && step.stopReason === 'tool_use' && deferredSandbox(contentBlocks(step.content));
  });
}

export function prepareAnthropicProgramHistory(messages: ChatMessage[], model: string | undefined) {
  const native = new Map<string, Step>();
  const ids = new Set<string>();
  let lastStep: Step | undefined;
  const prepared = messages.map(message => {
    if (message.role !== 'assistant') return message;
    return { ...message, parts: steps(message.parts).flatMap((step): Part[] => {
      const saved = step.flatMap(part => {
        const raw = part.type === 'reasoning' ? asRecord(part.providerMetadata?.anthropic?.nativeMessagesStep) : undefined;
        return raw && model && raw.model === model ? [raw] : [];
      });
      // Native Messages cannot restore API Chat's protected hosted input. Keep the
      // portable parts, but not thinking blocks bound to that omitted prefix.
      const hosted = saved.some(raw => raw.hosted !== undefined || raw.hostedProof !== undefined);
      const snapshots = hosted ? [] : saved;
      if (!snapshots.length) {
        if (step.some(part => part.type === 'text' || 'toolCallId' in part && !part.providerExecuted)) lastStep = undefined;
        return step.filter(part => {
          if (part.type === 'reasoning' && (hosted || part.providerMetadata?.anthropic?.nativeMessagesStep)) return false;
          if (!('toolCallId' in part)) return true;
          const call = asRecord(part.callProviderMetadata?.anthropic?.nativeBlock);
          const result = 'resultProviderMetadata' in part ? asRecord(part.resultProviderMetadata?.anthropic?.nativeBlock) : undefined;
          // Old native Messages transcripts may have an SDK code card without a native block.
          // Never let a display-only error turn into a fabricated Anthropic server result.
          const legacyCode = model && part.type === 'dynamic-tool' && part.toolName === 'code_execution'
            && codeNames.some(name => asRecord(part.input)?.type === name);
          if (part.providerExecuted && (call && codeCall(call) || result && codeResult(result) || legacyCode)) return false;
          if (!part.providerExecuted && model && part.callProviderMetadata?.anthropic?.model === model && call && programCall(call))
            throw new GatewayError('The Anthropic programmatic call is missing its native step history.');
          return true;
        });
      }
      const [snapshot] = snapshots;
      if (snapshots.length !== 1 || typeof snapshot.id !== 'string' || !snapshot.id || ids.has(snapshot.id) || !Array.isArray(snapshot.content))
        throw new GatewayError('Invalid Anthropic programmatic step history.');
      const content = contentBlocks(snapshot.content);
      if (content.length !== snapshot.content.length || !content.some(block => codeCall(block) || codeResult(block) || programCall(block)))
        throw new GatewayError('Invalid Anthropic programmatic step history.');
      ids.add(snapshot.id);
      lastStep = { model: model!, id: snapshot.id, stopReason: typeof snapshot.stopReason === 'string' ? snapshot.stopReason : undefined,
        container: asRecord(snapshot.container), content };
      const marker = `streaik-anthropic-step:${crypto.randomUUID()}`;
      native.set(marker, lastStep);
      return [...step.filter(part => part.type === 'step-start'), { type: 'text', text: marker },
        ...step.filter(part => 'toolCallId' in part && !part.providerExecuted)];
    }) };
  });
  return { messages: prepared, body(value: RequestInit['body']) {
    if (typeof value !== 'string' || !native.size) return value;
    const request = JSON.parse(value);
    const messages: Block[] = request.messages ?? [];
    const parents = new Set<string>();
    const sandboxCalls = new Set<string>();
    const empty = new Set<Block>();
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index];
      if (message.role !== 'assistant') continue;
      const blocks = contentBlocks(message.content);
      const calls = new Set<string>();
      const generatedCalls = new Set<Block>();
      const inserted = new Set<string>();
      const output: Block[] = [];
      for (const block of blocks) {
        const snapshot = block.type === 'text' && typeof block.text === 'string' ? native.get(block.text) : undefined;
        if (!snapshot) { output.push(block); continue; }
        if (inserted.has(snapshot.id)) throw new GatewayError('Duplicate Anthropic native step.');
        inserted.add(snapshot.id);
        const pending = snapshot.content.filter(entry => entry.type === 'tool_use');
        for (const entry of snapshot.content) {
          if (codeCall(entry) && typeof entry.id === 'string') sandboxCalls.add(entry.id);
          if (programParent(entry) && typeof entry.id === 'string') parents.add(entry.id);
          if (entry.type !== 'tool_use') continue;
          if (typeof entry.id !== 'string' || calls.has(entry.id) || programCall(entry) && !parents.has(String(asRecord(entry.caller)?.tool_id)))
            throw new GatewayError('Invalid Anthropic tool-call ID or caller linkage in history.');
          const sdkCall = blocks.find(candidate => candidate.type === 'tool_use' && candidate.id === entry.id && candidate.name === entry.name);
          if (!sdkCall) throw new GatewayError('Incomplete Anthropic tool batch in client history.');
          calls.add(entry.id);
          generatedCalls.add(sdkCall);
        }
        if (pending.length) {
          const next = messages[index + 1];
          const results = next?.role === 'user' ? contentBlocks(next.content) : [];
          if (!pending.every(entry => results.some(result => result.type === 'tool_result' && result.tool_use_id === entry.id)))
            throw new GatewayError('Return the full Anthropic tool batch before continuing.');
          const program = pending.some(programCall);
          const deferred = snapshot.stopReason === 'tool_use' && deferredSandbox(snapshot.content);
          if (program || deferred) {
            const frontier = index + 1 === messages.length - 1 && snapshot === lastStep && snapshot.stopReason === 'tool_use';
            if ((program || frontier) && (results.length !== pending.length || results.some(result => result.type !== 'tool_result')))
              throw new GatewayError(program ? 'Return the Anthropic programmatic batch in a results-only user message.'
                : 'Return the Anthropic tool batch in a results-only user message.');
            for (const result of results) {
              if (pending.some(entry => programCall(entry) && entry.id === result.tool_use_id) && typeof result.content !== 'string'
                && (!Array.isArray(result.content) || result.content.some(item => asRecord(item)?.type !== 'text')))
                throw new GatewayError('Anthropic programmatic tools require text-only results.');
            }
            if (frontier) {
              const container = snapshot.container?.id;
              const paused = program ? 'program' : 'sandbox';
              if (typeof container !== 'string' || !container) throw new GatewayError(`The paused Anthropic ${paused} is missing its container ID.`);
              const configured = Array.isArray(request.container) ? undefined : asRecord(request.container);
              const requestedId = configured ? configured.id : request.container;
              if (requestedId != null && requestedId !== container) throw new GatewayError(`The Anthropic container does not match the paused ${paused}.`);
              const tools = Array.isArray(request.tools) ? request.tools.map(asRecord) as (Block | undefined)[] : [];
              if (!tools.some(program ? codeTool : sandboxTool) || asRecord(request.tool_choice)?.type === 'none' || pending.some(entry =>
                !tools.some(tool => tool?.name === entry.name && (entry.name !== 'memory' || tool?.type === 'memory_20250818')
                  && (!programCall(entry) || Array.isArray(tool?.allowed_callers)
                    && tool.allowed_callers.some(caller => alias(caller) || programVersion(caller))))))
                throw new GatewayError(program ? 'Resend the same code execution and function tools to continue the Anthropic program.'
                  : 'Resend the same code execution and client tools to continue the Anthropic sandbox.');
              // The saved form can configure skills without pinning a container ID.
              request.container = configured ? { ...configured, id: container } : container;
            }
          }
        }
        // A redacted memory turn may also have removed the preceding sandbox call.
        output.push(...snapshot.content.filter(entry => !codeResult(entry) || entry.type === 'code_execution_tool_result'
          || sandboxCalls.has(String(entry.tool_use_id))));
      }
      if (inserted.size) {
        const replay = output.filter(entry => !generatedCalls.has(entry));
        if (replay.length) message.content = replay;
        else empty.add(message);
      }
    }
    if (empty.size) request.messages = messages.filter(message => !empty.has(message));
    return JSON.stringify(request);
  } };
}
