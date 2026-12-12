import { isObject } from './agentDefinition.ts';
import type { JsonObject, JsonValue } from './agentDefinition.ts';
import { editAgentMcpAllowedTools } from './agentTools.ts';

export const formMcpCapabilities = { elicitation: { form: {} } } as const;

const object = (value?: JsonValue) => isObject(value) ? value as JsonObject : undefined;

export function migrateAgentMcpClient<T extends JsonObject>(definition: T): T {
  if (!Object.hasOwn(definition, 'mcpClient')) return definition;
  const client = object(definition.mcpClient);
  const form = object(object(client?.capabilities)?.elicitation)?.form;
  const readOnly = object(client?.policy)?.readOnlyHint === true;
  const migrated: Record<string, JsonValue | undefined> = { ...definition };
  delete migrated.mcpClient;
  if ((readOnly || isObject(form)) && Array.isArray(definition.tools)) migrated.tools = (definition.tools as readonly JsonValue[]).map(entry => {
    const tool = object(entry);
    if (tool?.type !== 'mcp') return entry;
    const supportsForm = isObject(form) && (tool.execution == null || tool.execution === 'client' || tool.execution === 'server')
      && tool.disabled !== true && tool.async !== true && !Object.hasOwn(tool, 'capabilities');
    return { ...tool, ...(supportsForm && { capabilities: formMcpCapabilities }),
      ...(readOnly && { allowed_tools: editAgentMcpAllowedTools(tool, { readOnly: true }) }) };
  });
  return migrated as T;
}
