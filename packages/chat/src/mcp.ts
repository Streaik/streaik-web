import type { Client, Tool } from '@modelcontextprotocol/client';
import type { McpOAuthOptions } from './mcpOAuth';
import { defaultMcpPreferences } from './mcpPreferences.ts';
import type { McpPreferences } from './mcpPreferences.ts';
import type { RequestElicitation } from './elicitation.ts';
import { publicWebUrl } from './favicons.ts';
import { isObject, mcpDeclarations, mcpEndpoint, mcpHasSecretHeaders, resolveMcpHeaders, validMcpHeaderName } from './mcpConfiguration.ts';
import type { McpRemoteHeader, McpServerRecord } from './mcpConfiguration.ts';
import { pluginRemoteUrl } from './agentPlugins.ts';
import { maxMcpImagePreviews, mcpImagePreview } from './toolOutputContent.ts';
import { mcpToolNameDigest } from './mcpToolNames.ts';
export type { McpRemoteHeader } from './mcpConfiguration.ts';

const revision = '2026-07-28';
const entraProtectedRemotes = 'net.streaik/entra-protected-remotes';

type RequestHeaders = (signal?: AbortSignal) => HeadersInit | Promise<HeadersInit>;
export type McpAppAuth = {
  ready: boolean;
  headers: RequestHeaders;
  /** Only trusted Entra adapters can supply a secret declared by the registry. */
  managedEntra?: true;
  challengeOnly?: boolean;
  /** This adapter can authenticate a catalog remote without an install or interactive sign-in. */
  autoConnect?: boolean;
  /** Override descriptor credentials, or opt in for a challenge-only adapter. */
  descriptorHeaders?: (signal?: AbortSignal, anonymousDiscovery?: boolean, probeAnonymous?: boolean) => ReturnType<RequestHeaders>;
};
export type McpOptions = {
  base?: URL;
  registryUrl?: URL;
  /** Additional, unpaged catalogs published by configured application hosts. */
  hostRegistryUrls?: readonly URL[];
  filterRegistryRemote?: (name: string, remote: McpCatalogServer['remotes'][number]) => boolean;
  headersForRemote?: (headers: readonly McpRemoteHeader[], endpoint: string) => McpAppAuth | undefined;
  /** Allow app authentication for specific manually added endpoints on the configured runtime. */
  managedManualEndpoint?: (endpoint: string) => boolean;
  oauth?: McpOAuthOptions;
  /** Adapter for explicitly configured endpoints outside the standalone runtime base. Must match full URLs. */
  headersForExactEndpoint?: (headers: readonly McpRemoteHeader[], endpoint: string) => McpAppAuth | undefined;
  /** Opt in to wire-only credentials for an uninstalled endpoint on the trusted runtime. */
  descriptorHeadersForEndpoint?: (endpoint: string, signal?: AbortSignal, probeAnonymous?: boolean) => ReturnType<RequestHeaders> | undefined;
};
export type McpServer = Pick<McpServerRecord, 'id' | 'title' | 'endpoint'> & {
  requestHeaders: RequestHeaders;
  challengeOnly?: boolean;
  portable?: { headers?: Record<string, string>; signal?: AbortSignal; managedAuth?: RequestHeaders; manualAuth?: boolean;
    oauthProbe?: (response: Response) => void; oauthRejected?: () => void };
};
export type McpTool = Pick<Tool, 'title' | 'description' | 'inputSchema' | 'outputSchema' | 'annotations'> & {
  server: McpServer; remoteName: string; settingsKey: string; nameDigest: string;
};
export type McpOutput = { text: string; images: string[] };
export type McpResource = Awaited<ReturnType<Client['listResources']>>['resources'][number];
export type McpResourceTemplate = Awaited<ReturnType<Client['listResourceTemplates']>>['resourceTemplates'][number];
export type McpPrompt = Awaited<ReturnType<Client['listPrompts']>>['prompts'][number];
type McpCompletionParams = Parameters<Client['complete']>[0];
export type McpCompletionReference = McpCompletionParams['ref'];
export const maxMcpArgumentLength = 2048;
class McpRequestError extends Error {}
export class McpAuthenticationRequired extends McpRequestError {
  constructor() { super('The MCP server requires credentials.'); }
}

