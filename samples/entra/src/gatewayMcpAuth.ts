import type { McpOptions } from '@streaik/chat';
import type { EntraAuth } from './auth';
import { acceptsManagedEntraMcpToken } from './mcpAuth.ts';

const gatewayMcpPaths = ['ai-responses', 'ai-chatcompletions', 'ai-messages', 'ai-images'] as const;
type GatewayAuth = Pick<EntraAuth, 'getAccount' | 'headers' | 'sessionVersion'>;

export function withEntraGatewayMcpAuth(config: McpOptions | undefined, base: URL, auth: GatewayAuth): McpOptions | undefined {
  if (!config?.registryUrl) return config;
  const prefix = base.pathname.replace(/\/+$/, '');
  const endpoints = new Set(gatewayMcpPaths.map(id => {
    const url = new URL(base.origin);
    url.pathname = `${prefix}/mcp/${id}`;
    return url.href;
  }));

  return { ...config, headersForExactEndpoint: (declarations, endpoint) => {
    if (!endpoints.has(endpoint) || !acceptsManagedEntraMcpToken(declarations)) return;
    return { ready: !!auth.getAccount(), challengeOnly: true, autoConnect: true, headers: async signal => {
      signal?.throwIfAborted();
      const revision = auth.sessionVersion();
      if (!auth.getAccount()) throw new Error('Sign in to connect to Gateway MCP.');
      const headers = await auth.headers();
      signal?.throwIfAborted();
      if (revision !== auth.sessionVersion() || !auth.getAccount()) throw new Error('Microsoft sign-in changed.');
      return headers;
    } }; // Intentionally no descriptor headers: never hand a Gateway JWT to an upstream executor.
  } };
}
