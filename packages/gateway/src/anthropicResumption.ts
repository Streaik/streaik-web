import { createParser } from 'eventsource-parser';
import { asRecord } from './directMetrics.ts';

type Frame = Record<string, unknown>;
type Send = (body: string) => Promise<Response>;
type Report = (increment: number) => void;
const pauses = new Set(['max_tokens', 'server_timeout', 'pause_turn']);
const textFields: Record<string, string> = { text_delta: 'text', thinking_delta: 'thinking', signature_delta: 'signature' };

export const defaultMaxAnthropicResumptions = 3;
export const maxAnthropicResumptions = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value)
  && value >= 0 && value <= 2147483647 ? value : defaultMaxAnthropicResumptions;

export function withAnthropicResumptionBeta(headers: Headers) {
  const betas = new Set(headers.get('anthropic-beta')?.split(',').map(value => value.trim()).filter(Boolean));
  betas.add('resumption-2026-10-08');
  headers.set('anthropic-beta', [...betas].join(','));
}

export const hasThinkingEstimates = (headers: Headers) => headers.get('anthropic-beta')?.split(',')
  .some(beta => beta.trim() === 'thinking-token-count-2026-05-13') === true;

export const isResumable = (options: unknown) => asRecord(asRecord(options)?.resumption)?.type === 'enabled';

async function* frames(response: Response) {
  if (!response.body) throw new Error('Missing Anthropic stream.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const pending: string[] = [];
  const parser = createParser({ onEvent: event => pending.push(event.data) });
  try {
    while (true) {
      const { value, done } = await reader.read();
      parser.feed(decoder.decode(value, { stream: !done }));
      for (const data of pending.splice(0)) {
        if (data === '[DONE]') return;
        const frame = asRecord(JSON.parse(data));
        if (frame) yield frame;
      }
      if (done) return;
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function streamed(response: Response, events: AsyncGenerator<Frame>, compat = false) {
  const encoder = new TextEncoder();
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await events.next();
      if (next.done) {
        if (compat) controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      } else {
        const event = compat ? '' : `event: ${next.value.type}\n`;
        controller.enqueue(encoder.encode(`${event}data: ${JSON.stringify(next.value)}\n\n`));
      }
    },
    async cancel() { await events.return(undefined); },
  }), { status: response.status, headers });
}

function token(reason: unknown, details: unknown) {
  const detail = asRecord(details);
  const resumption = asRecord(detail?.resumption);
  return pauses.has(String(reason ?? detail?.type)) && pauses.has(String(detail?.type ?? reason)) && resumption?.type === 'available' &&
    typeof resumption.token === 'string' && resumption.token.length > 0 ? resumption.token : undefined;
}

function mergeUsage(target: Frame, snapshot: unknown, add = false) {
  for (const [key, value] of Object.entries(asRecord(snapshot) ?? {})) {
    if (typeof value === 'number' && Number.isFinite(value)) target[key] = (add ? Number(target[key] ?? 0) : 0) + value;
    else if (asRecord(value)) {
      const child = asRecord(target[key]) ?? {};
      mergeUsage(child, value, add);
      target[key] = child;
    } else if (value != null) target[key] = value;
  }
}

function containerId(value: unknown): string | undefined {
  const id = asRecord(value)?.id;
  return typeof id === 'string' && id ? id : undefined;
}

function resumedBody(original: Frame, content: Frame[], next: string, container: string | undefined, compat: boolean) {
  const originalMessages = Array.isArray(original.messages) ? original.messages : [];
  const assistant = compat ? { id: 'anthropic-resumption', role: 'assistant', parts: [{ type: 'reasoning', text: '',
    providerMetadata: { anthropic: { resumptionContent: content } } }] }
    : { role: 'assistant', content };
  const messages = content.length ? [...originalMessages, assistant] : originalMessages;
  const options = compat ? asRecord(asRecord(original.providerMetadata)?.anthropic) ?? {} : original;
  const existingContainer = asRecord(options.container);
  const nextOptions = { ...options, resumption: { ...asRecord(options.resumption), type: 'enabled', token: next },
    ...(container && { container: existingContainer ? { ...existingContainer, id: container } : container }) };
  return JSON.stringify(compat ? { ...original, messages, providerMetadata: { ...asRecord(original.providerMetadata), anthropic: nextOptions } }
    : { ...nextOptions, messages });
}

type Block = { value: Frame; args: string; frames?: Frame[]; signatures?: Frame[]; complete?: boolean };

function applyDelta(block: Block, delta: Frame) {
  const key = textFields[String(delta.type)];
  if (key && typeof delta[key] === 'string' && (key !== 'thinking' || block.value.type === 'thinking'))
    block.value[key] = String(block.value[key] ?? '') + delta[key];
  if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') block.args += delta.partial_json;
  if (delta.type === 'citations_delta' && delta.citation)
    block.value.citations = [...(Array.isArray(block.value.citations) ? block.value.citations : []), delta.citation];
}