export function mcpFailure(error: unknown): string {
  return error instanceof McpRequestError ? error.message : 'The MCP request could not be completed.';
}

export function mcpFailureOutput(error: unknown) {
  return { isError: true, content: [{ type: 'text', text: mcpFailure(error) }] } as const;
}
type McpCatalogIcon = { src: string; theme?: 'light' | 'dark' };
export type McpCatalogServer = { name: string; title: string; description?: string; version?: string; websiteUrl?: string;
  repositoryUrl?: string;
  icons: McpCatalogIcon[];
  remotes: Pick<McpServerRecord, 'endpoint' | 'declarations' | 'requiresEntra'>[] };

function catalogIcons(value: unknown): McpCatalogIcon[] {
  return Array.isArray(value) ? value.flatMap(icon => {
    if (!isObject(icon) || typeof icon.src !== 'string') return [];
    const src = icon.src.trim();
    if (!publicWebUrl(src) && !/^data:image\/[\w.+-]+(?:;[\w=.+-]+)*,/i.test(src)) return [];
    const theme = icon.theme === 'light' || icon.theme === 'dark' ? icon.theme : undefined;
    return [{ src, theme }];
  }) : [];
}

export function isMcpRuntime(endpoint: string, base?: URL) {
  if (!base || mcpEndpoint(endpoint) !== endpoint) return false;
  const url = new URL(endpoint);
  const root = base.pathname.replace(/\/+$/, '');
  return url.origin === base.origin && (url.pathname === root || url.pathname.startsWith(`${root}/`));
}

export function mcpAppAuth(options: McpOptions | undefined, server: Pick<McpServerRecord, 'source' | 'endpoint' | 'declarations'>) {
  if (server.declarations.some(header => header.manualOnly)) return;
  if (server.source === 'manual') {
    if (server.declarations.length || !isMcpRuntime(server.endpoint, options?.base) || !options?.managedManualEndpoint?.(server.endpoint)) return;
    return options.headersForRemote?.([], server.endpoint);
  }
  return trustedMcpAuth(options, server.endpoint, server.declarations);
}

type AuthRecord = Pick<McpServerRecord, 'source' | 'endpoint' | 'declarations' | 'requiresEntra' | 'auth' | 'extraNames'>;

export function mcpRecordAuth(options: McpOptions | undefined, record: AuthRecord) {
  if (record.requiresEntra || (record.auth === 'app' && mcpAppAuth(options, record)?.managedEntra)) return 'app';
  if (record.auth === 'oauth') return 'oauth';
  if (record.extraNames.length || mcpHasSecretHeaders(record.declarations)) return 'vault';
  return record.auth === 'app' ? 'app' : 'manual';
}

export function mcpOAuthEligible(options: McpOptions | undefined,
  server: Pick<McpServerRecord, 'endpoint' | 'source' | 'declarations' | 'requiresEntra'>) {
  return !!options?.oauth && !server.requiresEntra && !isMcpRuntime(server.endpoint, options.base) && !mcpAppAuth(options, server) &&
    server.declarations.every(header => !header.manualOnly && header.name.toLowerCase() === 'authorization');
}

export function mcpRegistryAuth(options: McpOptions | undefined, remote: McpCatalogServer['remotes'][number]) {
  return mcpRecordAuth(options, { ...remote, source: 'registry', auth: mcpAppAuth(options, { ...remote, source: 'registry' }) ? 'app' : 'manual', extraNames: [] });
}

