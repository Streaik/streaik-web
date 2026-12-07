import type { ChatMessage } from '@streaik/gateway';
import { skillSystemBlock } from './skillTools.ts';
import type { SkillSummary } from './skillTools.ts';
import type { LocalSkill } from './skillBundles';
import type { mcpResourceCatalog } from './mcpChatContext';
import type { ChatCoordinates } from './chatGeolocation';

type SystemInformation = { appName: string; timezone: string };
export type RequestUserIdentity = { name?: string; email?: string; accountId?: string };

export type RequestContext = {
  system?: { systemInformation: SystemInformation };
  chatInstructions?: string;
  user?: RequestUserIdentity & { preferredLanguage?: string; darkMode?: boolean; location?: ChatCoordinates };
  skills?: ReturnType<typeof skillSystemBlock>;
  mcp?: ReturnType<typeof mcpResourceCatalog>;
  resourceSearchInstructions?: string;
};

export function buildRequestContext(appName: string, preferredLanguage: string, darkMode: boolean,
  skills: readonly LocalSkill[] = [], archives: readonly SkillSummary[] = [], identity?: RequestUserIdentity): RequestContext {
  const catalog = skillSystemBlock(skills, archives);
  const { name, email, accountId } = identity ?? {};
  return { system: { systemInformation: { appName, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } },
    user: { preferredLanguage, darkMode, ...(name && { name }), ...(email && { email }), ...(accountId && { accountId }) },
    ...(catalog && { skills: catalog }) };
}

export function withUserLocation(context: RequestContext | undefined, location: ChatCoordinates | undefined): RequestContext | undefined {
  return location ? { ...context, user: { ...context?.user, location } } : context;
}

export function requestContextText(context: RequestContext) {
  return [...(context.skills ? [JSON.stringify(context.skills)] : []), ...(context.mcp ? [JSON.stringify(context.mcp)] : []),
    ...(context.resourceSearchInstructions ? [context.resourceSearchInstructions] : []),
    ...(context.system ? [JSON.stringify(context.system)] : []), ...(context.user ? [JSON.stringify(context.user)] : []),
    ...(context.chatInstructions ? [context.chatInstructions] : [])];
}

export function withRequestContext(messages: ChatMessage[], context: RequestContext | undefined): ChatMessage[] {
  if (!context) return messages;
  return [{ id: 'streaik-request-context', role: 'system', parts: requestContextText(context).map(text => ({ type: 'text', text })) }, ...messages];
}
