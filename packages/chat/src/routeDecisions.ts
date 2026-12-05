import { gatewayChatEndpoints, managedAgentProvider } from '@streaik/gateway';
import type { ChatMessage, Gateway, GatewayChatEndpoint, HostedMcpTool } from '@streaik/gateway';
import { supportsProviderMcp } from './chatModelContext';
import { chatToolCapabilities } from './chatToolRequest';
import type { ChatRequestTool } from './chatToolRequest';
import { chatDecisionConversation } from './modelDecisions';
import type { ModelRouter } from './modelDecisions';
import { chatProviderForModel, chatProviderRequest } from './providerChat/settings';
import type { ProviderChatSettings } from './providerChat/settings';
import directory from './provider-directory.json';

export const selectRouteRoleId = 'select-route';

const routeDescriptions = {
  '/api/chat': 'API Chat: interactive conversation with approval for browser tools.',
  '/v1/responses': 'V1 Responses: native Responses protocol for agentic runs.',
  '/v1/messages': 'V1 Messages: native Messages protocol for agentic runs.',
  '/v1/chat/completions': 'V1 Chat Completions: native Chat Completions protocol for agentic runs.',
} satisfies Record<GatewayChatEndpoint, string>;

const providers: readonly { id: string; chatEndpoints?: readonly string[] }[] = directory.providers;

type RouteRequirements = { tools?: readonly ChatRequestTool[]; hostedMcp?: readonly HostedMcpTool[];
  providerSettings?: ProviderChatSettings; clientToolSearch?: boolean };

export async function decideGatewayChatRoute(gateway: Gateway, { endpoint, ...router }: ModelRouter, currentRoute: GatewayChatEndpoint,
  model: string, messages: ChatMessage[], { tools = [], hostedMcp, providerSettings, clientToolSearch }: RouteRequirements,
  signal?: AbortSignal): Promise<GatewayChatEndpoint> {
  if (managedAgentProvider(model) || model === 'copilot/copilot') return currentRoute;
  const provider = chatProviderForModel(model);
  const hasProviderOptions = provider && providerSettings?.[provider] && chatProviderRequest(providerSettings, model, clientToolSearch);
  const optionsRoute = provider === 'openai' ? '/v1/responses' : provider === 'anthropic' ? '/v1/messages' : undefined;
  const providerMcp = hostedMcp?.some(tool => tool.type === 'mcp' && tool.execution === 'server');
  const existing = chatToolCapabilities({ mode: 'gateway', endpoint: currentRoute }, model);
  const needsNamespaces = existing.namespaces && tools.some(tool => tool.namespace);
  const needsOptions = existing.options && tools.some(tool => tool.allowed_callers || tool.defer_loading !== undefined);
  const choices = gatewayChatEndpoints.flatMap(value => {
    // API Chat and the matching native protocol can carry the saved provider options.
    if (hasProviderOptions && value !== '/api/chat' && value !== optionsRoute || providerMcp && !supportsProviderMcp(value)) return [];
    const capabilities = chatToolCapabilities({ mode: 'gateway', endpoint: value }, model);
    return needsNamespaces && !capabilities.namespaces || needsOptions && !capabilities.options
      ? [] : [{ value, description: routeDescriptions[value] }];
  });
  if (choices.length < 2) return currentRoute;

  const hints = providers.find(provider => provider.id === model.split('/')[0])?.chatEndpoints;
  const nativeEndpointHints = gatewayChatEndpoints.filter(value => value !== '/api/chat' && hints?.includes(value));
  const input = JSON.stringify({ model, currentRoute, nativeEndpointHints, browserTools: tools.length > 0,
    conversation: chatDecisionConversation(messages) });
  try {
    const result = await gateway.decideChoice(endpoint, { ...router, input, choices }, signal);
    signal?.throwIfAborted();
    return choices.find(({ value }) => value === result)?.value ?? currentRoute;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && error.name === 'AbortError') throw error;
    return currentRoute;
  }
}