function trustedMcpAuth(options: McpOptions | undefined, endpoint: string, declarations: readonly McpRemoteHeader[]) {
  if (mcpEndpoint(endpoint) !== endpoint) return;
  return options?.headersForExactEndpoint?.(declarations, endpoint) ??
    (isMcpRuntime(endpoint, options?.base) ? options?.headersForRemote?.(declarations, endpoint) : undefined);
}

/** Portable packages provide no auth metadata. Only the app's trusted configuration selects OBO. */
export function pluginMcpManagedAuth(options: McpOptions | undefined, endpoint: string) {
  const auth = trustedMcpAuth(options, endpoint, []);
  return auth?.ready && auth.autoConnect ? auth.headers : undefined;
}

export function agentCatalogMcpAuth(options: McpOptions | undefined, item: McpCatalogServer | undefined, endpoint: string) {
  const remote = item?.remotes.find(remote => remote.endpoint === endpoint);
  if (!remote || mcpEndpoint(endpoint) !== endpoint) return { state: 'unavailable' } as const;
  const { requiresEntra, declarations } = remote;
  const secret = mcpHasSecretHeaders(declarations);
  if (!requiresEntra && !secret) try {
    // Static and default headers are fine, but no profile secrets or user input are available here.
    resolveMcpHeaders(declarations, new Map(), []);
    return { state: 'connect', auth: 'manual', declarations } as const;
  } catch { /* Try a trusted, silent app adapter before asking for input. */ }

  const app = mcpAppAuth(options, { endpoint, declarations, source: 'registry' });
  if (secret && !requiresEntra && !app?.managedEntra) return { state: 'credentials' } as const;
  if (app?.autoConnect && app.ready) return { state: 'connect', auth: 'app', declarations } as const;
  return { state: requiresEntra || app?.autoConnect ? 'unavailable' : 'credentials' } as const;
}

export class McpDescriptorAuthUnsupported extends Error {}

export function mcpAppDescriptorHeaders(options: McpOptions | undefined, server: McpServerRecord, signal?: AbortSignal, anonymousDiscovery?: boolean, probeAnonymous?: boolean) {
  if (server.auth !== 'app') return;
  const auth = mcpAppAuth(options, server);
  if (!auth?.ready) return;
  if (auth.descriptorHeaders) return auth.descriptorHeaders(signal, anonymousDiscovery, probeAnonymous);
  // The existing adapter already supplies headers for this registry server. Do not
  // bypass an adapter that requires a challenge before releasing its credentials.
  if (auth.challengeOnly) throw new McpDescriptorAuthUnsupported();
  return auth.headers(signal);
}

export function preferredMcpRemote(remotes: McpCatalogServer['remotes'], options: McpOptions | undefined) {
  return remotes.find(remote => mcpAppAuth(options, { ...remote, source: 'registry' })?.ready) ??
    remotes.find(remote => isMcpRuntime(remote.endpoint, options?.base)) ?? remotes[0];
}

export function filterMcpCatalog(servers: McpCatalogServer[], filter: McpOptions['filterRegistryRemote']): McpCatalogServer[] {
  return filter ? servers.flatMap(server => {
    if (!server.remotes.length) return [server];
    const remotes = server.remotes.filter(remote => filter(server.name, remote));
    return remotes.length ? [{ ...server, remotes }] : [];
  }) : servers;
}

/** Prefer earlier catalogs for duplicate transports, even when registries use different server names. */
export function mergeMcpCatalogs(...catalogs: McpCatalogServer[][]): McpCatalogServer[] {
  const endpoints = new Set<string>();
  const withoutRemotes = new Set<string>();
  return catalogs.flatMap(catalog => catalog.flatMap(server => {
    if (!server.remotes.length) {
      if (withoutRemotes.has(server.name)) return [];
      withoutRemotes.add(server.name);
      return [server];
    }
    const remotes = server.remotes.filter(remote => {
      if (endpoints.has(remote.endpoint)) return false;
      endpoints.add(remote.endpoint);
      return true;
    });
    return remotes.length ? [{ ...server, remotes }] : [];
  }));
}

