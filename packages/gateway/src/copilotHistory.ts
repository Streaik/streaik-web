import { asRecord } from './directMetrics.ts';
import type { ChatMessage } from './index.ts';

export const copilotModel = 'copilot/copilot';
export const copilotCreationTool = 'create_conversation';
const callPrefix = 'copilot_create_';

export function isCopilotCreationPart(part: ChatMessage['parts'][number]) {
  return 'toolCallId' in part && part.providerExecuted === true && typeof part.toolCallId === 'string' && part.toolCallId.startsWith(callPrefix) &&
    (part.type === `tool-${copilotCreationTool}` || part.type === 'dynamic-tool' && part.toolName === copilotCreationTool);
}

export function withoutCopilotActivities(messages: ChatMessage[]) {
  return messages.flatMap(message => {
    const parts = message.parts.filter(part => !isCopilotCreationPart(part));
    return parts.length === message.parts.length ? [message]
      : parts.some(part => part.type !== 'step-start') ? [{ ...message, parts }] : [];
  });
}

export function copilotContinuation(messages: ChatMessage[]) {
  const latestUser = messages.findLastIndex(message => message.role === 'user');
  for (let index = latestUser - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'assistant') continue;
    if (message.metadata?.model !== copilotModel) break;
    const metadata = asRecord(message.metadata.providerMetadata?.copilot);
    if (metadata && Object.hasOwn(metadata, 'continuation')) return metadata.continuation ?? null;
    const part = message.parts.findLast(part => isCopilotCreationPart(part) && 'state' in part && part.state === 'output-available' && !part.approval);
    if (part && 'output' in part) return asRecord(part.output)?.continuation ?? null;
  }
}

export function readCopilotCreation(value: unknown) {
  const event = asRecord(value);
  const activity = asRecord(event?.streaik_copilot_activity ?? asRecord(event?.response)?.streaik_copilot_activity
    ?? asRecord(event?.message)?.streaik_copilot_activity);
  const reference = asRecord(activity?.output)?.continuation;
  if (activity?.provider_executed !== true || activity.name !== copilotCreationTool || typeof reference !== 'string'
    || typeof activity.call_id !== 'string' || !activity.call_id.startsWith(callPrefix)) return;
  return { id: activity.call_id, output: { continuation: reference } };
}
