import type { ChatRoute, HostedMcpTool } from '@streaik/gateway';
import { agentMcpPolicy } from './agentMcpClient.ts';
import type { agentMcpServers } from './agentTools.ts';
import type { McpTool } from './mcp.ts';
import { isObject, maxMcpServers, mcpEndpoint } from './mcpConfiguration.ts';
import type { McpServerRecord } from './mcpConfiguration.ts';
import { toolOptions } from './toolConfiguration.ts';
import type { ToolCaller } from './toolConfiguration.ts';

export type ChatExecution = 'client' | 'hosted' | 'provider';
export type McpPolicyFlag = keyof typeof agentMcpPolicy;
export type McpPolicy = Partial<Record<McpPolicyFlag, boolean>>;
export type ChatMcpServerOptions = {
  allowedTools?: readonly string[]; readOnly?: true; requireApproval?: 'always' | 'never';
  allowedCallers?: readonly ToolCaller[]; deferLoading?: boolean;
};
export type ChatModelContext = {
  execution?: ChatExecution;
  policy?: McpPolicy;
  servers?: Record<string, ChatMcpServerOptions>;
  toolSearch?: boolean;
  resourceSearch?: boolean;
};

// New policy settings must not change the tools available to existing browser chats.
export const browserMcpPolicy: Required<McpPolicy> = {
  openWorldHint: true, destructiveHint: true, readOnlyHint: false, idempotentHint: false,
};
export const mcpPolicyFlags = Object.keys(agentMcpPolicy) as McpPolicyFlag[];

export function normalizeChatModelContext(value: unknown): ChatModelContext | undefined {
  if (!isObject(value)) return;
  const policy = isObject(value.policy) ? value.policy : {};
  const flags = mcpPolicyFlags.flatMap(flag => typeof policy[flag] === 'boolean' && policy[flag] !== browserMcpPolicy[flag]
    ? [[flag, policy[flag]] as const] : []);
  const servers = Object.entries(isObject(value.servers) ? value.servers : {}).slice(0, maxMcpServers).flatMap(([endpoint, options]) => {
    if (mcpEndpoint(endpoint) !== endpoint || !isObject(options)) return [];
    const { allowedTools, readOnly, requireApproval } = options;
    const allowed = Array.isArray(allowedTools) ? [...new Set(allowedTools.filter((name): name is string =>
      typeof name === 'string' && /^[\w-]{1,64}$/.test(name)))].slice(0, 64) : undefined;
    const approval = requireApproval === 'always' || requireApproval === 'never' ? requireApproval : undefined;
    const { allowed_callers, defer_loading } = toolOptions({ allowed_callers: options.allowedCallers, defer_loading: options.deferLoading });
    const server: ChatMcpServerOptions = { ...(allowed && { allowedTools: allowed }), ...(readOnly === true && { readOnly }),
      ...(approval && { requireApproval: approval }),
      ...(allowed_callers?.length && { allowedCallers: allowed_callers }), ...(defer_loading !== undefined && { deferLoading: defer_loading }) };
    return Object.keys(server).length ? [[endpoint, server] as const] : [];
  });
  const { execution, toolSearch, resourceSearch } = value;
  const settings: ChatModelContext = {
    ...(execution === 'client' || execution === 'hosted' || execution === 'provider' ? { execution } : {}),
    ...(flags.length > 0 && { policy: Object.fromEntries(flags) }),
    ...(servers.length > 0 && { servers: Object.fromEntries(servers) }),
    ...(toolSearch === true && { toolSearch: true }),
    ...(resourceSearch === true && { resourceSearch: true }),
  };
  return Object.keys(settings).length ? settings : undefined;
}

export function browserMcpAllows(tool: McpTool, settings?: ChatModelContext) {
  const allowed = settings?.servers?.[tool.server.endpoint]?.allowedTools;
  if (allowed && !allowed.includes(tool.remoteName)) return false;
  const { annotations } = tool;
  const policy = { ...browserMcpPolicy, ...settings?.policy };
  const readOnly = annotations?.readOnlyHint === true;
  return (!policy.readOnlyHint || readOnly)
    && (readOnly || ((!policy.idempotentHint || annotations?.idempotentHint === true)
      && (policy.destructiveHint || annotations?.destructiveHint !== true)))
    && (policy.openWorldHint || annotations?.openWorldHint !== true);
}

