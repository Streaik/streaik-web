import { isObject } from './agentDefinition.ts';
import type { JsonObject, JsonValue } from './agentDefinition.ts';
import { mcpEndpoint } from './mcpConfiguration.ts';
import { hostedApprovalValue, toolOptions } from './toolConfiguration.ts';
import type { ToolOptions } from './toolConfiguration.ts';
import type { ChatSearchSettings, ChatToolExecutionSettings, ResourceReadSettings } from './chatPreferences.ts';

export const agentSearchTools = { tool_search: 'Tool search', resource_search: 'Resource search', skill_discovery: 'Skill Discovery' } as const;
export const agentBuiltInTools = { date_time: 'Date time', resource_read: 'Read resources', file_read: 'File read', extraction: 'Extraction', ...agentSearchTools } as const;
export type AgentToolIdentity = { type: 'function'; name: string } | { type: keyof typeof agentBuiltInTools | 'read_resource' };
export const agentToolKey = (id: AgentToolIdentity) => id.type === 'function' ? `function:${id.name}` : id.type;
export const agentToolList = (tools?: JsonValue): readonly JsonValue[] => Array.isArray(tools) ? tools : [];
const object = (value?: JsonValue) => isObject(value) ? value as JsonObject : undefined;
const match = (tool: JsonValue, id: AgentToolIdentity) => {
  const entry = object(tool);
  return entry?.type === id.type && (id.type !== 'function' || entry.name === id.name);
};

export function agentToolOptions(tools: JsonValue | undefined, id: AgentToolIdentity): ToolOptions {
  return toolOptions(agentToolList(tools).find(tool => match(tool, id)));
}

export function patchAgentTool(tools: JsonValue | undefined, id: AgentToolIdentity, patch: ToolOptions & {
  execution?: 'server' | 'client'; model?: string; require_approval?: 'always' | 'never'; allowed_tools?: { read_only?: boolean };
}): readonly JsonValue[] {
  const list = agentToolList(tools);
  const index = list.findIndex(tool => match(tool, id));
  const next = { ...id, ...object(list[index]), ...patch };
  for (const field of ['execution', 'model', 'require_approval', 'allowed_tools'] as const)
    if (Object.hasOwn(patch, field) && patch[field] === undefined) delete next[field];
  // Keep an empty caller array: the runtime uses it to clear an inherited server default.
  return index < 0 ? [...list, next as JsonObject] : list.map((tool, i) => i === index ? next as JsonObject : tool);
}

export function enableAgentBuiltInTool(tools: JsonValue | undefined, type: keyof typeof agentBuiltInTools, enabled: boolean) {
  const list = agentToolList(tools);
  if (!enabled) return list.filter(tool => !match(tool, { type }));
  return list.some(tool => match(tool, { type })) ? list : [...list, { type }];
}

export function agentBuiltInTool(tools: JsonValue | undefined, type: keyof typeof agentBuiltInTools) {
  return agentToolList(tools).map(object).find(tool => tool?.type === type);
}

export const agentDateTimeTool = (tools: JsonValue | undefined) => agentBuiltInTool(tools, 'date_time');

export function agentToolExecution(tool?: JsonObject): ChatToolExecutionSettings | undefined {
  if (!tool || tool.execution !== 'server' && Array.isArray(tool.allowed_callers) && !tool.allowed_callers.includes('direct')) return;
  const approval = hostedApprovalValue(tool.require_approval);
  return { enabled: true, execution: tool.execution === 'server' ? 'hosted' : 'client', ...(approval && { require_approval: approval }) };
}

export function agentSearchToolSettings(tool?: JsonObject): ChatSearchSettings | undefined {
  const execution = agentToolExecution(tool);
  if (!execution) return;
  return { ...execution, ...(typeof tool?.model === 'string' && { model: tool.model }),
    ...(object(tool?.allowed_tools)?.read_only === true && { allowed_tools: { read_only: true } }) };
}

export function agentResourceRead(tools: JsonValue | undefined): ResourceReadSettings | undefined {
  const tool = agentBuiltInTool(tools, 'resource_read');
  if (tool && !Object.hasOwn(tool, 'enabled')) return { enabled: true, execution: tool.execution === 'server' ? 'hosted' : 'client' };
}

