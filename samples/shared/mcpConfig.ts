import type { McpOptions, McpRemoteHeader } from '@streaik/chat';
import { normalizeGatewayBase } from '@streaik/gateway';

export type McpConfig = Pick<McpOptions, 'base' | 'registryUrl' | 'oauth'>;

// The registry marks Entra-only remotes explicitly; headerless anonymous remotes remain visible.
export const byokRegistryRemote: NonNullable<McpOptions['filterRegistryRemote']> = (_name, remote) => !remote.requiresEntra;

export function readMcpConfig(site: URL, base?: string, registry?: string, browserOAuth = false): McpConfig | undefined {
  if (!base?.trim() && !registry?.trim() && !browserOAuth) return;
  try {
    const registryUrl = registry?.trim() ? new URL(registry, site) : undefined;
    // Validate without applying the base URL's trailing-slash normalization to the list endpoint.
    if (registryUrl) normalizeGatewayBase(registryUrl.href, site.href);
    return { base: base?.trim() ? normalizeGatewayBase(base, site.href) : undefined, registryUrl,
      ...(browserOAuth && { oauth: { redirectUri: new URL('mcp-oauth-callback.html', site).href } }) };
  } catch { return undefined; }
}

// The Fakton sample still supports the legacy direct-Entra runtime.
export function acceptsEntraMcpToken(headers: readonly McpRemoteHeader[]): boolean {
  const [header] = headers;
  return headers.length === 0 || (headers.length === 1 && !!header && !header.manualOnly && header.name.toLowerCase() === 'authorization' &&
    header.default === undefined && (header.value === 'Bearer {access_token}' || (header.value === undefined && header.isSecret === true)));
}
