import type { AgentWorkflowType, CatalogModel, HostedAgentSelection, HostedAgentWorkflow } from '@streaik/gateway';
import { agentModels } from './agentDefinition.ts';
import type { AgentDefinition } from './agentDefinition.ts';
import { supportsChoiceDecision } from './decisionCapabilities.ts';

export type AgentWorkflowPreference = AgentWorkflowType | 'none';
export type AgentParticipant = { key: string; id: string; name: string; description?: string; hosted?: boolean; definition?: AgentDefinition };

export function selectAgentDecisionModel(agent: AgentDefinition | undefined, catalog: readonly CatalogModel[]) {
  return agentModels(agent).find(({ id }) => supportsChoiceDecision(id) && catalog.some(model => model.id === id && model.type === 'decision'))?.id;
}

export function hostedAgentSelection(agent: AgentParticipant, preferred?: CatalogModel): HostedAgentSelection | undefined {
  const { definition, hosted, id, name } = agent;
  const configured = agentModels(definition);
  const inline = !hosted && definition && (configured.length ? definition : preferred ? { ...definition, model: { id: preferred.id } } : undefined);
  if (!hosted && !inline) return;
  const modelIds = (inline ? agentModels(inline) : configured).map(({ id }) => id);
  if (Array.isArray(definition?.tools)) for (const tool of definition.tools)
    if (tool?.type === 'extraction' && typeof tool.model === 'string' && !modelIds.includes(tool.model)) modelIds.push(tool.model);
  return { id: hosted ? id : name, definition: inline || undefined, modelIds };
}

export function hostedWorkflowSelection(type: AgentWorkflowType, selection: readonly AgentParticipant[], lead: string | undefined,
  decisionModel: string | undefined, preferred?: CatalogModel): { selection?: HostedAgentSelection; issue?: string } {
  if (type === 'decisions' && !decisionModel) return { issue: 'Assign a catalog decision model to Select an agent to use Decisions.' };
  if (selection.length < 2) return { issue: 'Select at least two agents to run a workflow.' };
  const first = (type === 'magentic' || type === 'handoff') && selection.find(agent => agent.key === lead);
  const ordered = first ? [first, ...selection.filter(agent => agent !== first)] : selection;
  const names = ordered.map(agent => agent.definition?.name ?? agent.name);
  if (type !== 'decisions' && new Set(names.map(name => name.toLowerCase())).size !== names.length)
    return { issue: 'Select agents with distinct names for this workflow.' };
  const lastLocal = ordered.findLastIndex(agent => !agent.hosted);
  const participants: HostedAgentWorkflow['participants'][number][] = [];
  const modelIds = new Set<string>();
  for (const [index, agent] of ordered.entries()) {
    // The agent API resolves inline definitions before catalog IDs. Inline only
    // the catalog entries that would otherwise move behind a local definition.
    const inline = index <= lastLocal;
    const resolved = hostedAgentSelection(inline ? { ...agent, hosted: false } : agent, preferred);
    if (!resolved || (agent.hosted && !agent.definition)) return { issue: 'Could not load a selected agent for this workflow.' };
    participants.push({ id: resolved.id, definition: resolved.definition });
    resolved.modelIds.forEach(id => modelIds.add(id));
  }
  let workflow: HostedAgentWorkflow;
  if (type === 'decisions' && decisionModel) {
    modelIds.add(decisionModel);
    workflow = { participants, type, metadata: { decisions: { model: decisionModel } } };
  } else if (type === 'handoff') {
    const handoffs = names.slice(0, -1).map((name, i) => [name, [names[i + 1]]] as const);
    workflow = { participants, type, metadata: { handoff: { handoffs } } };
  } else if (type !== 'decisions') workflow = { participants, type };
  else return {};
  return { selection: { id: type, workflow, modelIds: [...modelIds] } };
}