export function agentChatToolDefaults(tools?: JsonValue) {
  return {
    dateTime: agentToolExecution(agentBuiltInTool(tools, 'date_time')),
    resourceRead: agentResourceRead(tools),
    search: {
      toolSearch: agentSearchToolSettings(agentBuiltInTool(tools, 'tool_search')),
      resourceSearch: agentSearchToolSettings(agentBuiltInTool(tools, 'resource_search')),
      skillDiscovery: agentSearchToolSettings(agentBuiltInTool(tools, 'skill_discovery')),
    },
  };
}

export function agentMcpServers(value?: JsonValue) {
  return agentToolList(value).flatMap(entry => {
    const server = object(entry);
    return server?.type === 'mcp' && typeof server.server_label === 'string'
      ? [{ key: server.server_label, server, endpoint: typeof server.server_url === 'string' ? mcpEndpoint(server.server_url) : undefined }] : [];
  });
}

export function agentMcpAllows(server: JsonObject, toolName: string) {
  return agentMcpToolNames(server)?.includes(toolName) ?? true;
}

export const agentMcpToolFilter = (server: JsonObject) => object(server.allowed_tools);

export function agentMcpToolNames(server: JsonObject) {
  const names = Array.isArray(server.allowed_tools) ? server.allowed_tools : agentMcpToolFilter(server)?.tool_names;
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : undefined;
}

export function agentMcpAllowsDiscoveredTool(server: JsonObject, toolName: string, readOnly: boolean) {
  const filter = agentMcpToolFilter(server)?.read_only;
  return agentMcpAllows(server, toolName) && (typeof filter !== 'boolean' || filter === readOnly);
}

export function editAgentMcpAllowedTools(server: JsonObject, patch: { names?: readonly string[]; readOnly?: boolean }): JsonValue | undefined {
  const { tool_names, read_only, ...rest } = agentMcpToolFilter(server) ?? {};
  const names = Object.hasOwn(patch, 'names') ? patch.names : tool_names ?? agentMcpToolNames(server);
  const readOnly = Object.hasOwn(patch, 'readOnly') ? patch.readOnly || undefined : read_only;
  return readOnly != null || Object.keys(rest).length ? { ...rest, ...(readOnly != null && { read_only: readOnly }),
    ...(names !== undefined && { tool_names: names }) } : names;
}

function omitLegacyMcpFlags(server: JsonObject) {
  const { disabled, required, ...current } = server;
  return current;
}

export function withoutLegacyAgentMcpFlags(tools?: JsonValue) {
  const list = agentToolList(tools);
  const next = list.map(entry => {
    const server = object(entry);
    return server?.type === 'mcp' && ('disabled' in server || 'required' in server) ? omitLegacyMcpFlags(server) : entry;
  });
  return next.some((entry, i) => entry !== list[i]) ? next : tools;
}

export function patchAgentMcp(tools: JsonValue | undefined, key: string, patch?: Readonly<Record<string, JsonValue | undefined>>): readonly JsonValue[] {
  const list = agentToolList(tools);
  const index = list.findIndex(tool => object(tool)?.type === 'mcp' && object(tool)?.server_label === key);
  if (!patch) return list.filter((_, i) => i !== index);
  const descriptor: Record<string, JsonValue> = { ...object(list[index]) };
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) delete descriptor[field];
    else descriptor[field] = value;
  }
  const current = omitLegacyMcpFlags({ ...descriptor, type: 'mcp', server_label: key });
  return index < 0 ? [...list, current] : list.map((tool, i) => index === i ? current : tool);
}

export function agentSkillsTool(tools?: JsonValue) {
  return agentToolList(tools).map(object).find(tool => tool?.type === 'skills');
}

export function patchAgentSkills(tools: JsonValue | undefined, patch: JsonObject | { execution: 'server' | 'client' | undefined }): readonly JsonValue[] {
  const list = agentToolList(tools);
  const previous = agentSkillsTool(tools);
  const { execution, ...fields } = { ...previous, ...patch };
  const descriptor = { skills: [], ...fields, ...(execution !== undefined && { execution }), type: 'skills' };
  return previous ? list.map(tool => tool === previous ? descriptor : tool) : [...list, descriptor];
}