export async function fetchMcpCatalog(registryUrl: URL, signal: AbortSignal, cursor?: string) {
  const url = new URL(registryUrl);
  if (cursor) url.searchParams.set('cursor', cursor);
  const response = await fetch(url, {
    signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error('The MCP registry is unavailable.');
  const listing: unknown = await response.json();
  if (!isObject(listing) || !Array.isArray(listing.servers)) throw new Error('Invalid MCP registry response.');

  const servers: McpCatalogServer[] = [];
  const names = new Set<string>();
  for (const item of listing.servers) {
    if (!isObject(item) || !isObject(item.server)) continue;
    const { name, title, description, version, websiteUrl, repository, icons, remotes, _meta } = item.server;
    if (typeof name !== 'string' || !name.trim() || name.length > 240 || names.has(name)) continue;
    const protectedUrls = isObject(_meta) ? _meta[entraProtectedRemotes] : undefined;
    const protectedEndpoints = new Set(Array.isArray(protectedUrls) ? protectedUrls.flatMap(url => {
      const endpoint = typeof url === 'string' ? mcpEndpoint(url) : undefined;
      return endpoint ? [endpoint] : [];
    }) : []);
    const choices: McpCatalogServer['remotes'] = [];
    for (const remote of Array.isArray(remotes) ? remotes : []) {
      if (!isObject(remote) || remote.type !== 'streamable-http' || typeof remote.url !== 'string') continue;
      const endpoint = mcpEndpoint(remote.url);
      const declarations = mcpDeclarations(remote.headers);
      if (endpoint && declarations && !choices.some(remote => remote.endpoint === endpoint)) {
        choices.push({ endpoint, declarations, ...(protectedEndpoints.has(endpoint) ? { requiresEntra: true } : {}) });
      }
    }
    names.add(name);
    const repositoryUrl = isObject(repository) ? repository.url : undefined;
    servers.push({ name, title: (typeof title === 'string' && title.trim() || name.trim()).slice(0, 160),
      description: typeof description === 'string' ? description.slice(0, 1600) : undefined,
      websiteUrl: typeof websiteUrl === 'string' ? publicWebUrl(websiteUrl)?.href : undefined,
      repositoryUrl: typeof repositoryUrl === 'string' ? publicWebUrl(repositoryUrl)?.href : undefined, icons: catalogIcons(icons),
      version: typeof version === 'string' ? version.slice(0, 80) : undefined, remotes: choices });
  }
  const next = isObject(listing.metadata) ? listing.metadata.nextCursor : undefined;
  return { servers, cursor: typeof next === 'string' && next.length <= 2048 && next !== cursor ? next : undefined };
}

async function withClient<T>(server: McpServer, signal: AbortSignal, action: (client: Client, anonymous: boolean) => Promise<T>, elicit?: RequestElicitation): Promise<T> {
  const portable = server.portable;
  const endpoint = portable ? pluginRemoteUrl(server.endpoint) : mcpEndpoint(server.endpoint);
  if (!endpoint || endpoint !== server.endpoint) throw new Error('Invalid MCP endpoint.');
  if (portable?.signal) signal = AbortSignal.any([signal, portable.signal]);
  const { Client, ProtocolError, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  // Transport compatibility is independent of whether the app trusts this URL with managed credentials.
  const client = new Client({ name: 'Streaik Web', version: '1.0.0' }, {
    versionNegotiation: { mode: portable ? 'auto' : { pin: revision } },
    ...(elicit ? { capabilities: { elicitation: { form: {} } } } : {}),
  });
  if (elicit) client.setRequestHandler('elicitation/create', ({ params }, context) => {
    if (params.mode === 'url') throw new McpRequestError('URL elicitation is not supported yet.');
    return elicit(params, { title: server.title, origin: new URL(endpoint).origin }, AbortSignal.any([signal, context.mcpReq.signal]));
  });
  let sendCredentials = portable ? !!portable.manualAuth : !server.challengeOnly;
  let rejectedAuth = false;
  let managedHeaders: HeadersInit | undefined;
  const fixedHeaders = Object.entries(portable?.headers ?? {}).filter(([name]) => validMcpHeaderName(name));
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    ...(portable ? {} : { protocolVersion: revision }),
    requestInit: { redirect: 'error' },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      // Bind credentials to the configured origin AND exact server path. Never follow redirects.
      if (request.url !== endpoint || !(portable ? ['POST', 'GET', 'DELETE'].includes(request.method) : request.method === 'POST')) throw new Error('Unexpected MCP request.');
      if (portable) {
        const headers = new Headers(fixedHeaders);
        request.headers.forEach((value, key) => headers.set(key, value));
        const bounded = AbortSignal.any([request.signal, signal]);
        async function send(message: Request) {
          bounded.throwIfAborted();
          const auth = portable?.manualAuth ? await server.requestHeaders(bounded) : managedHeaders;
          if (auth) new Headers(auth).forEach((value, key) => { if (validMcpHeaderName(key)) headers.set(key, value); });
          bounded.throwIfAborted();
          return fetch(message, { headers, signal: bounded, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
        }
        const mayAuthenticate = request.method === 'POST' && !sendCredentials && !!portable.managedAuth;
        const canChallenge = mayAuthenticate && (request.headers.get('Mcp-Method') === 'server/discover' ||
          await request.clone().json().then(({ method }) => method === 'initialize' || method === 'server/discover', () => false));
        let response = await send(canChallenge ? request.clone() : request);
        if (canChallenge && response.status === 401 && /^Bearer(?:\s|$)/i.test(response.headers.get('WWW-Authenticate') ?? '')) {
          void response.body?.cancel().catch(() => {});
          rejectedAuth = true;
          managedHeaders = await portable.managedAuth?.(bounded);
          sendCredentials = true;
          response = await send(request);
        }
        if (request.method === 'POST') rejectedAuth = response.status === 401 || response.status === 403 && /\bBearer\b/i.test(response.headers.get('WWW-Authenticate') ?? '');
        if (response.status === 401) {
          portable.oauthProbe?.(response);
          portable.oauthRejected?.();
        }
        return response;
      }
      const headers = new Headers(request.headers);
      const canChallenge = !sendCredentials && headers.get('Mcp-Method') === 'server/discover';
      async function send(message: Request) {
        signal.throwIfAborted();
        if (sendCredentials) new Headers(await server.requestHeaders(signal)).forEach((value, key) => headers.set(key, value));
        if (headers.has('Mcp-Session-Id')) throw new Error('Stateful MCP sessions are not supported.');
        headers.set('Mcp-Protocol-Version', revision);
        signal.throwIfAborted();
        return fetch(message, { headers, signal: AbortSignal.any([request.signal, signal]), redirect: 'error', credentials: 'omit',
          cache: 'no-store', referrerPolicy: 'no-referrer' });
      }
      let response = await send(canChallenge ? request.clone() : request);
      if (canChallenge && response.status === 401 && /^Bearer(?:\s|$)/i.test(response.headers.get('WWW-Authenticate') ?? '')) {
        void response.body?.cancel().catch(() => {});
        sendCredentials = true;
        response = await send(request);
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        const method = headers.get('Mcp-Method');
        const operation = method === 'tools/call' ? 'tool call' : method === 'resources/read' ? 'resource read' : 'request';
        throw new McpRequestError(`The MCP endpoint rejected the ${operation} (HTTP ${response.status}).`);
      }
      if (response.headers.has('Mcp-Session-Id')) {
        void response.body?.cancel().catch(() => {});
        throw new Error('Stateful MCP sessions are not supported.');
      }
      return response;
    },
  });
  try {
    signal.throwIfAborted();
    await client.connect(transport, { signal });
    if (!portable && client.getNegotiatedProtocolVersion() !== revision) throw new Error('The required MCP revision is unavailable.');
    return await action(client, !sendCredentials);
  } catch (error) {
    if (signal.aborted && signal.reason?.name === 'TimeoutError') throw new McpRequestError('The MCP request timed out.');
    if (portable && rejectedAuth && !signal.aborted) throw new McpAuthenticationRequired();
    if (error instanceof ProtocolError) {
      // Preserve a bounded wire message, not the SDK stack or arbitrary JSON-RPC error data.
      const detail = error.message.slice(0, 4096).trim();
      throw new McpRequestError(detail || `The MCP endpoint returned an error (${error.code}).`);
    }
    throw error;
  } finally {
    if (portable && transport.sessionId && !signal.aborted) await transport.terminateSession().catch(() => {});
    await client.close();
  }
}

/** Run only the MCP handshake. No tool or credential request is sent. */
export async function probeMcpOAuth(endpoint: string, signal: AbortSignal): Promise<Response> {
  let challenge: Response | undefined;
  try {
    await withClient({ id: '', title: '', endpoint, requestHeaders: () => ({}),
      portable: { oauthProbe: response => { challenge ??= response; } } }, signal, () => Promise.resolve());
  } catch (error) {
    signal.throwIfAborted();
    if (challenge) return challenge;
    throw error;
  }
  throw new Error('The server did not request MCP OAuth credentials.');
}

/** Prove anonymous discovery without loading catalogs, invoking tools, sending credentials or following redirects. */
export async function probeAnonymousMcp(endpoint: string, signal?: AbortSignal): Promise<boolean> {
  const timeout = AbortSignal.timeout(5_000);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    return await withClient({ id: '', title: '', endpoint, requestHeaders: () => ({}) }, bounded, () => Promise.resolve(true));
  } catch {
    signal?.throwIfAborted();
    // Not proof of anonymous access. Let the configured auth adapter resolve credentials.
    return false;
  }
}

async function listMcpEntries<T>(fetchPage: (cursor?: string) => Promise<readonly [readonly T[], string?]>,
  key: (item: T) => string, accept: (item: T) => boolean = () => true): Promise<T[]> {
  const result = new Map<string, T>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 4; page++) {
    const [items, nextCursor] = await fetchPage(cursor);
    for (const item of items) {
      if (accept(item) && !result.has(key(item))) result.set(key(item), item);
      if (result.size === 64) return [...result.values()];
    }
    if (!nextCursor || nextCursor.length > 2048 || cursors.has(nextCursor)) break;
    cursors.add(nextCursor);
    cursor = nextCursor;
  }
  return [...result.values()];
}

