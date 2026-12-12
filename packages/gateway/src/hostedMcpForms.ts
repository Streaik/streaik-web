import type { InferUIMessageChunk } from 'ai';
import { asRecord } from './directMetrics.ts';
import type { ChatMessage, NativeChatEndpoint } from './index.ts';

const name = 'ai_input_required';
const prefix = 'call_streaik_form_';
type Chunk = InferUIMessageChunk<ChatMessage>;
type Part = Extract<ChatMessage['parts'][number], { type: 'dynamic-tool' }>;
const formPart = (part: ChatMessage['parts'][number]): part is Part => part.type === 'dynamic-tool' &&
  part.toolName === name && part.toolCallId.startsWith(prefix);

export function hostedFormHistory(messages: ChatMessage[]) {
  const last = messages.at(-1);
  const step = last?.parts.findLastIndex(part => part.type === 'step-start') ?? -1;
  const calls = last?.role === 'assistant' ? last.parts.slice(step + 1).filter(formPart) : [];
  return {
    messages: messages.flatMap(message => {
      if (!message.parts.some(formPart)) return [message];
      const parts = message.parts.filter(part => !formPart(part));
      return parts.some(part => part.type !== 'step-start') ? [{ ...message, parts }] : [];
    }),
    body(body: RequestInit['body'], endpoint: NativeChatEndpoint): RequestInit['body'] {
      if (!calls.length || calls.some(call => call.state !== 'output-available') || typeof body !== 'string') return body;
      const request = JSON.parse(body);
      const args = (call: Part) => JSON.stringify(call.input);
      const answer = (call: Part) => JSON.stringify(call.output);
      const metadata = (call: Part) => call.callProviderMetadata?.streaik && { streaik: call.callProviderMetadata.streaik };
      if (endpoint === '/v1/responses') request.input.push(
        ...calls.map(call => ({ type: 'function_call', name, call_id: call.toolCallId, arguments: args(call), provider_metadata: metadata(call) })),
        ...calls.map(call => ({ type: 'function_call_output', call_id: call.toolCallId, output: answer(call) })));
      else if (endpoint === '/v1/messages') request.messages.push(
        { role: 'assistant', content: calls.map(call => ({ type: 'tool_use', id: call.toolCallId, name, input: call.input, provider_metadata: metadata(call) })) },
        { role: 'user', content: calls.map(call => ({ type: 'tool_result', tool_use_id: call.toolCallId, content: answer(call) })) });
      else request.messages.push(
        { role: 'assistant', tool_calls: calls.map(call => ({ type: 'function', id: call.toolCallId, function: { name, arguments: args(call) }, provider_metadata: metadata(call) })) },
        ...calls.map(call => ({ role: 'tool', tool_call_id: call.toolCallId, content: answer(call) })));
      return JSON.stringify(request);
    },
  };
}

// The provider SDKs project native tool calls to UI calls, but may omit extension metadata.
export function hostedFormCapture() {
  const tickets = new Map<string, { id: string; token: string }>();
  const calls = new Set<string>();
  const round = (id: string) => id.slice(0, id.lastIndexOf('_'));
  return {
    observe(value: unknown) {
      const event = asRecord(value);
      const delta = Array.isArray(event?.choices) ? asRecord(asRecord(event.choices[0])?.delta) : undefined;
      const rawCalls = Array.isArray(delta?.tool_calls) ? delta.tool_calls : [event?.item ?? event?.content_block];
      for (const raw of rawCalls) {
        const call = asRecord(raw);
        const id = call?.call_id ?? call?.id;
        const token = asRecord(asRecord(call?.provider_metadata)?.streaik)?.form_continuation;
        if (typeof id !== 'string' || !id.startsWith(prefix) || (call?.name ?? asRecord(call?.function)?.name) !== name) continue;
        if (typeof token === 'string' && token.length <= 512 * 1024) tickets.set(round(id), { id, token });
        calls.add(id);
      }
    },
    stream(value: ReadableStream<Chunk>) {
      return value.pipeThrough(new TransformStream<Chunk, Chunk>({ transform(chunk, controller) {
        if ((chunk.type === 'tool-input-available' || chunk.type === 'tool-input-error' || chunk.type === 'tool-input-start') &&
            chunk.toolName === name && calls.has(chunk.toolCallId)) {
          const ticket = tickets.get(round(chunk.toolCallId));
          if (!ticket) { controller.enqueue(chunk); return; }
          if (chunk.type === 'tool-input-start') { controller.enqueue({ ...chunk, dynamic: true }); return; }
          const input = asRecord(chunk.input);
          if ((!input?.mode || input.mode === 'form') && typeof input?.message === 'string' && asRecord(input.requestedSchema)) {
            controller.enqueue({ type: 'tool-input-available', toolCallId: chunk.toolCallId, toolName: name, input: chunk.input,
              dynamic: true, providerExecuted: false, ...(ticket.id === chunk.toolCallId && {
                providerMetadata: { streaik: { form_continuation: ticket.token } },
              }) });
            return;
          }
        }
        if (tickets.size && chunk.type === 'reasoning-end' && (chunk.providerMetadata?.openai?.responsesReplay ||
            chunk.providerMetadata?.anthropic?.nativeMessagesStep)) {
          // A form pause carries no provider assistant turn. Keep its ticket only on the live tool call.
          controller.enqueue({ type: 'reasoning-end', id: chunk.id });
          return;
        }
        controller.enqueue(chunk);
      } }));
    },
  };
}
