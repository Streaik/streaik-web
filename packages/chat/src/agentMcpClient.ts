import { isObject } from './agentDefinition.ts';
import type { JsonObject, JsonValue } from './agentDefinition.ts';

export const formMcpCapabilities = { elicitation: { form: {} } } as const;

export const agentMcpPolicy = {
  openWorldHint: 'Open world', destructiveHint: 'Destructive', readOnlyHint: 'Read-only', idempotentHint: 'Idempotent',
} as const;

type PolicyFlag = keyof typeof agentMcpPolicy;
const object = (value?: JsonValue) => isObject(value) ? value as JsonObject : undefined;

export function agentMcpClientSettings(value?: JsonValue) {
  const client = object(value);
  return { client, policy: object(client?.policy) };
}

export function setAgentMcpPolicy(value: JsonValue | undefined, flag: PolicyFlag, enabled: boolean): JsonObject {
  const { client, policy } = agentMcpClientSettings(value);
  return { ...client, policy: { ...policy, [flag]: enabled } };
}

export function migrateAgentMcpCapabilities<T extends JsonObject>(definition: T): T {
  const client = object(definition.mcpClient);
  if (!client || !Object.hasOwn(client, 'capabilities')) return definition;
  const { capabilities, ...otherClient } = client;
  const form = object(object(capabilities)?.elicitation)?.form;
  const migrated: Record<string, JsonValue | undefined> = { ...definition };
  if (Object.keys(otherClient).length) migrated.mcpClient = otherClient;
  else delete migrated.mcpClient;
  if (isObject(form) && Array.isArray(definition.tools)) migrated.tools = definition.tools.map(tool =>
    isObject(tool) && tool.type === 'mcp' && (tool.execution == null || tool.execution === 'client' || tool.execution === 'server')
      && tool.disabled !== true && tool.async !== true && !Object.hasOwn(tool, 'capabilities')
      ? { ...tool, capabilities: formMcpCapabilities } : tool);
  return migrated as T;
}
