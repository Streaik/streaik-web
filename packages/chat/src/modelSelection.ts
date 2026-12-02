import type { CatalogModel, ChatModel } from '@streaik/gateway';
import { agentModels } from './agentDefinition.ts';
import type { AgentDefinition } from './agentDefinition.ts';

export function defaultAgentModelIds(agent?: AgentDefinition) {
  return agentModels(agent).filter(({ type }) => type !== 'decision').map(({ id }) => id);
}

export function resolveModelSelection<T extends ChatModel>(models: readonly T[], ids: readonly string[] | undefined,
  multiple: boolean, defaultIds?: readonly string[]) {
  const byId = new Map(models.map(model => [model.id, model]));
  // Only an untouched picker inherits defaults. A cleared or unavailable explicit choice stays empty.
  const selected = [...new Set(ids ?? defaultIds)].flatMap(id => {
    const model = byId.get(id);
    return model ? [model] : [];
  });
  return { byId, selected: multiple ? selected : selected.slice(0, 1) };
}

export function resolvePickerSelection<T extends CatalogModel>(catalog: readonly T[], ids: readonly string[] | undefined,
  multiple: boolean, showVoiceModels: boolean, defaultIds?: readonly string[]) {
  const hidden = new Set<string>();
  const models = showVoiceModels ? catalog : catalog.filter(({ id, tags }) => {
    if (!tags.includes('voice')) return true;
    hidden.add(id);
    return false;
  });
  const { byId, selected } = resolveModelSelection(models, ids, multiple, defaultIds);
  if (!ids?.some(id => hidden.has(id) && !byId.has(id))) return { models, selected };

  // Only hiding an actual choice can restore defaults; intentional clears stay empty.
  const remaining = selected.length ? selected : resolveModelSelection(models, undefined, multiple, defaultIds).selected;
  return { models, selected: remaining, replacementIds: remaining.map(({ id }) => id) };
}
