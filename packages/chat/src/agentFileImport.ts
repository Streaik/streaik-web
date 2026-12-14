import { isAgentDefinition, isObject } from './agentDefinition.ts';
import type { AgentDefinition, JsonObject, JsonValue } from './agentDefinition.ts';
import { mcpEndpoint } from './mcpConfiguration.ts';
import { migrateAgentMcpClient } from './agentMcpClient.ts';
import { readStructureFormat } from './structure.ts';

export const maxAgentFileBytes = 80 * 1024 * 1024;

function entries(value: unknown, field: string): JsonObject[] {
  if (value == null) return [];
  if (!Array.isArray(value) || !value.every(isObject)) throw new Error(`Invalid ${field} in the agent file.`);
  return value as JsonObject[];
}

function archive(value: unknown) {
  if (!isObject(value) || typeof value.data !== 'string' || !value.data || (value.type ?? 'base64') !== 'base64'
    || (value.media_type ?? 'application/zip') !== 'application/zip') throw new Error('Invalid base64 ZIP in the agent file.');
  return { type: 'base64' as const, media_type: 'application/zip' as const, data: value.data };
}

function skill(value: JsonObject): JsonObject {
  if ((value.type === 'skill_reference' || value.type == null) && typeof value.skill_id === 'string' && value.skill_id.trim()) {
    if (value.version != null && typeof value.version !== 'string') throw new Error('Invalid skill version in the agent file.');
    return { type: 'skill_reference', skill_id: value.skill_id, ...(value.version != null && { version: value.version }) };
  }
  if ((value.type == null || value.type === 'inline') && typeof value.name === 'string' && typeof value.description === 'string')
    return { type: 'inline', name: value.name, description: value.description, source: archive(value.source) };
  throw new Error('Invalid skill in the agent file.');
}

/** Compatibility is confined to direct JSON file import, never applied to API definitions. */
export function importAgentFile(contents: string): AgentDefinition {
  const value: unknown = JSON.parse(contents.replace(/^\uFEFF/, ''));
  if (!isAgentDefinition(value)) throw new Error('An agent needs a name, description, and instructions.');
  return normalizeAgentFile(value) as AgentDefinition;
}

/** The central API can accept definitions without a local editor's required description or instructions. */
export function importAgentReplacement(contents: string): JsonObject {
  const value: unknown = JSON.parse(contents.replace(/^\uFEFF/, ''));
  if (!isObject(value)) throw new Error('Expected an agent definition.');
  return normalizeAgentFile(value as JsonObject);
}

function normalizeAgentFile(value: JsonObject): JsonObject {
  const { mcpServers, skills, plugins, responseFormat, ...rest } = value;
  const definition: Record<string, JsonValue> = { ...rest };
  if (isObject(responseFormat) && responseFormat.type === 'json_schema') {
    const format = readStructureFormat(responseFormat);
    if (!format) throw new Error('Invalid response format in the agent file.');
    definition.responseFormat = format as JsonObject;
  } else if (responseFormat != null) definition.responseFormat = responseFormat;
  const tools = entries(definition.tools, 'tools');
  if (tools.some(tool => typeof tool.type !== 'string')) throw new Error('Every agent tool needs a type.');

  function append(kind: 'skills' | 'plugins', additions: JsonObject[]) {
    if (!additions.length) return;
    const index = tools.findIndex(tool => tool.type === kind && (tool.execution == null || tool.execution === 'client') && tool.allowed_callers == null);
    if (index < 0) tools.push({ type: kind, [kind]: additions });
    else {
      const existing = entries(tools[index][kind], kind);
      const identities = new Set(existing.map(item => kind === 'skills' ? item.skill_id ?? item.name : item.data));
      tools[index] = { ...tools[index], [kind]: [...existing, ...additions.filter(item => {
        const id = kind === 'skills' ? item.skill_id ?? item.name : item.data;
        if (identities.has(id)) return false;
        identities.add(id);
        return true;
      })] };
    }
  }

  if (mcpServers != null) {
    if (!isObject(mcpServers)) throw new Error('Invalid MCP servers in the agent file.');
    for (const [label, server] of Object.entries(mcpServers)) {
      if (!isObject(server)) throw new Error('Invalid MCP server in the agent file.');
      if (server.disabled === true || tools.some(tool => tool.type === 'mcp' && tool.server_label === label)) continue;
      if (!label.trim() || /[\u0000-\u001f\u007f]/.test(label) || typeof server.url !== 'string' || !mcpEndpoint(server.url))
        throw new Error('Invalid MCP server URL or label in the agent file.');
      if (server.type != null && !['http', 'streamable-http'].includes(String(server.type)))
        throw new Error('The agent file contains an unsupported MCP transport.');
      const { headers } = server;
      if (headers != null && (!isObject(headers) || Object.values(headers).some(header => typeof header !== 'string')))
        throw new Error('MCP headers in the agent file must be strings.');
      const fields: Record<string, JsonValue> = {};
      for (const key of ['defer_loading', 'namespace', 'allowed_callers', 'allowed_tools'] as const) {
        const field = server[key];
        if (field == null) continue;
        if (typeof field === 'boolean' && (key === 'defer_loading' || key === 'namespace')) fields[key] = field;
        else if (Array.isArray(field) && field.every(item => typeof item === 'string') && (key === 'allowed_callers' || key === 'allowed_tools')) fields[key] = field;
        else if (key === 'allowed_tools' && isObject(field) && Object.entries(field).every(([name, option]) =>
          option == null && (name === 'read_only' || name === 'tool_names') || name === 'read_only' && typeof option === 'boolean' ||
          name === 'tool_names' && Array.isArray(option) && option.every(item => typeof item === 'string'))) fields[key] = field as JsonObject;
        else throw new Error('Invalid MCP options in the agent file.');
      }
      tools.push({ type: 'mcp', server_label: label, server_url: server.url, ...fields, ...(headers && { headers: headers as JsonObject }) });
    }
  }
  append('skills', entries(skills, 'skills').map(skill));
  append('plugins', entries(plugins, 'plugins').map(archive));
  return migrateAgentMcpClient(tools.length || definition.tools !== undefined ? { ...definition, tools } : definition);
}