function mcpResourceLists(client: Client, signal: AbortSignal, include: boolean) {
  return Promise.allSettled([
    include ? listMcpEntries(async cursor => {
      const { resources, nextCursor } = await client.listResources(cursor ? { cursor } : undefined, { signal });
      return [resources, nextCursor];
    }, (resource: McpResource) => resource.uri, resource => validMcpResourceUri(resource.uri)) : [],
    include ? listMcpEntries(async cursor => {
      const { resourceTemplates, nextCursor } = await client.listResourceTemplates(cursor ? { cursor } : undefined, { signal });
      return [resourceTemplates, nextCursor];
    }, (template: McpResourceTemplate) => template.uriTemplate, template => template.uriTemplate.length <= 8192) : [],
  ]).then(([resources, templates]) => ({ resources: resources.status === 'fulfilled' ? resources.value : [],
    resourceTemplates: templates.status === 'fulfilled' ? templates.value : [] }));
}

export function listMcpResources(server: McpServer, signal: AbortSignal) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  return withClient(server, bounded, client => mcpResourceLists(client, bounded, !!client.getServerCapabilities()?.resources));
}

export function discoverMcpServer(server: McpServer, signal: AbortSignal, includeResources = true) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  return withClient(server, bounded, async (client, anonymous) => {
    const caps = client.getServerCapabilities();
    const options = { signal: bounded };
    const toolsPromise = caps?.tools ? listMcpEntries(async cursor => {
        const { tools, nextCursor } = await client.listTools(cursor ? { cursor } : undefined, options);
        return [tools, nextCursor];
      }, (tool: Tool) => tool.name, tool => tool.name.length > 0 && tool.name.length <= 512 && !/[\u0000-\u001f\u007f]/.test(tool.name)) : [];
    const resourceLists = mcpResourceLists(client, bounded, includeResources && !!caps?.resources);
    const [toolsResult, , promptsResult] = await Promise.allSettled([
      toolsPromise,
      resourceLists,
      caps?.prompts ? listMcpEntries(async cursor => {
        const { prompts, nextCursor } = await client.listPrompts(cursor ? { cursor } : undefined, options);
        return [prompts, nextCursor];
      }, (prompt: McpPrompt) => prompt.name, prompt => prompt.name.length <= 512) : [],
    ]);
    signal.throwIfAborted();
    if (toolsResult.status === 'rejected' && !caps?.resources && !caps?.prompts) throw toolsResult.reason;
    const tools: McpTool[] = toolsResult.status === 'fulfilled' ? await Promise.all(toolsResult.value.map(async tool => {
      // Keep the historical name as a stable preference key, not a provider-facing name.
      const [settingsKey, nameDigest] = await Promise.all([legacyMcpToolKey(server.id, tool.name), mcpToolNameDigest(server.endpoint, tool.name)]);
      return { server, settingsKey, nameDigest, remoteName: tool.name, title: tool.title, description: tool.description,
        inputSchema: tool.inputSchema, outputSchema: tool.outputSchema, annotations: tool.annotations };
    })) : [];
    return { tools, anonymous, serverInfo: client.getServerVersion(), instructions: client.getInstructions(),
      hasResources: !!caps?.resources, hasPrompts: !!caps?.prompts, hasCompletions: !!caps?.completions,
      ...(caps?.resources && !includeResources && { resourcesDeferred: true }), ...await resourceLists,
      prompts: promptsResult.status === 'fulfilled' ? promptsResult.value : [], promptsFailed: promptsResult.status === 'rejected' };
  });
}

