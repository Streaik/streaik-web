import type { ChatMessage, DecisionChoiceResult } from '@streaik/gateway';
import type { UIMessageChunk } from 'ai';
import type { DecisionAgentContext, ModelDecision } from './modelDecisions';
import type { RouteDecision, RouteDecisionResult } from './routeDecisions';

const toolName = 'streaik_client_model_decision';
const routeToolName = 'streaik_client_route_decision';
const callPrefix = 'streaik_decision_';
export const decisionFailedMessage = 'No model could be selected.';

export function decisionActivityKind(part: ChatMessage['parts'][number]) {
  if (part.type !== 'dynamic-tool' || part.providerExecuted !== true || !part.toolCallId.startsWith(callPrefix)) return;
  if (part.toolName === toolName) return 'decision';
  if (part.toolName === routeToolName) return 'route';
}

export function isDecisionActivity(part: ChatMessage['parts'][number]) {
  return decisionActivityKind(part) !== undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function decisionActivityDisplayInput(input: unknown): unknown {
  const value = record(input);
  const choices = value?.choices;
  if (!Array.isArray(choices)) return input;
  // Earlier cards saved the decorated pricing inline. Clean up the display, not the stored transcript.
  const display = choices.map(choice => {
    const entry = record(choice);
    if (typeof entry?.description !== 'string') return choice;
    try {
      const description = record(JSON.parse(entry.description));
      const price = record(description?.pricing);
      if (!price || !('currency' in price || 'unit' in price)) return choice;
      const { input, output, cacheRead, cacheWrite } = price;
      return { ...entry, description: JSON.stringify({ ...description, pricing: { input, output, cacheRead, cacheWrite } }) };
    } catch { return choice; }
  });
  return display.some((entry, index) => entry !== choices[index]) ? { ...value, choices: display } : input;
}

type DecisionActivityResult = Omit<DecisionChoiceResult, 'choice'> & ({ selectedModel: string | undefined; fallback?: true } | { selectedAgent: string });

function decisionChunks(toolName: string, input: unknown, result: { output: DecisionActivityResult | RouteDecisionResult } | { errorText: string }): UIMessageChunk[] {
  const tool = { toolName, toolCallId: `${callPrefix}${crypto.randomUUID()}`, input, dynamic: true, providerExecuted: true };
  return 'output' in result ? [{ type: 'tool-input-available', ...tool }, { type: 'tool-output-available', toolCallId: tool.toolCallId,
    ...result, providerExecuted: true, dynamic: true }] : [{ type: 'tool-input-error', ...tool, ...result }];
}

export function decisionActivity({ endpoint, model, instructions, choices }: ModelDecision, agent: DecisionAgentContext | undefined,
  result?: DecisionActivityResult, kind: 'model' | 'agent' = 'model'): UIMessageChunk[] {
  // Build the display input from routing configuration, never from the serialized conversation.
  const input = { endpoint, model, instructions, choices,
    ...(agent && { agent: { name: agent.name, description: agent.description, instructions: agent.instructions } }) };
  return decisionChunks(toolName, input, result ? { output: result }
    : { errorText: kind === 'agent' ? 'No agent could be selected.' : decisionFailedMessage });
}

export function routeDecisionActivity({ endpoint, model, instructions, choices, currentRoute }: RouteDecision, result: RouteDecisionResult): UIMessageChunk[] {
  return decisionChunks(routeToolName, { endpoint, model, instructions, choices, currentRoute }, { output: result });
}

export function withoutDecisionActivity(messages: ChatMessage[]) {
  return messages.flatMap(message => {
    const parts = message.parts.filter(part => !isDecisionActivity(part));
    if (parts.length === message.parts.length) return [message];
    return parts.some(part => part.type !== 'step-start') ? [{ ...message, parts }] : [];
  });
}

type ReplyStream = ReadableStream<UIMessageChunk>;

export function withDecisionActivity(source: { stream: ReplyStream } | { error: unknown }, parts: readonly UIMessageChunk[], model?: string): ReplyStream {
  const reader = 'stream' in source ? source.stream.getReader() : undefined;
  let failure = 'error' in source ? source : undefined;
  let first: ReadableStreamReadResult<UIMessageChunk> | undefined;
  let index = -1;

  return new ReadableStream<UIMessageChunk>({
    async pull(controller) {
      if (index < 0) {
        try { first = await reader?.read(); } catch (error) { failure = { error }; }
        // Keep the provider's message ID and normalized metadata whenever there is a reply start.
        if (first?.value?.type === 'start') {
          controller.enqueue(first.value);
          first = undefined;
        } else controller.enqueue({ type: 'start', messageMetadata: { model, timestamp: new Date().toISOString() } });
        index = 0;
      } else if (index < parts.length) controller.enqueue(parts[index++]);
      else if (failure) throw failure.error;
      else {
        const next = first ?? await reader?.read();
        first = undefined;
        if (!next || next.done) { reader?.releaseLock(); controller.close(); }
        else controller.enqueue(next.value);
      }
    },
    cancel(reason) { return reader?.cancel(reason); },
    // Let useChat consume the activity before surfacing an error from the stream.
  }, { highWaterMark: 0 });
}