export function hostedMcpRoute(route: ChatRoute) {
  return route.mode === 'gateway' ? route.endpoint : undefined;
}

export const supportsProviderMcp = (endpoint?: string) => endpoint === '/api/chat' || endpoint === '/v1/responses';

type HostedServer = Extract<HostedMcpTool, { type: 'mcp' }>;
type AgentMcpServer = ReturnType<typeof agentMcpServers>[number];

export function agentHostedMcp({ key, endpoint, server }: AgentMcpServer): HostedServer | undefined {
  if (server.execution !== 'server' || !endpoint) return;
  // Project only gateway MCP options. The gateway validates the option values. In
  // particular, agent execution "server" must NOT become provider execution "server".
  return { type: 'mcp', server_label: key, server_url: endpoint,
    server_description: server.server_description as HostedServer['server_description'],
    allowed_tools: server.allowed_tools as HostedServer['allowed_tools'],
    require_approval: server.require_approval as HostedServer['require_approval'],
    allowed_callers: server.allowed_callers as HostedServer['allowed_callers'],
    defer_loading: server.defer_loading as HostedServer['defer_loading'] };
}

export function hostedMcpDefers(options: ChatMcpServerOptions | undefined, hostedToolSearch: boolean, localToolSearch: boolean) {
  // Existing servers follow the global switch until explicitly configured.
  return !localToolSearch && (options?.deferLoading ?? hostedToolSearch);
}

// Registry names can contain dots and slashes; upstream labels cannot.
function providerMcpLabel(name: string) {
  const label = name.replace(/[^A-Za-z0-9_-]+/g, '_');
  return /^[A-Za-z]/.test(label) ? label : `mcp_${label}`;
}

export function chatHostedMcp(settings: ChatModelContext | undefined,
  servers: readonly { record: Pick<McpServerRecord, 'id' | 'title' | 'endpoint' | 'registryName'> }[],
  localToolSearch = false): HostedMcpTool[] {
  if ((settings?.execution !== 'hosted' && settings?.execution !== 'provider') || !servers.length) return [];
  const hosted = settings.execution === 'hosted';
  const hostedToolSearch = hosted && settings.toolSearch === true && !localToolSearch;
  const labels = new Set<string>();
  const tools: HostedMcpTool[] = servers.map(({ record: { id, title, endpoint, registryName } }) => {
    const base = hosted ? title : providerMcpLabel(registryName ?? id);
    let label = base;
    for (let index = 2; labels.has(label.toLowerCase()); index++) label = hosted ? `${base} (${index})` : `${base}_${index}`;
    labels.add(label.toLowerCase());
    const options = settings.servers?.[endpoint];
    const names = options?.allowedTools;
    const allowed = options?.readOnly === true ? { read_only: true, ...(names !== undefined && { tool_names: names }) } : names;
    return { type: 'mcp', server_label: label, server_url: endpoint,
      ...(!hosted && { execution: 'server' }),
      ...(hosted && hostedMcpDefers(options, hostedToolSearch, localToolSearch) && { defer_loading: true }),
      ...(hosted && options?.allowedCallers?.length && { allowed_callers: options.allowedCallers }),
      ...(allowed !== undefined && { allowed_tools: allowed }),
      ...(options?.requireApproval && { require_approval: options.requireApproval }) };
  });
  if (hostedToolSearch) tools.push({ type: 'tool_search' });
  if (hosted && settings.resourceSearch) tools.push({ type: 'resource_search' });
  return tools;
}

/** Make a wire-only copy so credentials do not enter turn state or review metadata. */
export async function withMcpHeaders(tools: readonly HostedMcpTool[], headersFor: (endpoint: string, label: string, hosted: boolean) => HeadersInit | Promise<HeadersInit>) {
  const result: HostedMcpTool[] = [];
  // Resolve sequentially: several servers can use the same interactive sign-in session.
  for (const tool of tools) {
    if (tool.type !== 'mcp') { result.push(tool); continue; }
    const headers = Object.fromEntries(new Headers(await headersFor(tool.server_url, tool.server_label, tool.execution !== 'server')));
    result.push(Object.keys(headers).length ? { ...tool, headers } : tool);
  }
  return result;
}
