import { InteractionRequiredAuthError, PublicClientApplication } from '@azure/msal-browser';
import type { AccountInfo, Configuration } from '@azure/msal-browser';
import { GatewayError } from '@streaik/gateway';

const guid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const delegatedScope = (value: string) => /^(api:\/\/|https:\/\/)[^\s]+\/[\w.-]+$/.test(value) && !value.endsWith('/.default');
const profileName = /^[a-z0-9][a-z0-9-]{0,39}$/;

type MsalClient = Pick<PublicClientApplication, 'initialize' | 'handleRedirectPromise' | 'getAllAccounts' | 'getActiveAccount' | 'setActiveAccount' | 'loginRedirect' | 'logoutRedirect' | 'clearCache' | 'acquireTokenSilent'>;
export const signInIncomplete = 'Microsoft sign-in did not complete. Reload the app to try again.';

export function readMcpScopes(value?: string): Record<string, string> | undefined {
  if (!value?.trim()) return;
  const scopes: unknown = JSON.parse(value);
  if (!scopes || typeof scopes !== 'object' || Array.isArray(scopes) || Object.entries(scopes).some(([profile, scope]) =>
    !profileName.test(profile) || typeof scope !== 'string' || !delegatedScope(scope))) throw new Error('Configure MCP scopes by profile.');
  return scopes as Record<string, string>;
}

