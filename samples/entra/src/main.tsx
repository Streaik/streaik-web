import { normalizeGatewayBase } from '@streaik/gateway';
import { ChatRouter, localizationReady, parseProviderDefaults, useAppTranslation } from '@streaik/chat';
import { createRoot } from 'react-dom/client';
import { readMcpConfig } from '../../shared/mcpConfig';
import { EntraApp } from './EntraApp';

const root = createRoot(document.getElementById('root')!);
const appName = import.meta.env.VITE_APP_NAME;

function Startup({ failed = false }: { failed?: boolean }) {
  const { t } = useAppTranslation();
  return <main className="chat-start">{failed ? <><h1>{appName}</h1><p role="alert">
    {t('Could not start Microsoft Entra sign-in. Check the sample’s tenant ID, SPA client ID, gateway scope and browser storage settings.')}
  </p></> : <p role="status">{t('Starting {{appName}}…', { appName })}</p>}</main>;
}

async function start() {
  await localizationReady;
  root.render(<Startup />);
  const site = new URL(import.meta.env.BASE_URL, location.origin);
  const base = normalizeGatewayBase(import.meta.env.VITE_GATEWAY_BASE || '/gateway', site.href);
  const agentValue = import.meta.env.VITE_AGENT_BASE?.trim();
  let agentBase: URL | undefined;
  if (agentValue) {
    try { agentBase = normalizeGatewayBase(agentValue, site.href); } catch { /* Optional backend; browser routes remain available. */ }
  }
  const contentValue = import.meta.env.VITE_CONTENT_BASE?.trim();
  let contentBase: URL | undefined;
  if (contentValue) {
    try { contentBase = normalizeGatewayBase(contentValue, site.href); } catch { /* Optional content service; use existing browser storage. */ }
  }
  const mcpScope = import.meta.env.VITE_ENTRA_MCP_SCOPE?.trim();
  const mcpConfig = readMcpConfig(site, import.meta.env.VITE_MCP_BASE, import.meta.env.VITE_MCP_REGISTRY_URL, import.meta.env.VITE_MCP_BROWSER_OAUTH === 'true');
  const providerDefaults = parseProviderDefaults(import.meta.env.VITE_DEFAULT_ENABLED_PROVIDERS);
  const { createEntraAuth, readMcpScopes } = await import('./auth');
  const auth = await createEntraAuth({
    tenantId: import.meta.env.VITE_ENTRA_TENANT_ID ?? '',
    clientId: import.meta.env.VITE_ENTRA_CLIENT_ID ?? '',
    scope: import.meta.env.VITE_ENTRA_API_SCOPE ?? '',
    agentScope: agentBase ? import.meta.env.VITE_ENTRA_AGENT_SCOPE?.trim() : undefined,
    contentScopes: contentBase ? import.meta.env.VITE_ENTRA_CONTENT_SCOPES?.trim().split(/\s+/) : undefined,
    mcpScope: mcpConfig ? mcpScope || undefined : undefined,
    mcpScopes: mcpConfig ? readMcpScopes(import.meta.env.VITE_ENTRA_MCP_SCOPES) : undefined,
  }, site);
  root.render(<ChatRouter basename={site.pathname}>
    <EntraApp appName={appName} base={base} agentBase={agentBase} contentBase={contentBase} auth={auth} mcpConfig={mcpConfig}
      providerDefaults={providerDefaults} />
  </ChatRouter>);
}

void start().catch(() => root.render(<Startup failed />));
