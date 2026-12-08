import { ChatApp, useAppTranslation, useCredentialVault } from '@streaik/chat';
import type { McpOptions, ProviderDefaults } from '@streaik/chat';
import { createAgentBackend, createGateway, GatewayError } from '@streaik/gateway';
import { Button } from '@streaik/themes';
import { useMemo, useRef, useState } from 'react';
import { appAgents } from '../../shared/appAgents';
import type { McpConfig } from '../../shared/mcpConfig';
import type { EntraAuth } from './auth';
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
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const working = useRef(false);
  const [gateway] = useState(() => createGateway(base, auth.headers));
  const [agentBackend] = useState(() => agentBase && auth.hasAgentScope ? createAgentBackend(agentBase, auth.agentHeaders) : undefined);
  const [mcp] = useState<McpOptions>(() => withEntraGatewayMcpAuth(
    auth.hasMcpScope ? withEntraMcpAuth(mcpConfig, auth, auth.clientId) : mcpConfig, base, auth,
    agentBase ? { base: agentBase, headers: auth.hasAgentScope ? auth.agentHeaders : undefined } : undefined));
  const cloudContent = useMemo(() => {
    if (!account || !contentBase || !auth.hasContentScopes) return;
    const session = auth.sessionVersion();
    return { base: contentBase, headers: () => auth.contentHeaders(session) };
  }, [account, contentBase, auth, revision]);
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

  async function authenticate(signOut = false) {
    if (working.current) return;
    working.current = true; setBusy(true); setIssue('');
    try {
      if (signOut) {
        vault.forget();
        setAccount(null);
        await auth.signOut();
      } else {
        setAccount(await auth.signIn());
        setRevision((n) => n + 1);
      }
    } catch (error) {
      setIssue(error instanceof GatewayError ? error.message : 'Microsoft sign-in did not complete. Check pop-up permissions and try again.');
    } finally { working.current = false; setBusy(false); }
  }

  return <ChatApp key={account?.homeAccountId ?? 'signed-out'} appName={appName} gateway={gateway} agents={account ? appAgents : undefined} providerDefaults={providerDefaults} connection={{
    ready: !!account, modelRevision: revision, mcp, mcpSession: !!account, agentBackend: account ? agentBackend : undefined, cloudContent,
    agentBackendUrl: agentBackend?.baseUrl, gatewayRequired: true,
    historyProfile: profile,
    credentialVault: account ? vault : undefined,
    userIdentity,
    emptyMessage: t(issue || 'Sign in with Microsoft to start chatting.'),
    account: account ? { name: account.name || account.username, busy, onLogout: () => { void authenticate(true); } } : undefined,
    signIn: !account && <Button onClick={() => { void authenticate(); }} disabled={busy} variant="primary">{t('Sign in')}</Button>,
    settings: <section className="chat-settings-section" aria-labelledby="account-title">
      <h3 id="account-title">Microsoft Entra</h3>
      <p>{t('Provider credentials are managed by the gateway.')}</p>
      {account && <><p>{t('Signed in as {{account}}', { account: account.username })}</p><div><Button onClick={() => { void authenticate(); }} disabled={busy}>{t('Sign in again')}</Button></div></>}
      {issue && <p role="alert">{t(issue)}</p>}
    </section>,
  }} />;
}