export async function nativeAnthropicStream(send: Send, body: string, limit: number | undefined, signal: AbortSignal | undefined,
  report: Report, reportStop: (reason: unknown) => void = () => {}) {
  const initial = await send(body);
  if (!initial.ok || !initial.body) return initial;
  if (limit === undefined) {
    // Estimated thinking is an independent opt-in. Observe it without assembling
    // or changing blocks when no resumption state is needed.
    return streamed(initial, (async function* () {
      for await (const event of frames(initial)) {
        const delta = event.type === 'content_block_delta' ? asRecord(event.delta) : undefined;
        if (event.replayed !== true && delta?.type === 'thinking_delta' && typeof delta.estimated_tokens === 'number'
          && Number.isSafeInteger(delta.estimated_tokens) && delta.estimated_tokens >= 0) report(delta.estimated_tokens);
        yield event;
      }
    })());
  }
  const maximum = limit;
  async function* events() {
    const original = JSON.parse(body) as Frame;
    const total: Frame = {};
    const committed: Frame[] = [];
    const tools = new Map<unknown, Frame[]>();
    const visible = new Set<number>();
    const open = new Map<number, string>();
    let response = initial;
    let container: string | undefined;
    let cost: number | undefined;
    for (let attempt = 0; ; attempt++) {
      const offset = committed.length;
      const blocks = new Map<number, Block>();
      const usage: Frame = {};
      let end: Frame | undefined;
      let messageDelta: Frame = {};
      let deltaFields: Frame = {};
      const previouslyVisible = new Set(visible);
      for await (const event of frames(response)) {
        signal?.throwIfAborted();
        if (event.type === 'error') { yield event; return; }
        if (event.type === 'message_start') {
          const message = asRecord(event.message);
          container = containerId(message?.container) ?? container;
          mergeUsage(usage, message?.usage);
          if (attempt === 0) yield event;
          continue;
        }
        if (event.type === 'message_delta') {
          deltaFields = { ...deltaFields, ...asRecord(event.delta) };
          container = containerId(deltaFields.container) ?? container;
          mergeUsage(usage, event.usage);
          messageDelta = event;
          continue;
        }
        if (event.type === 'message_stop') { end = event; break; }
        if (typeof event.index !== 'number') { yield event; continue; }
        const index = event.index + offset;
        const projected = { ...event, index };
        const delta = asRecord(event.delta);
        if (delta?.type === 'thinking_delta' && event.replayed !== true && typeof delta.estimated_tokens === 'number'
          && Number.isSafeInteger(delta.estimated_tokens) && delta.estimated_tokens >= 0) report(delta.estimated_tokens);
        if (event.type === 'content_block_start') {
          const value = asRecord(event.content_block);
          if (!value) continue;
          const block: Block = { value: { ...value }, args: '', ...(value.type === 'tool_use' && { frames: [projected] }) };
          blocks.set(index, block);
          if (!block.frames && !open.has(index)) { yield projected; open.set(index, String(value.type)); visible.add(index); }
          continue;
        }
        const block = blocks.get(index);
        if (event.type === 'content_block_delta' && block && delta) {
          applyDelta(block, delta);
          if (block.frames) block.frames.push(projected);
          else if (delta.type === 'signature_delta') (block.signatures ??= []).push(projected);
          else if (!(event.replayed === true && previouslyVisible.has(index))) yield projected;
        } else if (event.type === 'content_block_stop' && block) {
          if (event.incomplete === true) continue;
          if (block.args) block.value.input = JSON.parse(block.args);
          block.complete = true;
          if (block.frames) tools.set(block.value.id, [...block.frames, projected]);
          else { if (block.signatures) yield* block.signatures; open.delete(index); yield projected; }
        } else yield projected;
      }
      if (!end) throw new Error('Anthropic stream ended without message_stop.');
      signal?.throwIfAborted();
      mergeUsage(total, usage, true);
      const endMetadata = asRecord(end.metadata);
      const gateway = asRecord(endMetadata?.gateway);
      if (typeof gateway?.cost === 'number' && Number.isFinite(gateway.cost)) cost = (cost ?? 0) + gateway.cost;
      for (const [, block] of [...blocks].sort(([a], [b]) => a - b)) if (block.complete) committed.push(block.value);
      const next = token(deltaFields.stop_reason, deltaFields.stop_details);
      if (!next || attempt >= maximum) {
        reportStop(deltaFields.stop_reason);
        for (const [index, kind] of open) if (kind === 'text' || kind === 'thinking' || kind === 'redacted_thinking')
          yield { type: 'content_block_stop', index, incomplete: true };
        if (deltaFields.stop_reason === 'tool_use') for (const call of tools.values()) yield* call;
        if (typeof deltaFields.stop_details === 'object' && asRecord(deltaFields.stop_details)?.resumption) {
          const { resumption: _private, ...publicDetails } = asRecord(deltaFields.stop_details)!;
          // The SDK projects a UI reply, not a continuation token store.
          deltaFields.stop_details = publicDetails;
        }
        yield { ...messageDelta, type: 'message_delta', delta: deltaFields, usage: total };
        yield cost === undefined ? end : { ...end, metadata: { ...endMetadata, gateway: { ...gateway, cost } } };
        return;
      }
      signal?.throwIfAborted();
      response = await send(resumedBody(original, committed, next, container, false));
      if (!response.ok) throw new Error('The Anthropic continuation failed.');
    }
  }
  return streamed(initial, events());
}

