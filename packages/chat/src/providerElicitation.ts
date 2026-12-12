import { ElicitRequestFormParamsSchema } from '@modelcontextprotocol/core';
import type { Invocation } from './ChatActivity';

export const providerInputTool = 'ai_input_required';

export function isProviderInputCall(part: Invocation) {
  return part.type === `tool-${providerInputTool}` || part.type === 'dynamic-tool' && part.toolName === providerInputTool;
}

export const isHostedInputCall = (part: Invocation) => isProviderInputCall(part) && part.toolCallId.startsWith('call_streaik_form_');

export function providerElicitationForm(part: Invocation) {
  if (!isProviderInputCall(part)) return;
  const parsed = ElicitRequestFormParamsSchema.safeParse(part.input);
  if (!parsed.success) return;
  const { message, requestedSchema } = parsed.data;
  if (!message.trim() || requestedSchema.required?.some(name => !Object.hasOwn(requestedSchema.properties, name))) return;
  return parsed.data;
}
