import type { McpOptions, McpRemoteHeader } from '@streaik/chat';
import { probeAnonymousMcp } from '@streaik/chat/mcp';
import type { EntraAuth } from './auth';

const resourceMetadata = '/.well-known/oauth-protected-resource';
const issuerMetadata = '/.well-known/oauth-authorization-server';
const exchangeGrant = 'urn:ietf:params:oauth:grant-type:token-exchange';
const accessTokenType = 'urn:ietf:params:oauth:token-type:access_token';
const fetchOptions = { redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' } as const;
type Auth = Pick<EntraAuth, 'getAccount' | 'sessionVersion' | 'mcpScopeFor' | 'mcpHeaders'>;

/** Recognize the runtime's bearer form, while keeping existing headerless installs working. */
export function acceptsManagedEntraMcpToken(headers: readonly McpRemoteHeader[]) {
  if (!headers.length) return true;
  const [header] = headers;
  if (headers.length !== 1 || !header || header.manualOnly || header.name.toLowerCase() !== 'authorization' ||
    header.isRequired !== true || header.isSecret !== true || header.value !== 'Bearer {access_token}' ||
    header.default !== undefined || header.choices !== undefined || !header.variables || Object.keys(header.variables).length !== 1) return false;
  const token = header.variables['access_token'];
  return token?.isSecret === true && token.isRequired === true && token.default === undefined && token.choices === undefined;
}

function isPinnedCustomPath(path: string) {
  const match = /^custom\/([a-z0-9]+(?:[-_.][a-z0-9]+)*)\/((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))$/.exec(path);
  return match !== null && match[1]!.length <= 80 && match[2]!.length <= 32;
}

export function withEntraMcpAuth(config: McpOptions | undefined, auth: Auth, clientId: string): McpOptions | undefined {
  if (!config?.base) return config;
  const headersFor = createEntraMcpHeaders(config.base, auth, clientId);
  const prefix = config.base.pathname.replace(/\/+$/, '') + '/';
  const managedManualEndpoint = (endpoint: string) => {
    const { pathname } = new URL(endpoint);
    return pathname.startsWith(prefix) && isPinnedCustomPath(pathname.slice(prefix.length));
  };
  const descriptorHeadersForEndpoint = (endpoint: string, signal?: AbortSignal, probeAnonymous?: boolean) =>
    auth.getAccount() ? headersFor(endpoint, signal, true, probeAnonymous) : undefined;
  return { ...config, headersForRemote: (headers, endpoint) => acceptsManagedEntraMcpToken(headers)
    ? { ready: !!auth.getAccount(), headers: signal => headersFor(endpoint, signal), challengeOnly: true, autoConnect: true,
        // Headerless installs can be public or older protected entries. A successful anonymous
        // discovery of this installed endpoint distinguishes them without probing OAuth metadata.
        descriptorHeaders: (signal, anonymousDiscovery, probeAnonymous) => !headers.length && anonymousDiscovery ? {}
          : headersFor(endpoint, signal, !headers.length, !headers.length && probeAnonymous) } : undefined,
    descriptorHeadersForEndpoint, managedManualEndpoint };
}

function json(url: string, init: RequestInit): Promise<Record<string, unknown>>;
function json(url: string, init: RequestInit, allowNotFound: boolean): Promise<Record<string, unknown> | undefined>;
async function json(url: string, init: RequestInit, allowNotFound = false) {
  const response = await fetch(url, { ...init, ...fetchOptions });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (allowNotFound && response.status === 404) return;
    throw new Error('Could not authenticate the MCP connection.');
  }
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid MCP OAuth response.');
  return value as Record<string, unknown>;
}

export function createEntraMcpHeaders(base: URL, auth: Auth, clientId: string) {
  const prefix = base.pathname.replace(/\/+$/, '');
  const origin = base.origin;
  const issuerBase = `${origin}${prefix}/oauth/`;
  const cache = new Map<string, { token: string; expiresAt: number }>();
  let current = -1;

  return async (endpoint: string, signal?: AbortSignal, allowPublic = false, probeAnonymous = false): Promise<HeadersInit> => {
    const revision = auth.sessionVersion();
    if (revision !== current) { cache.clear(); current = revision; }
    function active() {
      signal?.throwIfAborted();
      if (!auth.getAccount() || revision !== auth.sessionVersion()) throw new Error('Microsoft sign-in changed.');
    }
    active();
    const url = new URL(endpoint);
    const path = url.pathname.slice(prefix.length + 1);
    const supported = /^[a-z0-9-]+$/.test(path) || isPinnedCustomPath(path);
    if (url.origin !== origin || url.username || url.password || url.search || url.hash || endpoint !== url.href ||
      !url.pathname.startsWith(`${prefix}/`) || !supported) {
      throw new Error('The MCP endpoint is outside the configured Entra host.');
    }
    const saved = cache.get(endpoint);
    if (saved && saved.expiresAt > Date.now()) return { Authorization: `Bearer ${saved.token}` };

    if (probeAnonymous && await probeAnonymousMcp(endpoint, signal)) {
      active();
      return {};
    }
    active();
    const resource = await json(origin + resourceMetadata + url.pathname, { signal }, allowPublic && !probeAnonymous);
    active();
    // Public servers on the Entra host have no protected-resource document.
    if (!resource) return {};
    const issuers = resource.authorization_servers;
    if (resource.resource !== endpoint || !Array.isArray(issuers) || issuers.length !== 1 || typeof issuers[0] !== 'string' || !issuers[0].startsWith(issuerBase)) {
      throw new Error('Unexpected MCP protected-resource metadata.');
    }
    const issuer = issuers[0];
    const profile = issuer.slice(issuerBase.length);
    const scope = /^[a-z0-9][a-z0-9-]{0,39}$/.test(profile) ? auth.mcpScopeFor(profile) : undefined;
    if (!scope || !Array.isArray(resource.scopes_supported) || !resource.scopes_supported.includes(scope)) throw new Error('No trusted Entra scope for this MCP server.');

    const tokenEndpoint = `${issuer}/token`;
    const metadata = await json(`${origin}${issuerMetadata}${prefix}/oauth/${profile}`, { signal });
    if (metadata.issuer !== issuer || metadata.token_endpoint !== tokenEndpoint || !Array.isArray(metadata.grant_types_supported) ||
      !metadata.grant_types_supported.includes(exchangeGrant)) throw new Error('Unexpected MCP authorization server metadata.');
    active();

    const subject = new Headers(await auth.mcpHeaders(profile)).get('Authorization');
    active();
    if (!subject?.startsWith('Bearer ')) throw new Error('No Microsoft access token for the MCP server.');
    const result = await json(tokenEndpoint, { method: 'POST', signal, body: new URLSearchParams({
      grant_type: exchangeGrant, subject_token: subject.slice(7), subject_token_type: accessTokenType,
      resource: endpoint, client_id: clientId,
    }) });
    active();
    const { access_token: token, expires_in: expiresIn } = result;
    if (result.token_type !== 'Bearer' || result.issued_token_type !== accessTokenType || typeof token !== 'string' ||
      token.length > 24_000 || !/^mcp1\.[A-Za-z0-9_-]+$/.test(token) || typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new Error('Invalid MCP access token response.');
    }
    if (cache.size >= 32) cache.clear();
    cache.set(endpoint, { token, expiresAt: Date.now() + (Math.min(expiresIn, 900) - 30) * 1000 });
    return { Authorization: `Bearer ${token}` };
  };
}
