import type { ChatMessage } from '@streaik/gateway';
import { isObject } from './agentDefinition.ts';
import type { JsonObject, JsonValue } from './agentDefinition.ts';

export const agentCheckLabels = {
  nonEmpty: 'Non-empty reply', keywordCheck: 'Keywords', toolCallsPresent: 'Tool calls',
  toolCalledCheck: 'Named tools', hasImageContent: 'Image content',
} as const;
export type AgentCheck = keyof typeof agentCheckLabels;
export const agentChecks = Object.keys(agentCheckLabels) as AgentCheck[];

export const jsonObject = (value: unknown) => isObject(value) ? value as JsonObject : undefined;
export const localEvaluator = (value: unknown) => jsonObject(jsonObject(value)?.localEvaluator);
export const checkStrings = (value: unknown) => Array.isArray(value) ? value.filter(v => typeof v === 'string') as string[] : [];

export function withAgentCheck(evaluations: JsonValue | undefined, key: AgentCheck, value?: JsonValue) {
  const outer = { ...jsonObject(evaluations) };
  const local = { ...localEvaluator(evaluations) };
  if (value === undefined) delete local[key];
  else local[key] = value;
  if (Object.keys(local).length) outer.localEvaluator = local;
  else delete outer.localEvaluator;
  return Object.keys(outer).length ? outer : undefined;
}

export function readAgentChecks(evaluations: unknown) {
  const local = localEvaluator(evaluations);
  if (!local) return;
  const nonEmpty = jsonObject(local.nonEmpty);
  const minimum = nonEmpty?.minLength;
  const keyword = jsonObject(local.keywordCheck);
  const named = jsonObject(local.toolCalledCheck);
  return {
    minimum: nonEmpty && (typeof minimum === 'number' && Number.isInteger(minimum) && minimum >= -2147483648 && minimum <= 2147483647 ? minimum : 1),
    keywords: checkStrings(keyword?.keywords).filter(word => word.trim()), caseSensitive: keyword?.caseSensitive === true,
    toolCalls: local.toolCallsPresent === true, toolNames: checkStrings(named?.toolNames).filter(name => name.trim()),
    anyTool: typeof named?.mode === 'string' && ['any', '1'].includes(named.mode.trim().toLowerCase()),
    image: local.hasImageContent === true,
  };
}
export type AgentChecks = ReturnType<typeof readAgentChecks>;

const toolName = (part: ChatMessage['parts'][number]) => part.type === 'dynamic-tool' ? part.toolName
  : part.type.startsWith('tool-') ? part.type.slice(5) : undefined;

export function evaluateAgentReply(checks: AgentChecks, messages: readonly ChatMessage[]) {
  if (!checks) return;
  const start = messages.findLastIndex(message => message.role === 'user');
  const parts = messages.slice(start + 1).flatMap(message => message.role === 'assistant' ? message.parts : []);
  const tools = new Set(parts.flatMap(part => {
    const name = toolName(part);
    return name && name !== 'ai_input_required' && 'state' in part && part.state !== 'input-streaming' ? [name.toLowerCase()] : [];
  }));
  const text = parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('');
  const results: Partial<Record<AgentCheck, boolean>> = {};
  if (checks.minimum !== undefined) results.nonEmpty = text.trim().length >= checks.minimum;
  if (checks.keywords.length) {
    const value = checks.caseSensitive ? text : text.toLowerCase();
    results.keywordCheck = checks.keywords.every(word => value.includes(checks.caseSensitive ? word : word.toLowerCase()));
  }
  if (checks.toolCalls) results.toolCallsPresent = tools.size > 0;
  if (checks.toolNames.length) {
    const called = (name: string) => tools.has(name.toLowerCase());
    results.toolCalledCheck = checks.anyTool ? checks.toolNames.some(called) : checks.toolNames.every(called);
  }
  if (checks.image) results.hasImageContent = parts.some(part => part.type === 'file' && part.mediaType.toLowerCase().startsWith('image/'));
  return Object.keys(results).length ? { localEvaluator: results } : undefined;
}

export function agentCheckResults(value: unknown) {
  const local = localEvaluator(value);
  return agentChecks.flatMap(key => typeof local?.[key] === 'boolean' ? [{ key, passed: local[key] }] : []);
}