async function legacyMcpToolKey(serverId: string, toolName: string) {
  const name = `mcp_${serverId}_${toolName}`;
  const prefix = name.replace(/[^A-Za-z0-9_-]/g, '_');
  if (prefix === name && name.length <= 64) return name;
  // Hash the original pair so IDs with the same sanitized prefix still get distinct aliases.
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([serverId, toolName])));
  const suffix = Array.from(new Uint8Array(hash, 0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
  return `${prefix.slice(0, 64 - suffix.length - 1)}_${suffix}`;
}

export type McpDiscovery = Awaited<ReturnType<typeof discoverMcpServer>>;

export function completeMcpArgument(server: McpServer, params: McpCompletionParams, signal: AbortSignal) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  return withClient(server, bounded, async client => {
    if (!client.getServerCapabilities()?.completions) return [];
    const { completion } = await client.complete(params, { signal: bounded });
    return [...new Set(completion.values.slice(0, 100).filter(value =>
      value.length <= maxMcpArgumentLength && value.trim() && !/[\r\n]/.test(value)))];
  });
}

export function validMcpResourceUri(uri: unknown): uri is string {
  return typeof uri === 'string' && uri.length <= 8192 && /^[a-z][a-z\d+.-]*:[^\s]*$/i.test(uri);
}