export async function compatibilityAnthropicStream(send: Send, body: string, limit: number, signal?: AbortSignal) {
  const initial = await send(body);
  if (!initial.ok || !initial.body) return initial;
  async function* events() {
    const original = JSON.parse(body) as Frame;
    const total: Frame = {};
    const committed: Frame[] = [];
    const open = new Map<string, Frame>();
    const calls = new Map<unknown, Frame[]>();
    let response = initial;
    let container: string | undefined;
    let estimatesBefore = 0;
    let cost: number | undefined;
    for (let attempt = 0; ; attempt++) {
      const offset = committed.length;
      const previouslyOpen = new Set(open.keys());
      const replayed = new Set<string>();
      const incomplete = new Set<string>();
      let estimates = 0;
      let round: Frame | undefined;
      let finish: Frame | undefined;
      let finishStep: Frame | undefined;
      for await (const event of frames(response)) {
        signal?.throwIfAborted();
        const metadata = asRecord(event.messageMetadata);
        const anthropic = asRecord(asRecord(metadata?.providerMetadata)?.anthropic);
        const control = asRecord(anthropic?.resumptionEvent);
        if (control) {
          if (typeof control.id === 'string') {
            if (control.replayed === true) replayed.add(control.id);
            if (control.incomplete === true) incomplete.add(control.id);
          } else round = control;
          continue;
        }
        if (typeof anthropic?.estimatedThinkingTokens === 'number') {
          estimates = anthropic.estimatedThinkingTokens;
          yield { ...event, messageMetadata: { ...metadata, providerMetadata: { ...asRecord(metadata?.providerMetadata),
            anthropic: { ...anthropic, estimatedThinkingTokens: estimatesBefore + estimates } } } };
          continue;
        }
        if (attempt > 0 && (event.type === 'start' || event.type === 'start-step')) continue;
        if (event.type === 'finish') { finish = event; continue; }
        if (event.type === 'finish-step') { finishStep = event; continue; }
        if (event.type === 'error' || event.type === 'abort') { yield event; return; }
        if (String(event.type).startsWith('tool-input-') && event.providerExecuted !== true) {
          const list = calls.get(event.toolCallId) ?? [];
          list.push(event);
          calls.set(event.toolCallId, list);
          continue;
        }
        const match = typeof event.id === 'string' && /\/(\d+)$/.exec(event.id);
        if (match && /^(text|reasoning)-(start|delta|end)$/.test(String(event.type))) {
          const orig = String(event.id);
          const id = `anthropic/${offset + Number(match[1])}`;
          const type = String(event.type);
          if (type.endsWith('-start')) {
            if (open.has(id)) continue;
            open.set(id, { type: type.replace(/-start$/, '-end'), id });
          } else if (type.endsWith('-delta')) {
            if (replayed.delete(orig) && previouslyOpen.has(id)) continue;
          } else {
            if (incomplete.has(orig)) continue;
            open.delete(id);
          }
          yield { ...event, id };
        } else yield event;
      }
      if (!finish) throw new Error('Gateway stream ended without finish.');
      signal?.throwIfAborted();
      const metadata = asRecord(finish.messageMetadata);
      const provider = asRecord(metadata?.providerMetadata);
      const gateway = asRecord(provider?.gateway);
      if (typeof gateway?.cost === 'number' && Number.isFinite(gateway.cost)) cost = (cost ?? 0) + gateway.cost;
      if (Array.isArray(round?.content)) committed.push(...round.content);
      mergeUsage(total, round?.usage, true);
      container = containerId(round?.container) ?? container;
      estimatesBefore += estimates;
      const next = token(round?.stop_reason, round?.stop_details);
      if (!next || attempt >= limit) {
        for (const end of open.values()) yield end;
        if (!round || round.stop_reason === 'tool_use') {
          for (const [id, call] of calls) {
            const ready = call.findLast(frame => frame.type === 'tool-input-available');
            if (ready && (!round || committed.some(block => block.type === 'tool_use' && block.id === id))) yield ready;
          }
        }
        if (finishStep) yield finishStep;
        if (round) {
          const input = Number(total.input_tokens ?? 0) + Number(total.cache_read_input_tokens ?? 0) + Number(total.cache_creation_input_tokens ?? 0);
          const output = Number(total.output_tokens ?? 0);
          yield { ...finish, messageMetadata: { ...metadata, usage: { promptTokens: input, completionTokens: output, totalTokens: input + output },
            providerMetadata: { ...provider, ...(cost !== undefined && { gateway: { ...gateway, cost } }),
              anthropic: { ...asRecord(provider?.anthropic), usage: total, ...(estimatesBefore > 0 && { estimatedThinkingTokens: estimatesBefore }) } },
            anthropicStopReason: round.stop_reason } };
        } else yield finish;
        return;
      }
      signal?.throwIfAborted();
      response = await send(resumedBody(original, committed, next, container, true));
      if (!response.ok) throw new Error('The Anthropic continuation failed.');
    }
  }
  return streamed(initial, events(), true);
}
