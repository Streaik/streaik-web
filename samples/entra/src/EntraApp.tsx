import { ChatApp, useAppTranslation, useCredentialVault } from '@streaik/chat';
import type { McpOptions, ProviderDefaults } from '@streaik/chat';
import { createAgentBackend, createGateway, GatewayError } from '@streaik/gateway';
import { useMemo, useRef, useState } from 'react';
import { appAgents } from '../../shared/appAgents';
import type { McpConfig } from '../../shared/mcpConfig';
import type { EntraAuth } from './auth';
import { withEntraClientName } from './clientName';
import { EntraStatus, signedOutMessage } from './EntraStatus';
import { withEntraGatewayMcpAuth } from './gatewayMcpAuth';
import { withEntraMcpAuth } from './mcpAuth';

export function EntraApp({ appName, base, agentBase, contentBase, auth, mcpConfig, providerDefaults }: {
  appName: string; base: URL; agentBase?: URL; contentBase?: URL; auth: EntraAuth; mcpConfig?: McpConfig; providerDefaults?: ProviderDefaults;
}) {
  const { t } = useAppTranslation();
  const [account, setAccount] = useState(auth.getAccount);
  const profile = account ? `entra:${account.environment}:${account.tenantId}:${account.homeAccountId}` : undefined;
  const vaultScope = profile ? JSON.stringify([base.href, profile]) : undefined;
  const vault = useCredentialVault(vaultScope, vaultScope && `streaik.entra.vault:${vaultScope}`);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const working = useRef(false);
  const [gateway] = useState(() => createGateway(base, withEntraClientName(auth.headers, appName)));
  const [agentBackend] = useState(() => agentBase && auth.hasAgentScope
    ? createAgentBackend(agentBase, withEntraClientName(auth.agentHeaders, appName)) : undefined);
  const [mcp] = useState<McpOptions>(() => withEntraGatewayMcpAuth(
    auth.hasMcpScope ? withEntraMcpAuth(mcpConfig, auth, auth.clientId) : mcpConfig, base, auth, agentBase));
  const cloudContent = useMemo(() => {
    if (!account || !contentBase || !auth.hasContentScopes) return;
    const session = auth.sessionVersion();
    return { base: contentBase, headers: () => auth.contentHeaders(session) };
  }, [account, contentBase, auth]);
  const userIdentity = useMemo(() => {
    if (!account) return;
    const name = account.name?.trim();
    const username = account.username?.trim();
    const emailClaim = account.idTokenClaims?.email;
    const email = (typeof emailClaim === 'string' && emailClaim.trim()) || (username && /^[^\s@]+@[^\s@]+$/.test(username) ? username : undefined);
    const oid = account.idTokenClaims?.oid;
    const id = (typeof oid === 'string' && oid.trim()) || account.localAccountId?.trim() || account.homeAccountId?.trim();
    return { name, email, id };
  }, [account]);

  async function signOut() {
    if (working.current) return;
    working.current = true; setBusy(true);
    try {
      vault.forget();
      setAccount(null);
      await auth.signOut();
    } catch (error) {
      setIssue(error instanceof GatewayError ? error.message : 'Signed out of Streaik, but Microsoft sign-out could not be confirmed.');
    } finally { working.current = false; setBusy(false); }
  }

  if (!account) return <EntraStatus appName={appName} alert={!!issue}
    message={issue || (busy ? 'Signing out of Microsoft…' : signedOutMessage)} />;

  return <ChatApp key={account.homeAccountId} appName={appName} gateway={gateway} agents={appAgents} providerDefaults={providerDefaults} connection={{
    ready: true, mcp, mcpSession: true, agentBackend, cloudContent,
    agentBackendUrl: agentBackend?.baseUrl, gatewayRequired: true,
    historyProfile: profile,
    credentialVault: vault,
    userIdentity,
    account: { name: account.name || account.username, busy, onLogout: () => { void signOut(); } },
    settings: <section className="chat-settings-section" aria-labelledby="account-title">
      <h3 id="account-title">Microsoft Entra</h3>
      <p>{t('Provider credentials are managed by the gateway.')}</p>
      <p>{t('Signed in as {{account}}', { account: account.username })}</p>
    </section>,
  }} />;
}
