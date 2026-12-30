import { asRecord } from './directMetrics.ts';
import { nativeHostedTool, nativeHostedToolChoice } from './nativeHostedTool.ts';
import type { NativeChatEndpoint } from './index.ts';
import type { Experimental_ExtractionField } from 'ai';

export type HostedExtraction = {
  type: 'extraction'; model?: string; fields: Record<string, Experimental_ExtractionField>;
  referenceDate?: string; reasoning?: 'provider-default' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxOutputTokens?: number;
};

type McpToolFilter = { tool_names?: readonly string[]; read_only?: boolean };
type HostedToolOptions = { allowed_callers?: readonly ('direct' | 'programmatic')[]; defer_loading?: boolean; async?: true };
type BuiltInApproval = { require_approval?: 'always' | 'never' };
export type HostedMcpCapabilities = { elicitation?: { form?: Record<string, never>; url?: Record<string, never> } };

export type HostedMcpTool = {
  type: 'mcp'; server_label: string; server_url: string; server_description?: string;
  capabilities?: HostedMcpCapabilities;
  allowed_tools?: readonly string[] | McpToolFilter;
  require_approval?: 'always' | 'never' | { always?: McpToolFilter; never?: McpToolFilter };
  headers?: Readonly<Record<string, string>>; authorization?: string; execution?: 'client' | 'server';
} & HostedToolOptions | { type: 'tool_search'; model?: string } | { type: 'wait'; max_wait_seconds?: number }
  | ({ type: 'resource_search'; model?: string } | { type: 'skill_discovery'; model?: string; allowed_tools?: { read_only?: boolean } }
    | { type: 'date_time' }) & HostedToolOptions & BuiltInApproval
  | { type: 'resource_read'; execution?: 'client' } | { type: 'file_read' } | HostedExtraction;

export function apiChatHostedMcp({ type, ...options }: HostedMcpTool) {
  return { name: type, inputSchema: { type: 'object', [type]: options } };
}

export function hostedSearchProviders(tools: readonly HostedMcpTool[]) {
  const resourcesAllowed = tools.some(tool => tool.type === 'resource_read' && (tool.execution == null || tool.execution === 'client'));
  return [...new Set(tools.flatMap(tool => {
    if (tool.type === 'resource_search' && !resourcesAllowed) return [];
    const provider = (tool.type === 'tool_search' || tool.type === 'resource_search' || tool.type === 'skill_discovery') && tool.model
      ? /^([a-z0-9-]+)\/.+$/u.exec(tool.model)?.[1] : undefined;
    return provider ? [provider] : [];
  }))];
}

export function apiChatHostedSearchProviders(tools: unknown) {
  return hostedSearchProviders(Array.isArray(tools) ? tools.flatMap<HostedMcpTool>(entry => {
    const tool = asRecord(entry);
    const type = tool?.name;
    if (type !== 'resource_read' && type !== 'tool_search' && type !== 'resource_search' && type !== 'skill_discovery') return [];
    const options = asRecord(asRecord(tool?.inputSchema)?.[type]);
    if (type === 'resource_read') return options && !Object.hasOwn(options, 'enabled') &&
      (options.execution == null || options.execution === 'client')
      ? [{ type, execution: options.execution ?? undefined }] : [];
    const model = options?.model;
    return typeof model === 'string' ? [{ type, model }] : [];
  }) : []);
}

export function apiChatExtractionModel(tools: unknown) {
  if (!Array.isArray(tools)) return;
  const tool = tools.find(item => asRecord(item)?.name === 'extraction' && asRecord(asRecord(item.inputSchema)?.extraction));
  return asRecord(asRecord(tool?.inputSchema)?.extraction)?.model;
}

export function apiChatHasHostedSkillDiscovery(tools: unknown) {
  return Array.isArray(tools) && tools.some(entry => {
    const tool = asRecord(entry);
    return tool?.name === 'skill_discovery' && !!asRecord(asRecord(tool.inputSchema)?.skill_discovery);
  });
}

export function withResponsesHostedMcp(body: RequestInit['body'], hostedMcp: readonly HostedMcpTool[], toolChoice: unknown) {
  return withNativeHostedMcp(body, '/v1/responses', hostedMcp, toolChoice);
}

export function withNativeHostedMcp(body: RequestInit['body'], endpoint: NativeChatEndpoint, hostedMcp: readonly HostedMcpTool[], toolChoice: unknown) {
  if (!hostedMcp.length || typeof body !== 'string') return body;
  const request = asRecord(JSON.parse(body));
  if (!request) return body;
  const tools = Array.isArray(request.tools) ? request.tools : [];
  const choice = hostedMcp.some(tool => tool.type !== 'resource_read' && tool.type !== 'extraction' && tool.type !== 'file_read') ? nativeHostedToolChoice(endpoint, toolChoice) : undefined;
  return JSON.stringify({ ...request, tools: [...tools, ...hostedMcp.map(({ type, ...options }) => nativeHostedTool(endpoint, type, options))],
    ...(choice && { tool_choice: choice }) });
}
