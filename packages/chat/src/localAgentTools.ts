import { requireLocalAgent } from './agentCatalog.ts';
import type { AgentEntry, LocalAgentStore } from './agentCatalog.ts';
import { agentModels } from './agentDefinition.ts';
import type { AgentDefinition } from './agentDefinition.ts';
import { define, string } from './localToolSpec.ts';
import type { LocalToolSpec, Property } from './localToolSpec.ts';

function listAgents(entries: readonly AgentEntry[]) {
  return { agents: entries.flatMap(({ source, key, definition: { name, description } }) =>
    source === 'local' ? [{ agentId: key, name, description }] : []) };
}

const agentId = string('Exact local agent ID from the list, including local:.');
export const agentRuntimeTools = [
  define('local_agent_runtime_list', 'List agents saved locally in this browser profile. Does not list built-in or hosted agents.', {}, [],
    (_input, { agentRuntime }) => {
      if (!agentRuntime) throw new Error('The Agent Runtime is unavailable.');
      return listAgents(agentRuntime.read());
    }),
  define('local_agent_runtime_run', 'Run one saved local agent with a plain text input, using the configured Agent backend. Returns the backend response.', {
    agentId, input: string('Plain text to send to the agent.', { maxLength: 32 * 1024 }),
  }, ['agentId', 'input'], ({ agentId, input }, { agentRuntime }) => {
    if (!agentRuntime) throw new Error('The Agent Runtime is unavailable.');
    const { definition } = requireLocalAgent(agentRuntime.read(), agentId as string);
    return agentRuntime.run(definition, input as string);
  }),
];

const fields = {
  name: string('Agent name.', { maxLength: 128 }),
  description: string('Description of the agent.'),
  instructions: string('Plain text instructions for the agent.', { maxLength: 32 * 1024 }),
};

function editor(name: string, description: string, properties: Record<string, Property>, required: string[],
  run: (input: Record<string, unknown>, store: LocalAgentStore, id: string) => ReturnType<LocalToolSpec['run']>) {
  return define(`local_agent_editor_${name}`, description, properties, required, (input, { agentEditor }) => {
    if (!agentEditor) throw new Error('The local agent editor is unavailable.');
    return run(input, agentEditor, input.agentId as string);
  });
}

function edit(store: LocalAgentStore, agentId: string, change: (definition: AgentDefinition) => AgentDefinition) {
  store.update(agentId, change);
  return { agentId, status: 'updated' };
}

export const agentEditorTools = [
  editor('list', 'List editable local agents in this browser profile.', {}, [], (_input, store) => listAgents(store.read())),
  editor('read', 'Read the editable name, description, instructions, models and tags of a local agent.', { agentId }, ['agentId'], (_input, store, id) => {
    const { definition } = requireLocalAgent(store.read(), id);
    const { name, description, instructions, tags } = definition;
    return { agentId: id, name, description, instructions, tags: tags ?? [],
      models: agentModels(definition).map(({ id, type }, index) => ({ index: index + 1, modelId: id, ...(typeof type === 'string' && { type }) })) };
  }),
  editor('create', 'Create a local agent. Use add_model to configure it before running.', fields,
    ['name', 'description', 'instructions'], ({ name, description, instructions }, store) => ({
      agentId: store.create({ name: (name as string).trim(), description: description as string, instructions: instructions as string }), status: 'created',
    })),
  editor('update', 'Change only the provided name, description, or instructions of a local agent.', { agentId, ...fields }, ['agentId'],
    ({ name, description, instructions }, store, id) => edit(store, id, definition => ({ ...definition,
      ...(typeof name === 'string' && { name: name.trim() }), ...(typeof description === 'string' && { description }),
      ...(typeof instructions === 'string' && { instructions }),
    }))),
  editor('add_model', 'Append one model to a local agent; the current model order is preserved.', {
    agentId, modelId: string('Exact provider-qualified model ID from the catalog.'),
    modelType: string('Optional catalog model type, e.g. language or decision.'),
  }, ['agentId', 'modelId'], ({ modelId, modelType }, store, id) => edit(store, id, definition => {
    const model = { id: (modelId as string).trim(), ...(typeof modelType === 'string' && { type: modelType.trim() }) };
    const models = agentModels(definition);
    if (models.some(({ id, type }) => id === model.id && (type ?? 'language') === (model.type ?? 'language'))) {
      throw new Error('This agent already has that model.');
    }
    if (!/^[a-z0-9_.-]+\/[^\s/][^\s]*$/i.test(model.id)) throw new Error('Use a provider-qualified model ID.');
    return { ...definition, models: [...models, model] };
  })),
  editor('remove_model', 'Remove one model by its one-based index from the agent read tool.', {
    agentId, index: { type: 'integer', minimum: 1, description: 'One-based model index.' },
  }, ['agentId', 'index'], ({ index }, store, id) => edit(store, id, definition => {
    const models = agentModels(definition);
    if ((index as number) > models.length) throw new Error('Model index is out of range.');
    const remaining = models.filter((_, i) => i + 1 !== index);
    return { ...definition, models: remaining, ...(!remaining.length && { model: null }) };
  })),
  editor('add_tag', 'Add one tag to a local agent.', { agentId, tag: string('Tag to add.', { maxLength: 128 }) }, ['agentId', 'tag'],
    ({ tag }, store, id) => edit(store, id, definition => ({ ...definition, tags: [...new Set([...(definition.tags ?? []), (tag as string).trim()])] }))),
  editor('remove_tag', 'Remove a tag by its exact text.', { agentId, tag: string('Exact tag to remove.') }, ['agentId', 'tag'],
    ({ tag }, store, id) => edit(store, id, definition => ({ ...definition, tags: (definition.tags ?? []).filter(value => value !== tag) }))),
  editor('delete', 'Permanently delete a local agent. Cannot delete a built-in or hosted agent.', { agentId }, ['agentId'], (_input, store, id) => {
    store.remove(id);
    return { agentId: id, status: 'deleted' };
  }),
];
