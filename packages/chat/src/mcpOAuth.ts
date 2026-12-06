import { mcpEndpoint } from './mcpConfiguration.ts';

export type McpOAuthOptions = {
  /** Exact same-origin callback, configured for the deployed app. */
  redirectUri: string;
  /** Optional public client registrations, keyed by exact OAuth issuer. No client secrets. */
  publicClients?: Readonly<Record<string, string>>;
  /** Optional public HTTPS Client ID Metadata Document, hosted by the app operator. */
  clientMetadataUrl?: string;
};

type Sdk = typeof import('@modelcontextprotocol/client');
type Metadata = NonNullable<Awaited<ReturnType<Sdk['discoverOAuthServerInfo']>>['authorizationServerMetadata']>;
type Tokens = Awaited<ReturnType<Sdk['exchangeAuthorization']>>;
type Binding = { resource: string; issuer: string; metadata: Metadata; clientId: string };
type Grant = Binding & { token: string; refresh?: string; expiresAt: number };
const network = { redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' } as const;
const scopePattern = /^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/;
const statePattern = /^[a-f0-9]{64}$/;
const callbackChannel = (state: string) => `streaik.mcp.oauth:${state}`;

function webUrl(value: string | URL) {
  const raw = String(value);
  if (raw.length > 2048 || /[\s\\#]/.test(raw)) throw new Error('Invalid MCP OAuth URL.');
  const url = new URL(raw);
  if (url.username || url.password || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
    throw new Error('MCP OAuth requires HTTPS.');
  return url;
}

function oauthFetch(signal: AbortSignal): NonNullable<Parameters<Sdk['discoverOAuthServerInfo']>[1]>['fetchFn'] {
  return (input, init) => {
    webUrl(input instanceof Request ? input.url : input);
    return fetch(input, { ...init, ...network, signal });
  };
}

export async function prepareMcpOAuth(endpoint: string, challenge: Response, options: McpOAuthOptions, state: string, signal: AbortSignal) {
  if (mcpEndpoint(endpoint) !== endpoint || challenge.status !== 401 || !statePattern.test(state))
    throw new Error('The server did not offer MCP OAuth.');
  webUrl(options.redirectUri);
  const sdk = await import('@modelcontextprotocol/client');
  const header = challenge.headers.get('WWW-Authenticate');
  if (header && !/(?:^|,)\s*Bearer(?:\s|,|$)/i.test(header)) throw new Error('The server did not offer Bearer authentication.');
  const { resourceMetadataUrl, scope: challengedScope } = sdk.extractWWWAuthenticateParams(challenge);
  if (resourceMetadataUrl) webUrl(resourceMetadataUrl);
  const fetchFn = oauthFetch(signal);
  const { authorizationServerMetadata: metadata, authorizationServerUrl: issuer, resourceMetadata } =
    await sdk.discoverOAuthServerInfo(endpoint, { resourceMetadataUrl, fetchFn });
  if (!resourceMetadata || mcpEndpoint(resourceMetadata.resource) !== endpoint || !resourceMetadata.authorization_servers?.includes(issuer) ||
      !metadata || metadata.issuer !== issuer || !metadata.authorization_endpoint || !metadata.token_endpoint ||
      !metadata.code_challenge_methods_supported?.includes('S256') || !metadata.response_types_supported.includes('code') ||
      (metadata.grant_types_supported && !metadata.grant_types_supported.includes('authorization_code')) ||
      (metadata.token_endpoint_auth_methods_supported && !metadata.token_endpoint_auth_methods_supported.includes('none')) ||
      (resourceMetadata.bearer_methods_supported && !resourceMetadata.bearer_methods_supported.includes('header')))
    throw new Error('This MCP server did not advertise a supported public OAuth flow.');
  webUrl(issuer);
  webUrl(metadata.authorization_endpoint);
  webUrl(metadata.token_endpoint);
  const scope = challengedScope ?? resourceMetadata.scopes_supported?.join(' ');
  if (scope && (scope.length > 2048 || !scopePattern.test(scope))) throw new Error('Invalid MCP OAuth scopes.');
  const resource = resourceMetadata.resource;
  let clientId = options.publicClients && Object.hasOwn(options.publicClients, issuer) ? options.publicClients[issuer] : undefined;
  if (!clientId && metadata.client_id_metadata_document_supported && options.clientMetadataUrl) {
    const document = webUrl(options.clientMetadataUrl);
    if (document.protocol !== 'https:' || document.pathname === '/') throw new Error('Invalid MCP OAuth client metadata URL.');
    clientId = document.href;
  }
  if (!clientId && metadata.registration_endpoint) {
    webUrl(metadata.registration_endpoint);
    const registered = await sdk.registerClient(issuer, { metadata, fetchFn, scope, clientMetadata: {
      client_name: 'Streaik Web', redirect_uris: [options.redirectUri], token_endpoint_auth_method: 'none',
      response_types: ['code'], grant_types: metadata.grant_types_supported?.includes('refresh_token') ? ['authorization_code', 'refresh_token'] : ['authorization_code'],
    } });
    if (registered.client_secret || (registered.token_endpoint_auth_method && registered.token_endpoint_auth_method !== 'none'))
      throw new Error('This issuer requires a confidential OAuth client.');
    clientId = registered.client_id;
  }
  if (!clientId || clientId.length > 2048) throw new Error('No public OAuth client registration is configured for this issuer.');
  const binding: Binding = { issuer, metadata, resource, clientId };
  const start = await sdk.startAuthorization(issuer, { metadata, resource, scope, state,
    clientInformation: clientInformation(binding), redirectUrl: options.redirectUri });
  return { ...start, binding, state, redirectUri: options.redirectUri };
}

function clientInformation(binding: Binding) {
  return { client_id: binding.clientId, token_endpoint_auth_method: 'none' as const };
}

function grant(binding: Binding, tokens: Tokens, previousRefresh?: string): Grant {
  const bearer = tokens.access_token;
  if (tokens.token_type.toLowerCase() !== 'bearer' || bearer.length > 24_000 || !/^[A-Za-z0-9._~+/-]+=*$/.test(bearer) ||
      (tokens.expires_in !== undefined && (!Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0)))
    throw new Error('The MCP issuer returned an invalid Bearer token.');
  const refresh = tokens.refresh_token ?? previousRefresh;
  return { ...binding, token: bearer, refresh: refresh && refresh.length <= 24_000 ? refresh : undefined,
    expiresAt: tokens.expires_in === undefined ? Infinity : Date.now() + tokens.expires_in * 1000 };
}

export async function finishMcpOAuth(start: Awaited<ReturnType<typeof prepareMcpOAuth>>, query: URLSearchParams, signal: AbortSignal) {
  const sdk = await import('@modelcontextprotocol/client');
  const code = query.get('code');
  if (query.getAll('state').length !== 1 || query.get('state') !== start.state || query.getAll('iss').length > 1 ||
      query.getAll('code').length !== 1 || !code || code.length > 8192 || query.has('error'))
    throw new Error('MCP sign-in was cancelled or could not be verified.');
  signal.throwIfAborted();
  const { binding } = start;
  return grant(binding, await sdk.exchangeAuthorization(binding.issuer, { metadata: binding.metadata,
    clientInformation: clientInformation(binding), codeVerifier: start.codeVerifier, redirectUri: start.redirectUri,
    authorizationCode: code, iss: query.get('iss') ?? undefined, resource: binding.resource, fetchFn: oauthFetch(signal),
  }));
}

/** The popup has no opener. Only return the authorization response over a random same-origin channel. */
export function relayMcpOAuthCallback(query: URLSearchParams) {
  const state = query.get('state');
  if (!state || !statePattern.test(state) || query.getAll('state').length !== 1 || query.toString().length > 16_384) return;
  const channel = new BroadcastChannel(callbackChannel(state));
  channel.postMessage(query.toString());
  channel.close();
}

function waitForCallback(state: string, signal: AbortSignal) {
  return new Promise<URLSearchParams>((resolve, reject) => {
    signal.throwIfAborted();
    const channel = new BroadcastChannel(callbackChannel(state));
    const close = () => { channel.close(); signal.removeEventListener('abort', abort); };
    const abort = () => { close(); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    channel.onmessage = ({ data }) => {
      if (typeof data !== 'string' || data.length > 16_384) return;
      const query = new URLSearchParams(data);
      if (query.get('state') !== state) return;
      close();
      resolve(query);
    };
  });
}

/** Memory-only grants, one controller per app profile/session, with no provider or registry access. */
export function createMcpOAuthConnections(options: McpOAuthOptions) {
  type Connection = { life: AbortController; grant?: Grant; refresh?: Promise<Grant> };
  const connections = new Map<string, Connection>();
  const disconnect = (endpoint: string) => { connections.get(endpoint)?.life.abort(); connections.delete(endpoint); };
  return {
    disconnect,
    clear: () => { for (const endpoint of connections.keys()) disconnect(endpoint); },
    connected: (endpoint: string) => {
      const current = connections.get(endpoint)?.grant;
      return !!current && (current.expiresAt > Date.now() || !!current.refresh);
    },
    async connect(endpoint: string, probe: (signal: AbortSignal) => Promise<Response>) {
      const callback = webUrl(options.redirectUri);
      if (callback.origin !== location.origin || callback.search) throw new Error('Invalid MCP OAuth callback configuration.');
      // Open synchronously from the user gesture, before discovery or registration.
      const popup = window.open('about:blank', '_blank', 'popup');
      if (!popup) throw new Error('Allow popups to sign in to the MCP server.');
      popup.opener = null;
      disconnect(endpoint);
      const life = new AbortController();
      const entry: Connection = { life };
      connections.set(endpoint, entry);
      const signal = AbortSignal.any([life.signal, AbortSignal.timeout(300_000)]);
      try {
        const state = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
        const setup = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
        const start = await prepareMcpOAuth(endpoint, await probe(setup), options, state, setup);
        signal.throwIfAborted();
        if (popup.closed) throw new Error('The MCP sign-in window was closed.');
        const response = waitForCallback(state, signal);
        void response.catch(() => {});
        popup.location.replace(start.authorizationUrl.href);
        entry.grant = await finishMcpOAuth(start, await response, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
        signal.throwIfAborted();
      } catch (error) {
        if (connections.get(endpoint) === entry) disconnect(endpoint);
        throw error;
      } finally { popup.close(); }
    },
    async authorization(endpoint: string, signal: AbortSignal) {
      const entry = connections.get(endpoint);
      let current = entry?.grant;
      if (!entry || !current) return;
      const active = AbortSignal.any([entry.life.signal, signal]);
      active.throwIfAborted();
      if (current.refresh && current.expiresAt - Date.now() <= 30_000) {
        const saved = current;
        entry.refresh ??= (async () => {
          const sdk = await import('@modelcontextprotocol/client');
          const token = await sdk.refreshAuthorization(saved.issuer, { metadata: saved.metadata,
            clientInformation: clientInformation(saved), refreshToken: saved.refresh!, resource: saved.resource,
            fetchFn: oauthFetch(AbortSignal.any([entry.life.signal, AbortSignal.timeout(15_000)])),
          });
          entry.life.signal.throwIfAborted();
          return entry.grant = grant(saved, token, saved.refresh);
        })().catch(() => {
          if (connections.get(endpoint) === entry) disconnect(endpoint);
          throw new Error('Reconnect the MCP server to continue.');
        }).finally(() => { entry.refresh = undefined; });
        current = await entry.refresh;
      }
      active.throwIfAborted();
      return current.expiresAt > Date.now() ? `Bearer ${current.token}` : undefined;
    },
  };
}