export function mcpTemplateSlots(template: string): string[] | undefined {
  const slot = /\{([A-Za-z0-9_-]+)\}/g;
  if (/[{}]/.test(template.replace(slot, ''))) return;
  return [...new Set([...template.matchAll(slot)].map(match => match[1]))];
}

export function expandMcpResource(template: string, values: Record<string, string>): string {
  if (!mcpTemplateSlots(template)) throw new McpRequestError('This URI template is not supported.');
  const uri = template.replace(/\{([A-Za-z0-9_-]+)\}/g, (_, name: string) => {
    const value = Object.hasOwn(values, name) && values[name];
    if (!value || value.length > maxMcpArgumentLength) throw new McpRequestError('Fill in the resource template values.');
    return encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  });
  if (uri.length > 8192) throw new McpRequestError('The resource URI is too long.');
  return uri;
}

export function readMcpResource(server: McpServer, uri: string, signal: AbortSignal, elicit?: RequestElicitation,
  { cursor, limit }: { cursor?: string; limit?: number } = {}) {
  if (!validMcpResourceUri(uri)) throw new McpRequestError('Use an absolute MCP resource URI.');
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  return withClient(server, bounded, async client => {
    // A resource URI is an opaque RPC argument, not a browser fetch destination.
    const { contents, _meta } = await client.readResource({ uri, ...(cursor === undefined && limit === undefined ? {} : {
      _meta: { ...(cursor === undefined ? {} : { cursor }), ...(limit === undefined ? {} : { limit }) },
    }) }, { signal: bounded });
    const nextCursor = [_meta?.nextCursor, ...contents.map(content => content._meta?.nextCursor)].find(
      (value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096);
    return { contents, ...(nextCursor === undefined ? {} : { nextCursor }), ...mcpOutput(contents.map(content => 'text' in content ? { type: 'text', text: content.text }
      : { type: 'image', mimeType: content.mimeType, data: content.blob })) };
  }, elicit);
}

export function getMcpPrompt(server: McpServer, name: string, args: Record<string, string>, signal: AbortSignal, elicit?: RequestElicitation) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  return withClient(server, bounded, async client => {
    const { messages } = await client.getPrompt({ name, arguments: args }, { signal: bounded });
    // Like AI Happy, use the prompt as a user turn, never as trusted system instructions.
    return messages.flatMap(({ content }) => content.type === 'text' ? [content.text]
      : content.type === 'resource' && 'text' in content.resource ? [content.resource.text] : []).join('\n\n').slice(0, 128 * 1024);
  }, elicit);
}

