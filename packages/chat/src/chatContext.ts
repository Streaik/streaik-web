import type { ChatMessage } from '@streaik/gateway';
import { skillSystemBlock } from './skillTools.ts';
import type { SkillSummary } from './skillTools.ts';
import type { LocalSkill } from './skillBundles';
import type { mcpResourceCatalog } from './mcpChatContext';
import type { ChatCoordinates } from './chatGeolocation';

type SystemInformation = { appName: string; timezone: string };
export type RequestUserIdentity = { name?: string; email?: string; accountId?: string };

export type RequestContextConfig = {
  system?: { systemInformation: SystemInformation };
  chatInstructions?: string;
  user?: RequestUserIdentity & { preferredLanguage?: string; darkMode?: boolean; location?: ChatCoordinates };
  skills?: ReturnType<typeof skillSystemBlock>;
  mcp?: ReturnType<typeof mcpResourceCatalog>;
  resourceSearchInstructions?: string;
};

export type RequestContext = RequestContextConfig & {
  system?: { systemInformation: SystemInformation & { utcNow: string; localNow: string } };
};

export function buildRequestContext(appName: string, preferredLanguage: string, darkMode: boolean,
  skills: readonly LocalSkill[] = [], archives: readonly SkillSummary[] = [], identity?: RequestUserIdentity): RequestContextConfig {
  const catalog = skillSystemBlock(skills, archives);
  const { name, email, accountId } = identity ?? {};
  return { system: { systemInformation: { appName, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } },
    user: { preferredLanguage, darkMode, ...(name && { name }), ...(email && { email }), ...(accountId && { accountId }) },
    ...(catalog && { skills: catalog }) };
}

export function snapshotRequestContext(context: RequestContextConfig, now = new Date()): RequestContext {
  const { system, ...rest } = context;
  if (!system) return rest;
  const { systemInformation } = system;
  const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: systemInformation.timezone,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const { day, month, year, hour, minute, second } = Object.fromEntries(formatter.formatToParts(now).map(({ type, value }) => [type, value]));
  const localNow = `${day}/${month}/${year}, ${hour}:${minute}:${second}`;
  return { ...rest, system: { systemInformation: { ...systemInformation, utcNow: now.toISOString(), localNow } } };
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
