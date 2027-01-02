import { gatewayChatEndpoints, managedAgentProvider, providerLanguageEndpoints } from '@streaik/gateway';
import type { ChatMessage, DecisionChoiceResult, Gateway, GatewayChatEndpoint, HostedMcpTool, ProviderEndpointMetadata } from '@streaik/gateway';
import { supportsHostedWait, supportsProviderMcp } from './chatModelContext';
import { chatToolCapabilities } from './chatToolRequest';
import type { ChatRequestTool } from './chatToolRequest';
import { chatDecisionConversation } from './modelDecisions';
import type { ModelDecision, ModelRouter } from './modelDecisions';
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

const providers: readonly (ProviderEndpointMetadata & { id: string })[] = directory.providers;

type RouteRequirements = { tools?: readonly ChatRequestTool[]; hostedMcp?: readonly HostedMcpTool[];
  providerSettings?: ProviderChatSettings; clientToolSearch?: boolean };

export type RouteDecision = ModelDecision & { currentRoute: GatewayChatEndpoint };
export type RouteDecisionResult = Omit<DecisionChoiceResult, 'choice'> & { selectedRoute: GatewayChatEndpoint; fallback?: true };

export async function decideGatewayChatRoute(gateway: Gateway, { endpoint, ...router }: ModelRouter, currentRoute: GatewayChatEndpoint,
  model: string, messages: ChatMessage[], { tools = [], hostedMcp, providerSettings, clientToolSearch }: RouteRequirements,
  signal?: AbortSignal): Promise<RouteDecisionResult & { decision?: RouteDecision }> {
  const provider = chatProviderForModel(model);
  const hasProviderOptions = provider && providerSettings?.[provider] ? chatProviderRequest(providerSettings, model, clientToolSearch) : undefined;
  if (managedAgentProvider(model, hasProviderOptions?.providerMetadata) || model === 'copilot/copilot') return { selectedRoute: currentRoute };
  const optionsRoute = provider === 'openai' || provider === 'openrouter' ? '/v1/responses' : provider === 'anthropic' ? '/v1/messages' : undefined;
  const providerMcp = hostedMcp?.some(tool => tool.type === 'mcp' && tool.execution === 'server');
  const hostedWait = hostedMcp?.some(tool => tool.type === 'wait');
  const existing = chatToolCapabilities({ mode: 'gateway', endpoint: currentRoute }, model);
  const needsNamespaces = existing.namespaces && tools.some(tool => tool.namespace);
  const needsOptions = existing.options && tools.some(tool => tool.allowed_callers || tool.defer_loading !== undefined);
  const choices = gatewayChatEndpoints.flatMap(value => {
    // API Chat and the matching native protocol can carry the saved provider options.
    if (hasProviderOptions && value !== '/api/chat' && value !== optionsRoute || providerMcp && !supportsProviderMcp(value)
      || hostedWait && !supportsHostedWait(value, model)) return [];
    const capabilities = chatToolCapabilities({ mode: 'gateway', endpoint: value }, model);
    return needsNamespaces && !capabilities.namespaces || needsOptions && !capabilities.options
      ? [] : [{ value, description: routeDescriptions[value] }];
  });
  if (choices.length < 2) return { selectedRoute: currentRoute };

  const profile = providers.find(provider => provider.id === model.split('/')[0]);
  const hints = profile?.apiBaseUrl ? providerLanguageEndpoints(profile) : [];
  const nativeEndpointHints = gatewayChatEndpoints.filter(value => value !== '/api/chat' && hints.includes(value));
  const input = { model, currentRoute, nativeEndpointHints, browserTools: tools.length > 0,
    conversation: chatDecisionConversation(messages) };
  const decision = { endpoint, ...router, choices, currentRoute };
  let result: DecisionChoiceResult | undefined;
  try {
    result = await gateway.decideChoiceResult(endpoint, { ...router, input, choices }, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && error.name === 'AbortError') throw error;
  }
  signal?.throwIfAborted();
  const { choice, ...scores } = result ?? {};
  const selectedRoute = choices.find(({ value }) => value === choice)?.value;
  return selectedRoute ? { decision, selectedRoute, ...scores } : { decision, selectedRoute: currentRoute, fallback: true };
}
