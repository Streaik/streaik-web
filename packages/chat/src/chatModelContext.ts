import type { ChatRoute, HostedMcpTool } from '@streaik/gateway';
import { formMcpCapabilities } from './agentMcpClient.ts';
import type { agentMcpServers } from './agentTools.ts';
import type { ChatSearchPreferences } from './chatPreferences.ts';
import type { McpTool } from './mcp.ts';
import { isObject, maxMcpServers, mcpEndpoint } from './mcpConfiguration.ts';
import type { McpServerRecord } from './mcpConfiguration.ts';
import { hostedToolConfigurationKey, toolOptions, wireToolOptions } from './toolConfiguration.ts';
import type { ToolCaller, ToolConfiguration } from './toolConfiguration.ts';

export type ChatExecution = 'client' | 'hosted' | 'provider';
export type ChatMcpServerOptions = {
  execution?: ChatExecution; formElicitation?: boolean;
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
  servers?: Record<string, ChatMcpServerOptions>;
};

const isExecution = (value: unknown): value is ChatExecution => value === 'client' || value === 'hosted' || value === 'provider';

type SettingsRecord = Pick<McpServerRecord, 'endpoint'> & Partial<Pick<McpServerRecord, 'id' | 'auth'>>;
export const chatMcpSettingsKey = ({ endpoint, id }: SettingsRecord) => id?.startsWith('plugin:') ? id : endpoint;

export function chatMcpExecution(settings: ChatModelContext | undefined, record: SettingsRecord, route?: string): ChatExecution {
  const mode = settings?.servers?.[chatMcpSettingsKey(record)]?.execution ?? settings?.execution;
  return route && record.auth !== 'oauth' && (mode === 'hosted' || mode === 'provider' && supportsProviderMcp(route)) ? mode : 'client';
}

export function chatMcpFormElicitation(options: ChatMcpServerOptions | undefined, fallback: boolean) {
  return options?.formElicitation ?? (formCapabilities(options?.capabilities) ? true : fallback);
}

export function allowsHostedMcpForm(options: ChatMcpServerOptions | undefined, hostedWait: boolean) {
  return !hostedWait && (!options?.allowedCallers || options.allowedCallers.includes('direct') && !options.allowedCallers.includes('programmatic'));
}

export function normalizeChatModelContext(value: unknown, installedEndpoints: readonly string[] = []): ChatModelContext | undefined {
  if (!isObject(value)) return;
  const legacyReadOnly = isObject(value.policy) && value.policy.readOnlyHint === true;
  const saved = isObject(value.servers) ? value.servers : {};
  // Attachments are session-only. Prioritize installed endpoints to retain the previous restriction on reattachment.
  const endpoints = new Set([...(legacyReadOnly ? installedEndpoints : []), ...Object.keys(saved)]);
  const servers = [...endpoints].flatMap(key => {
    const plugin = /^plugin:[^/\r\n]{1,140}\/[\s\S]{0,512}$/.test(key);
    const options = isObject(saved[key]) ? saved[key] : {};
    if ((!plugin && mcpEndpoint(key) !== key) || !isObject(options)) return [];
    const { allowedTools, requireApproval, execution, formElicitation } = options;
    const allowed = Array.isArray(allowedTools) ? [...new Set(allowedTools.filter((name): name is string =>
      typeof name === 'string' && /^[\w-]{1,64}$/.test(name)))].slice(0, 64) : undefined;
    const approval = requireApproval === 'always' || requireApproval === 'never' ? requireApproval : undefined;
    const { allowed_callers, defer_loading } = toolOptions({ allowed_callers: options.allowedCallers, defer_loading: options.deferLoading });
    const capabilities = formCapabilities(options.capabilities);
    const server: ChatMcpServerOptions = { ...(allowed && { allowedTools: allowed }), ...(!plugin && legacyReadOnly || options.readOnly === true ? { readOnly: true } : {}),
      ...(isExecution(execution) && { execution }), ...(typeof formElicitation === 'boolean' && { formElicitation }),
      ...(approval && { requireApproval: approval }),
      ...(allowed_callers?.length && { allowedCallers: allowed_callers }), ...(defer_loading !== undefined && { deferLoading: defer_loading }),
      ...(capabilities ? { capabilities } : options.async === true && { async: true }) };
    return Object.keys(server).length ? [[key, server] as const] : [];
  }).slice(0, maxMcpServers);
  const { execution } = value;
  const settings: ChatModelContext = {
    ...(isExecution(execution) && { execution }),
    ...(servers.length > 0 && { servers: Object.fromEntries(servers) }),
  };
  return Object.keys(settings).length ? settings : undefined;
}

export function browserMcpAllows(tool: McpTool, settings?: ChatModelContext) {
  const options = settings?.servers?.[chatMcpSettingsKey(tool.server)];
  return options?.allowedTools?.includes(tool.remoteName) !== false && (!options?.readOnly || tool.annotations?.readOnlyHint === true);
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
  servers: readonly { record: Pick<McpServerRecord, 'id' | 'title' | 'endpoint' | 'registryName'> & Partial<Pick<McpServerRecord, 'auth'>> }[],
  { route = '/api/chat', formElicitation = false, hostedWait = false, reservedLabels = [] }: {
    route?: string; formElicitation?: boolean; hostedWait?: boolean; reservedLabels?: readonly string[];
  } = {}): HostedServer[] {
  const labels = new Set(reservedLabels.map(label => label.toLowerCase()));
  return servers.flatMap<HostedServer>(({ record }) => {
    const mode = chatMcpExecution(settings, record, route);
    if (mode === 'client') return [];
    const hosted = mode === 'hosted';
    const { id, title, endpoint, registryName } = record;
    const base = hosted ? title : chatMcpSettingsKey(record) !== endpoint ? providerMcpLabel(title).slice(0, 54) : providerMcpLabel(registryName ?? id);
    let label = base;
    for (let index = 2; labels.has(label.toLowerCase()); index++) label = hosted ? `${base} (${index})` : `${base}_${index}`;
    labels.add(label.toLowerCase());
    const options = settings?.servers?.[chatMcpSettingsKey(record)];
    const forms = hosted && allowsHostedMcpForm(options, hostedWait) && chatMcpFormElicitation(options, formElicitation);
    const names = options?.allowedTools;
    const allowed = options?.readOnly === true ? { read_only: true, ...(names !== undefined && { tool_names: names }) } : names;
    return { type: 'mcp', server_label: label, server_url: endpoint,
      ...(!hosted && { execution: 'server' }),
      ...(options?.deferLoading !== undefined && { defer_loading: options.deferLoading }),
      ...(hosted && options?.allowedCallers?.length && { allowed_callers: options.allowedCallers }),
      ...(hosted && !forms && options?.async === true && { async: true }),
      ...(forms && { capabilities: formMcpCapabilities }),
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