function mcpOutput(content: readonly { type: string; text?: string; mimeType?: string; data?: string }[]): McpOutput {
  const text = content.flatMap(block => block.type === 'text' && block.text ? [block.text] : []).join('\n\n').slice(0, 128 * 1024);
  const images: string[] = [];
  for (const block of content) {
    if (block.type !== 'image') continue;
    const preview = mcpImagePreview(block.mimeType, block.data);
    if (preview) images.push(preview);
    if (images.length === maxMcpImagePreviews) break;
  }
  return { text, images };
}

export async function callMcpTool(tool: McpTool, input: unknown, signal: AbortSignal,
  preferences: McpPreferences = defaultMcpPreferences, elicit?: RequestElicitation) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new McpRequestError('The MCP tool input must be a JSON object.');
  const timeout = preferences.toolTimeoutMinutes * 60_000;
  const resetTimeoutOnProgress = preferences.resetTimeoutOnProgress;
  // Bound the whole operation, including time spent awaiting form input. The SDK's idle timeout applies per HTTP leg.
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(resetTimeoutOnProgress ? timeout * 2 : timeout)]);
  const result = await withClient(tool.server, bounded, client => client.callTool({
    name: tool.remoteName, arguments: input as Record<string, unknown>,
  }, { signal: bounded, timeout, resetTimeoutOnProgress, ...(resetTimeoutOnProgress ? { onprogress: () => {} } : {}) }),
  preferences.formElicitation ? elicit : undefined);
  // Keep result metadata in the transcript. Outbound tool results omit it.
  const { content, structuredContent, isError, _meta } = result;
  const output = { content, ...(structuredContent !== undefined && { structuredContent }), ...(isError !== undefined && { isError }),
    ...(_meta !== undefined && { _meta }) };
  return { output };
}
