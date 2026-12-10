import { isObject } from './agentDefinition.ts';
import type { JsonObject, JsonValue } from './agentDefinition.ts';
import { agentToolList } from './agentTools.ts';

export function agentPluginsTools(tools: JsonValue | undefined) {
  return agentToolList(tools).filter((tool): tool is JsonObject => isObject(tool) && tool.type === 'plugins' &&
    (!Array.isArray(tool.allowed_callers) || tool.allowed_callers.includes('direct')));
}

export type AgentPluginsPatch = { plugins?: readonly JsonValue[]; execution?: 'client' | 'server' | undefined };

export function patchAgentPlugins(tools: JsonValue | undefined, patch: AgentPluginsPatch, slot = 0) {
  const list = agentToolList(tools);
  const descriptors = agentPluginsTools(tools);
  const targets = Object.hasOwn(patch, 'execution') ? descriptors : [descriptors[slot]];
  function update(previous?: JsonObject) {
    const descriptor: Record<string, JsonValue> = { type: 'plugins', plugins: [], ...previous };
    if (patch.plugins !== undefined) descriptor.plugins = patch.plugins;
    if (Object.hasOwn(patch, 'execution')) {
      if (patch.execution === undefined) delete descriptor.execution;
      else descriptor.execution = patch.execution;
    }
    return descriptor;
  }
  return descriptors.length ? list.map(tool => targets.some(target => target === tool) ? update(tool as JsonObject) : tool) : [...list, update()];
}
