import type { McpOptions } from '@streaik/chat';
import type { EntraAuth } from './auth';
import { acceptsManagedEntraMcpToken } from './mcpAuth.ts';

const telemetry = 'ai-telemetry';
const gatewayMcpPaths = ['ai-responses', 'ai-chatcompletions', 'ai-messages', 'ai-images', telemetry] as const;
type GatewayAuth = Pick<EntraAuth, 'getAccount' | 'headers' | 'sessionVersion'>;

function atBase(base: URL, path: string) {
  const url = new URL(base.origin);
  url.pathname = `${base.pathname.replace(/\/+$/, '')}/${path}`;
  return url;
}

export function withEntraGatewayMcpAuth(config: McpOptions | undefined, base: URL, auth: GatewayAuth,
  agents?: { base: URL; headers?: GatewayAuth['headers'] }): McpOptions {
  const endpoints = new Map(gatewayMcpPaths.map(id => [atBase(base, id).href, auth.headers]));
  if (agents?.headers) {
    const endpoint = atBase(agents.base, telemetry).href;
    if (!endpoints.has(endpoint)) endpoints.set(endpoint, agents.headers);
  }
  const hostRegistryUrls = [...(config?.hostRegistryUrls ?? []), atBase(base, 'v0.1/servers'),
    ...(agents ? [atBase(agents.base, 'v0.1/servers')] : [])];

  return { ...config, hostRegistryUrls, headersForExactEndpoint: (declarations, endpoint) => {
    const headersFor = endpoints.get(endpoint);
    if (!headersFor) return config?.headersForExactEndpoint?.(declarations, endpoint);
    if (!acceptsManagedEntraMcpToken(declarations)) return;
    return { ready: !!auth.getAccount(), managedEntra: true, challengeOnly: true, autoConnect: true, headers: async signal => {
      signal?.throwIfAborted();
      const revision = auth.sessionVersion();
      if (!auth.getAccount()) throw new Error('Sign in to connect to the MCP server.');
      const headers = await headersFor();
      signal?.throwIfAborted();
      if (revision !== auth.sessionVersion() || !auth.getAccount()) throw new Error('Microsoft sign-in changed.');
      return headers;
    } }; // Intentionally no descriptor headers: never hand a host JWT to an upstream executor.
  } };
}
