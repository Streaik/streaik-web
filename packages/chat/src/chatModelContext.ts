import type { ChatRoute, HostedMcpTool } from '@streaik/gateway';
import { agentMcpPolicy, formMcpCapabilities } from './agentMcpClient.ts';
import type { agentMcpServers } from './agentTools.ts';
import type { ChatSearchPreferences } from './chatPreferences.ts';
import type { McpTool } from './mcp.ts';
import { isObject, maxMcpServers, mcpEndpoint } from './mcpConfiguration.ts';
import type { McpServerRecord } from './mcpConfiguration.ts';
import { hostedToolConfigurationKey, toolOptions, wireToolOptions } from './toolConfiguration.ts';
import type { ToolCaller, ToolConfiguration } from './toolConfiguration.ts';

export type ChatExecution = 'client' | 'hosted' | 'provider';
export type McpPolicyFlag = keyof typeof agentMcpPolicy;
export type McpPolicy = Partial<Record<McpPolicyFlag, boolean>>;
export type ChatMcpServerOptions = {
  allowedTools?: readonly string[]; readOnly?: true; requireApproval?: 'always' | 'never';
  allowedCallers?: readonly ToolCaller[]; deferLoading?: boolean; async?: true;
  capabilities?: Extract<HostedMcpTool, { type: 'mcp' }>['capabilities'];
};

export { formMcpCapabilities } from './agentMcpClient.ts';

function formCapabilities(value: unknown) {
  if (!isObject(value) || !isObject(value.elicitation) || !isObject(value.elicitation.form) || Object.keys(value.elicitation.form).length) return;
  return formMcpCapabilities;
}
export type ChatModelContext = {
  execution?: ChatExecution;
  policy?: McpPolicy;
  servers?: Record<string, ChatMcpServerOptions>;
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
    const capabilities = formCapabilities(options.capabilities);
    const server: ChatMcpServerOptions = { ...(allowed && { allowedTools: allowed }), ...(readOnly === true && { readOnly }),
      ...(approval && { requireApproval: approval }),
      ...(allowed_callers?.length && { allowedCallers: allowed_callers }), ...(defer_loading !== undefined && { deferLoading: defer_loading }),
      ...(capabilities ? { capabilities } : options.async === true && { async: true }) };
    return Object.keys(server).length ? [[endpoint, server] as const] : [];
  });
  const { execution } = value;
  const settings: ChatModelContext = {
    ...(execution === 'client' || execution === 'hosted' || execution === 'provider' ? { execution } : {}),
    ...(flags.length > 0 && { policy: Object.fromEntries(flags) }),
    ...(servers.length > 0 && { servers: Object.fromEntries(servers) }),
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

export function supportsHostedWait(endpoint: string | undefined, model: string | undefined) {
  return model?.startsWith('openai/') && (endpoint === '/v1/responses' || endpoint === '/api/chat') ||
    model?.startsWith('anthropic/') && (endpoint === '/v1/messages' || endpoint === '/api/chat');
}

export function hostedAsyncRequestTools(tools: readonly HostedMcpTool[]) {
  if (tools.some(tool => tool.type === 'wait')) return tools;
  // A hosted job cannot hand off its handle to a client wait on a later request.
  return tools.map(tool => {
    if (!('async' in tool)) return tool;
    const { async: _async, ...definition } = tool;
    return definition;
  });
}

type HostedServer = Extract<HostedMcpTool, { type: 'mcp' }>;
type AgentMcpServer = ReturnType<typeof agentMcpServers>[number];

export function agentHostedMcp({ key, endpoint, server }: AgentMcpServer): HostedServer | undefined {
  if (server.execution !== 'server' || !endpoint) return;
  const capabilities = formCapabilities(server.capabilities);
  // Project only gateway MCP options. The gateway validates the option values. In
  // particular, agent execution "server" must NOT become provider execution "server".
  return { type: 'mcp', server_label: key, server_url: endpoint,
    server_description: server.server_description as HostedServer['server_description'],
    allowed_tools: server.allowed_tools as HostedServer['allowed_tools'],
    require_approval: server.require_approval as HostedServer['require_approval'],
    allowed_callers: server.allowed_callers as HostedServer['allowed_callers'],
    defer_loading: server.defer_loading as HostedServer['defer_loading'], ...(capabilities ? { capabilities } : server.async === true && { async: true }) };
}

// Registry names can contain dots and slashes; upstream labels cannot.
function providerMcpLabel(name: string) {
  const label = name.replace(/[^A-Za-z0-9_-]+/g, '_');
  return /^[A-Za-z]/.test(label) ? label : `mcp_${label}`;
}

export function chatHostedMcp(settings: ChatModelContext | undefined,
  servers: readonly { record: Pick<McpServerRecord, 'id' | 'title' | 'endpoint' | 'registryName'> }[]): HostedServer[] {
  if ((settings?.execution !== 'hosted' && settings?.execution !== 'provider') || !servers.length) return [];
  const hosted = settings.execution === 'hosted';
  const labels = new Set<string>();
  return servers.map(({ record: { id, title, endpoint, registryName } }) => {
    const base = hosted ? title : providerMcpLabel(registryName ?? id);
    let label = base;
    for (let index = 2; labels.has(label.toLowerCase()); index++) label = hosted ? `${base} (${index})` : `${base}_${index}`;
    labels.add(label.toLowerCase());
    const options = settings.servers?.[endpoint];
    const names = options?.allowedTools;
    const allowed = options?.readOnly === true ? { read_only: true, ...(names !== undefined && { tool_names: names }) } : names;
    return { type: 'mcp', server_label: label, server_url: endpoint,
      ...(!hosted && { execution: 'server' }),
      ...(options?.deferLoading !== undefined && { defer_loading: options.deferLoading }),
      ...(hosted && options?.allowedCallers?.length && { allowed_callers: options.allowedCallers }),
      ...(hosted && options?.async === true && { async: true }),
      ...(hosted && options?.capabilities && { capabilities: options.capabilities }),
      ...(allowed !== undefined && { allowed_tools: allowed }),
      ...(options?.requireApproval && { require_approval: options.requireApproval }) };
  });
}

export function chatHostedSearch(search: ChatSearchPreferences, hasHostedServers: boolean, config?: ToolConfiguration): HostedMcpTool[] {
  return ([['tool_search', search.toolSearch], ['resource_search', search.resourceSearch]] as const).flatMap<HostedMcpTool>(([type, settings]) => {
    if (!settings?.enabled || settings.execution !== 'hosted') return [];
    const model = settings.model ? { model: settings.model } : {};
    if (type === 'tool_search') return [{ type, ...model }];
    return hasHostedServers ? [{ type, ...model, ...wireToolOptions(config?.[hostedToolConfigurationKey(type)] ?? {}),
      ...(settings.require_approval && { require_approval: settings.require_approval }) }] : [];
  });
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
