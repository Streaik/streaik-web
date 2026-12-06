import type { CatalogModel, DirectChat, NativeChatEndpoint } from '@streaik/gateway';
import { agentModels } from './agentDefinition.ts';
import type { AgentDefinition } from './agentDefinition.ts';

type Supports = DirectChat['supports'];

export function directModelRoutes(routes: readonly NativeChatEndpoint[], models: readonly Pick<CatalogModel, 'provider'>[],
  supports: Supports): NativeChatEndpoint[] {
  // A shared picker may select more than one answer candidate. A route must work for all of them.
  return routes.filter(route => models.every(model => supports(model.provider, route)));
}

export function directAgentRoutes(routes: readonly NativeChatEndpoint[], agent: AgentDefinition | undefined, supports: Supports,
  preferred?: Pick<CatalogModel, 'provider'>): NativeChatEndpoint[] {
  if (!agent) return [];
  const configured = agentModels(agent);
  if (!configured.length) return directModelRoutes(routes, preferred ? [preferred] : [], supports);
  const providers = configured.filter(model => model.type == null || model.type === 'language').flatMap(({ id }) => {
    const slash = id.indexOf('/');
    return slash > 0 && slash < id.length - 1 ? [id.slice(0, slash)] : [];
  });
  // Agent models are ordered alternatives, not a Decisions candidate set on Direct.
  return routes.filter(route => providers.some(provider => supports(provider, route)));
}
