import { ChatApp, providerDirectory, useCredentialVault } from '@streaik/chat';
import type { McpOptions } from '@streaik/chat';
import { createAgentBackend, createDirectChat, createGateway, GatewayError } from '@streaik/gateway';
import { useState } from 'react';
import { appAgents } from '../../shared/appAgents';
import { byokRegistryRemote } from '../../shared/mcpConfig';
import type { McpConfig } from '../../shared/mcpConfig';
import { ProviderKeySettings } from './ProviderKeySettings';
import { agentKeyProviderIds, agentProviderHeaders, directKeyProviderIds, providerHeaders } from './providerKeys.ts';

export function ByokApp({ appName, base, agentBase, mcpConfig, enableKeylessEcho = false }: {
  appName: string; base?: URL; agentBase?: URL; mcpConfig?: McpConfig; enableKeylessEcho?: boolean;
}) {
  const scope = base?.href ?? 'direct';
  const vault = useCredentialVault(scope, `streaik.byok.vault:${scope}`);
  const [gateway] = useState(() => createGateway(base, request => {
    const headers = providerHeaders(vault.providerKeys(), request, enableKeylessEcho);
    if ((request.kind === 'chat' || request.kind === 'image' || request.kind === 'video' || request.kind === 'transcription' || request.kind === 'speech' || request.kind === 'realtime') && request.provider !== 'echo' && ![...headers].length)
      throw new GatewayError('Set or unlock the provider key for this model.');
    return headers;
  }));
  // A catalog entry is not a grant to send keys directly to another origin.
  const [direct] = useState(() => createDirectChat(providerDirectory.providers, provider =>
    directKeyProviderIds.includes(provider) ? vault.providerKeys()[provider] : undefined));
  const [agentBackend] = useState(() => agentBase && createAgentBackend(agentBase, request => {
    if (request.kind === 'catalog') return {};
    const headers = agentProviderHeaders(vault.providerKeys(), request.modelIds);
    if (![...headers].length) throw new GatewayError('Set or unlock a provider key for this agent’s models.');
    return headers;
  }));
  const [mcp] = useState<McpOptions | undefined>(() => mcpConfig && ({ ...mcpConfig,
    filterRegistryRemote: byokRegistryRemote,
  }));

  const configured = Object.keys(vault.providerKeys());
  const locked = vault.state === 'locked';
  const ready = !locked && (configured.length > 0 || (enableKeylessEcho && !!base));
  return <ChatApp appName={appName} gateway={gateway} agents={appAgents} connection={{
    historyProfile: 'byok',
    skillUploadProviderIds: locked ? [] : [...configured].sort(),
    ready, modelRevision: vault.providerRevision, mcp, direct, mcpSession: true,
    agentBackend: locked ? undefined : agentBackend, agentBackendUrl: agentBackend?.baseUrl,
    agentProviderIds: locked ? [] : agentKeyProviderIds(vault.providerKeys()),
    providerKeyRequired: !locked && !ready,
    credentialVault: vault, promptVaultOnLoad: true,
    account: { name: 'BYOK' },
    apiKeySettings: <ProviderKeySettings gatewayConfigured={!!base} configured={configured} busy={vault.busy} onChangeKey={vault.changeProvider} />,
  }} />;
}