export async function createEntraAuth(config: { tenantId: string; clientId: string; scope: string; agentScope?: string; mcpScope?: string; mcpScopes?: Record<string, string>; contentScopes?: string[] }, site: URL,
  createClient: (config: Configuration) => MsalClient = (options) => new PublicClientApplication(options),
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = globalThis.sessionStorage) {
  const { tenantId, clientId, scope, mcpScope } = config;
  if (!guid.test(tenantId) || !guid.test(clientId) || !delegatedScope(scope) || (mcpScope !== undefined && !delegatedScope(mcpScope))) {
    throw new Error('Configure the tenant ID, SPA client ID, and a delegated gateway API scope.');
  }
  const mcpScopes = new Map(Object.entries({ ...(mcpScope ? { default: mcpScope } : {}), ...config.mcpScopes }));
  if ([...mcpScopes].some(([profile, value]) => !profileName.test(profile) || !delegatedScope(value))) throw new Error('Configure MCP scopes by profile.');
  const scopes = [scope];
  const agentScope = config.agentScope && delegatedScope(config.agentScope) ? config.agentScope : undefined;
  const configuredContentScopes = [...new Set(config.contentScopes)];
  const resource = (value: string) => value.slice(0, value.lastIndexOf('/'));
  // MSAL can only acquire one resource's access token per request.
  const contentScopes = configuredContentScopes.every(value => delegatedScope(value) && resource(value) === resource(configuredContentScopes[0]))
    ? configuredContentScopes : [];
  const msal = createClient({
    auth: { clientId, authority: `https://login.microsoftonline.com/${tenantId}`, redirectUri: new URL('auth-redirect.html', site).href },
    cache: { cacheLocation: 'sessionStorage' },
  });
  const redirectKey = `streaik.entra.redirect:${clientId}:${tenantId}:${site.pathname}`;
  await msal.initialize();
  const transition = storage.getItem(redirectKey);
  const signedOut = transition === 'signed-out';
  let redirected;
  try {
    // The MSAL bridge returns to the page that started sign-in, including deep links.
    redirected = await msal.handleRedirectPromise();
  } catch {
    if (!signedOut) throw new GatewayError(signInIncomplete);
  } finally {
    if (transition) storage.removeItem(redirectKey);
  }
  const inTenant = (account: AccountInfo) => account.tenantId.toLowerCase() === tenantId.toLowerCase();
  if (redirected && !inTenant(redirected.account)) {
    throw new GatewayError('Sign in with an account in the configured Microsoft Entra tenant. Reload the app to try again.');
  }
  const known = msal.getAllAccounts().filter(inTenant);
  const previous = msal.getActiveAccount();
  const cached = known.find((item) => item.homeAccountId === previous?.homeAccountId) ?? (known.length === 1 ? known[0] : null);
  let current = signedOut ? null : redirected?.account ?? cached;
  if (current && !redirected) {
    try {
      const { accessToken } = await msal.acquireTokenSilent({ account: current, scopes });
      if (!accessToken) current = null;
    } catch (error) {
      if (!(error instanceof InteractionRequiredAuthError)) throw new GatewayError(signInIncomplete);
      current = null;
    }
  }
  let revision = 0;
  msal.setActiveAccount(current);
  if (!current && transition === 'sign-in') throw new GatewayError(signInIncomplete);

  return {
    clientId,
    signedOut,
    getAccount: () => current,
    sessionVersion: () => revision,
    hasAgentScope: !!agentScope,
    hasMcpScope: mcpScopes.size > 0,
    hasContentScopes: contentScopes.length > 0,
    mcpScopeFor: (profile: string) => mcpScopes.get(profile),
    async signIn() {
      storage.setItem(redirectKey, 'sign-in');
      try {
        // Optional APIs keep their separate silent token requests. Let Microsoft reuse an existing SSO session.
        await msal.loginRedirect({ scopes });
      } catch {
        throw new GatewayError(signInIncomplete);
      } finally {
        // If the browser stayed on this page, allow a retry on reload.
        storage.removeItem(redirectKey);
      }
    },
    async signOut() {
      const account = current;
      current = null;
      revision++;
      msal.setActiveAccount(null);
      if (!account) return;
      try {
        // Suppress automatic sign-in on the logout landing, even if another account is cached.
        storage.setItem(redirectKey, 'signed-out');
        await msal.logoutRedirect({ account, postLogoutRedirectUri: site.href });
      } catch {
        try {
          await msal.clearCache({ account });
          storage.removeItem(redirectKey);
        } catch { /* The current session has already been disarmed. */ }
        throw new GatewayError('Signed out of Streaik, but Microsoft sign-out could not be confirmed.');
      }
    },
    async headers(): Promise<HeadersInit> {
      const account = current;
      const started = revision;
      if (!account) throw new GatewayError('Sign in with Microsoft to use the gateway.');
      try {
        const { accessToken } = await msal.acquireTokenSilent({ account, scopes });
        if (started !== revision || !accessToken) throw new GatewayError('Reload the app to sign in again.');
        return { Authorization: `Bearer ${accessToken}` };
      } catch (error) {
        if (error instanceof GatewayError) throw error;
        if (error instanceof InteractionRequiredAuthError) throw new GatewayError('Your Microsoft session needs attention. Reload the app to sign in again.');
        throw new GatewayError('Could not obtain a gateway access token. Reload the app to try again.');
      }
    },
    async agentHeaders(): Promise<HeadersInit> {
      const account = current;
      const started = revision;
      if (!account || !agentScope) throw new GatewayError('Sign in with Microsoft and configure the agent API scope.');
      try {
        const { accessToken } = await msal.acquireTokenSilent({ account, scopes: [agentScope] });
        if (started !== revision || !accessToken) throw new Error();
        return { Authorization: `Bearer ${accessToken}` };
      } catch {
        throw new GatewayError('Could not obtain an agent access token. Check your agent API permissions or contact your administrator.');
      }
    },
    async mcpHeaders(profile = 'default'): Promise<HeadersInit> {
      const account = current;
      const started = revision;
      const mcpScope = mcpScopes.get(profile);
      if (!account || !mcpScope) throw new GatewayError('Sign in with Microsoft and configure the MCP API scope.');
      try {
        const { accessToken } = await msal.acquireTokenSilent({ account, scopes: [mcpScope] });
        if (started !== revision || !accessToken) throw new Error();
        return { Authorization: `Bearer ${accessToken}` };
      } catch {
        throw new GatewayError('Could not obtain an MCP access token. Check your MCP API permissions or contact your administrator.');
      }
    },
    async contentHeaders(session: number): Promise<HeadersInit> {
      const account = current;
      if (!account || session !== revision || !contentScopes.length) throw new GatewayError('Sign in with Microsoft to use cloud storage.');
      try {
        const { accessToken } = await msal.acquireTokenSilent({ account, scopes: contentScopes });
        if (session !== revision || !accessToken) throw new Error();
        return { Authorization: `Bearer ${accessToken}` };
      } catch {
        throw new GatewayError('Could not obtain a content access token. Check your cloud storage permissions or contact your administrator.');
      }
    },
  };
}

export type EntraAuth = Awaited<ReturnType<typeof createEntraAuth>>;
