import type { HostedMcpTool, HostedPlugin, RemoteSkill } from '@streaik/gateway';
import { isObject } from './agentDefinition.ts';
import type { AgentDefinition, AgentModel, JsonObject, JsonValue } from './agentDefinition.ts';
import { editPlugin, importPluginZip, parsePluginManifest, pluginAttachments, pluginMcpSchema, pluginSchema, validatePluginServer } from './agentPlugins.ts';
import type { AgentPlugin, InstalledPlugin, PluginServer } from './agentPlugins.ts';
import { persistentAgentDefinition, withAgentProviderOptions } from './agentProviderSettings.ts';
import { agentSkillEntries, downloadAgentSkill, inlineAgentSkillZip, inlineSkillBundle, isAgentSkillReference, isCentralSkillId, isInlineAgentSkill } from './agentSkills.ts';
import type { CentralSkillGateway } from './agentSkills.ts';
import { agentMcpServers, agentSkillsTool, agentToolList, editAgentMcpAllowedTools } from './agentTools.ts';
import { chatMcpFormElicitation, formMcpCapabilities } from './chatModelContext.ts';
import type { ChatExecution, ChatModelContext } from './chatModelContext.ts';
import { hostedPluginSelection } from './chatHostedPlugins.ts';
import type { McpServerRecord } from './mcpConfiguration.ts';
import { chatProviderForModel, nativeObject } from './providerChat/settings.ts';
import type { ProviderChatSettings } from './providerChat/settings.ts';
import { defaultSkillVersion, importSkillZip } from './skillBundles.ts';
import type { LocalSkill, SkillBundle, SkillFile } from './skillBundles.ts';

export type ChatSaveKind = 'plugin' | 'agent';
export type ChatSaveResult = { omitted?: boolean; sessionOnly?: boolean };
export type ChatConfiguration = {
  baseAgent?: AgentDefinition;
  tools?: JsonValue;
  models: readonly AgentModel[];
  providerSettings?: ProviderChatSettings;
  instructions: string;
  description: string;
  transport?: string;
  localSkills: readonly LocalSkill[];
  remoteSkillIds: readonly string[];
  skillCatalog: readonly RemoteSkill[];
  gateway?: CentralSkillGateway;
  skillExecution?: ChatExecution;
  modelContext?: ChatModelContext;
  defaultMcpElicitation?: boolean;
  mcpRecords: readonly McpServerRecord[];
  hostedTools: readonly (HostedMcpTool | JsonObject)[];
  plugins: readonly InstalledPlugin[];
  pluginArchives: readonly HostedPlugin[];
  hasHostedPluginArchives?: boolean;
  pluginExecution: 'client' | 'hosted';
};

function providerOptions(input: ChatConfiguration, model: AgentModel) {
  const provider = chatProviderForModel(model.id);
  return (provider && input.providerSettings?.[provider]) || nativeObject(model.providerMetadata);
}

function hasAdditionalHostedTools(input: ChatConfiguration) {
  return input.hostedTools.length > 0 || agentToolList(input.tools).some(tool => isObject(tool) &&
    tool.execution === 'server' && !['mcp', 'skills', 'plugins', 'function'].includes(String(tool.type))) || input.models.some(model => {
    const tools = providerOptions(input, model)?.tools;
    return Array.isArray(tools) && tools.length > 0;
  });
}

export function hasChatConfiguration(input: ChatConfiguration) {
  return input.plugins.length > 0 || input.pluginArchives.length > 0 || input.remoteSkillIds.length > 0 ||
    input.localSkills.some(skill => skill.enabled) || agentSkillEntries(agentSkillsTool(input.tools)?.skills).length > 0 ||
    agentMcpServers(input.tools).length > 0 || input.mcpRecords.length > 0 || hasAdditionalHostedTools(input);
}

function skillInputs(input: ChatConfiguration) {
  const attached = agentSkillEntries(agentSkillsTool(input.tools)?.skills);
  const references = new Set(attached.filter(isAgentSkillReference).map(({ skill_id }) => skill_id));
  return [
    ...attached.map(entry => {
      if (isAgentSkillReference(entry) && entry.skill_id.startsWith('local:')) {
        const skill = input.localSkills.find(({ id }) => `local:${id}` === entry.skill_id);
        const bundle = entry.version && entry.version !== 'latest'
          ? skill?.versions.find(({ version }) => String(version) === entry.version)
          : skill && defaultSkillVersion(skill);
        if (!bundle) throw new Error(`Could not find skill ${entry.skill_id}.`);
        return bundle;
      }
      if (isAgentSkillReference(entry) || isInlineAgentSkill(entry)) return entry;
      throw new Error('A selected skill uses an unsupported format.');
    }),
    ...input.localSkills.filter(skill => skill.enabled && !references.has(`local:${skill.id}`)).map(defaultSkillVersion),
    ...[...new Set(input.remoteSkillIds)].filter(id => !references.has(id)).map(skill_id => ({ type: 'skill_reference', skill_id })),
  ];
}

function savedModels(input: ChatConfiguration) {
  return input.models.map(model => {
    const provider = chatProviderForModel(model.id);
    const settings = provider && input.providerSettings?.[provider];
    const { providerHeaders, ...rest } = model;
    const headers = portableHeaders(providerHeaders);
    const portable = { ...rest, ...(Object.keys(headers).length && { providerHeaders: headers }) };
    return settings ? withAgentProviderOptions(portable, settings) : portable;
  });
}

// Only static, public headers are portable. Never ask a connection or vault for request headers.
function portableHeaders(headers: unknown, url = 'https://example.test') {
  const safe = new Map<string, [string, string]>();
  for (const [name, value] of Object.entries(isObject(headers) ? headers : {})) {
    if (typeof value !== 'string') continue;
    try {
      validatePluginServer({ type: 'streamable-http', url, headers: { [name]: value } });
      safe.set(name.toLowerCase(), [name, value]);
    } catch { /* Credentials and invalid headers are not portable. */ }
  }
  return Object.fromEntries(safe.values());
}

function mcpInputs(input: ChatConfiguration) {
  const entries = agentMcpServers(input.tools).map(({ key, server, endpoint }) => ({ key, server, endpoint }));
  const labels = new Set(entries.map(({ key }) => key.toLowerCase()));
  for (const record of input.mcpRecords) {
    if (entries.some(({ endpoint }) => endpoint === record.endpoint)) continue;
    let label = record.title;
    for (let i = 2; labels.has(label.toLowerCase()); i++) label = `${record.title} (${i})`;
    labels.add(label.toLowerCase());
    entries.push({ key: label, endpoint: record.endpoint, server: { type: 'mcp', server_label: label, server_url: record.endpoint } });
  }
  return entries.map(({ key, server, endpoint }) => {
    const record = input.mcpRecords.find(item => item.endpoint === endpoint);
    const declared = record?.declarations.filter(header => header.value !== undefined && !header.isSecret && !header.manualOnly && !header.variables);
    const { headers: previousHeaders, authorization, ...rest } = server;
    const headers = endpoint ? portableHeaders({ ...Object.fromEntries((declared ?? []).map(({ name, value }) => [name, value])),
      ...(isObject(previousHeaders) && previousHeaders) }, endpoint) : {};
    const options = endpoint ? input.modelContext?.servers?.[endpoint] : undefined;
    const portable: JsonObject = { ...rest, ...(Object.keys(headers).length && { headers }) };
    return { key, endpoint, headers, server: portable, options,
      credentials: authorization !== undefined || Object.keys(portableHeaders(previousHeaders, endpoint)).length < Object.keys(isObject(previousHeaders) ? previousHeaders : {}).length ||
        !!record && (record.auth !== 'manual' || !!record.extraNames.length || record.declarations.some(header => header.isSecret || header.value === undefined)) };
  });
}

function providerShellSkills(input: ChatConfiguration) {
  return input.models.flatMap(model => {
    if (chatProviderForModel(model.id) !== 'openai') return [];
    const tools = providerOptions(input, model)?.tools;
    return (Array.isArray(tools) ? tools : []).flatMap(value => {
      const tool = nativeObject(value);
      const skills = tool?.type === 'shell' ? nativeObject(tool.environment)?.skills : undefined;
      return (Array.isArray(skills) ? skills : []).map(skill => isAgentSkillReference(skill) && !isCentralSkillId(skill.skill_id)
        ? { ...skill, skill_id: `openai/${skill.skill_id}` } : skill);
    });
  });
}

async function loadBundle(input: ChatConfiguration, entry: unknown) {
  if (isInlineAgentSkill(entry)) return importSkillZip(inlineAgentSkillZip(entry));
  if (isAgentSkillReference(entry)) {
    if (!input.gateway) throw new Error('Connect to the gateway to save provider skills.');
    return importSkillZip(await downloadAgentSkill(input.gateway, entry.skill_id, entry.version,
      input.skillCatalog.find(({ id }) => id === entry.skill_id)));
  }
  if (isObject(entry) && 'metadata' in entry) return entry as SkillBundle;
  throw new Error('A selected skill uses an unsupported format.');
}

async function sameFile(a: Blob, b: Blob) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  const [left, right] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  const bytes = new Uint8Array(right);
  return new Uint8Array(left).every((value, i) => value === bytes[i]);
}

export async function pluginFromChat(name: string, input: ChatConfiguration) {
  const manifest = parsePluginManifest({ $schema: pluginSchema, name }, []);
  const skills = new Map<string, SkillBundle>();
  async function addSkill(bundle: SkillBundle) {
    const previous = skills.get(bundle.metadata.name);
    if (!previous) { skills.set(bundle.metadata.name, bundle); return; }
    if (previous === bundle) return;
    const files = new Map(previous.files.map(file => [file.path, file.data]));
    if (previous.instructions !== bundle.instructions || JSON.stringify(previous.metadata) !== JSON.stringify(bundle.metadata) ||
      files.size !== bundle.files.length || !(await Promise.all(bundle.files.map(({ path, data }) => {
        const original = files.get(path);
        return original ? sameFile(original, data) : false;
      }))).every(Boolean)) throw new Error('A plugin cannot include two versions of the same skill.');
  }
  const links = new Set<string>();
  for (const entry of [...skillInputs(input), ...providerShellSkills(input)]) {
    if (isAgentSkillReference(entry)) {
      const key = JSON.stringify([entry.skill_id, entry.version]);
      if (links.has(key)) continue;
      links.add(key);
    }
    await addSkill(await loadBundle(input, entry));
  }
  const installed: AgentPlugin[] = [];
  for (const archive of input.pluginArchives) {
    const binary = atob(archive.data);
    installed.push(await importPluginZip(new Blob([Uint8Array.from(binary, value => value.charCodeAt(0))])));
  }
  installed.push(...input.plugins);
  const servers = new Map<string, PluginServer>();
  const attachments = new Map<string, SkillFile>();
  function addServer(label: string, server: PluginServer) {
    const existing = servers.get(label);
    if (existing && JSON.stringify(existing) === JSON.stringify(server)) return;
    let key = label;
    for (let i = 2; servers.has(key); i++) key = `${label} (${i})`;
    servers.set(key, server);
  }
  const mcp = mcpInputs(input);
  let omitted = hasAdditionalHostedTools(input) ||
    input.skillExecution === 'hosted' && skills.size > 0 || agentSkillsTool(input.tools)?.execution === 'server';
  for (const { key, endpoint, server, headers, options, credentials } of mcp) {
    if (!endpoint) { omitted = true; continue; }
    const remote = { type: 'streamable-http' as const, url: endpoint, ...(Object.keys(headers).length && { headers }) };
    try { addServer(key, validatePluginServer(remote)); }
    catch { omitted = true; }
    const execution = options?.execution ?? input.modelContext?.execution;
    omitted ||= !!options || credentials || execution === 'hosted' || execution === 'provider' ||
      Object.keys(server).some(field => !['type', 'server_label', 'server_url', 'headers'].includes(field));
  }
  const names = new Set<string>();
  for (const plugin of installed) {
    if (names.has(plugin.manifest.name)) continue;
    names.add(plugin.manifest.name);
    // Imports can retain diagnostics even when the runtime skipped an invalid entry.
    if (plugin.diagnostics.some(message => message.startsWith('skills/'))) throw new Error('An enabled plugin contains a skill that could not be copied.');
    omitted ||= plugin.diagnostics.some(message => message.startsWith('MCP ') || message.startsWith('mcp.json'));
    for (const skill of plugin.skills) await addSkill(skill);
    for (const [label, server] of plugin.servers) addServer(label, server);
    if (plugin.servers.some(([, server]) => server.type === 'stdio')) for (const file of pluginAttachments(plugin)) {
      const existing = attachments.get(file.path);
      if (existing && !(await sameFile(existing.data, file.data))) throw new Error('Enabled plugins have conflicting MCP support files.');
      attachments.set(file.path, file);
    }
  }
  omitted ||= input.hasHostedPluginArchives === true || input.pluginExecution === 'hosted' && input.plugins.length > 0;
  const plugin = await editPlugin(manifest, [...skills.values()], servers.size ? { $schema: pluginMcpSchema, mcpServers: Object.fromEntries(servers) } : undefined,
    undefined, [...attachments.values()]);
  if (plugin.diagnostics.length) throw new Error(plugin.diagnostics[0]);
  return { plugin, omitted };
}

export async function agentFromChat(name: string, input: ChatConfiguration): Promise<AgentDefinition> {
  const base = input.baseAgent;
  const skills: JsonValue[] = [];
  for (const entry of skillInputs(input)) {
    if (isInlineAgentSkill(entry) || isAgentSkillReference(entry) && isCentralSkillId(entry.skill_id)) skills.push(entry);
    else skills.push(await inlineSkillBundle(await loadBundle(input, entry)));
  }
  const originalSkillTool = agentSkillsTool(input.tools);
  const tools = agentToolList(input.tools).filter(tool => isObject(tool) && !['mcp', 'skills', 'function'].includes(String(tool.type)) &&
    (base || tool.type === 'plugins' || tool.execution === 'server'));
  for (const { key, endpoint, server, options } of mcpInputs(input)) {
    if (!endpoint) throw new Error('An MCP server has no portable endpoint.');
    const { allowedTools, readOnly, requireApproval, allowedCallers, deferLoading, async: asynchronous } = options ?? {};
    const execution = server.execution ?? options?.execution ?? input.modelContext?.execution;
    const portableExecution = execution === 'hosted' ? 'server' : execution;
    const usesChatFormPolicy = server.execution === undefined && (options?.formElicitation !== undefined || !server.capabilities && execution !== 'provider');
    const capabilities = usesChatFormPolicy ? chatMcpFormElicitation(options, input.defaultMcpElicitation ?? false)
      ? formMcpCapabilities : undefined : server.capabilities;
    const { capabilities: _capabilities, ...rest } = server;
    const allowed = readOnly || allowedTools !== undefined ? editAgentMcpAllowedTools(server, {
      ...(readOnly && { readOnly }), ...(allowedTools !== undefined && { names: allowedTools }),
    }) : server.allowed_tools;
    tools.push({ ...rest, type: 'mcp', server_label: key, server_url: endpoint,
      ...(portableExecution !== undefined && { execution: portableExecution }),
      ...(allowed !== undefined && { allowed_tools: allowed }),
      ...(requireApproval && { require_approval: requireApproval }), ...(allowedCallers && { allowed_callers: allowedCallers }),
      ...(deferLoading !== undefined && { defer_loading: deferLoading }), ...(asynchronous === true && !capabilities && { async: true }),
      ...(capabilities && { capabilities }) });
  }
  if (skills.length) tools.push({ ...originalSkillTool, type: 'skills', skills,
    execution: originalSkillTool?.execution ?? (input.skillExecution === 'hosted' ? 'server' : 'client') });
  for (const tool of input.hostedTools) if (!tools.some(value => isObject(value) && value.type === tool.type)) {
    tools.push(JSON.parse(JSON.stringify(tool)) as JsonObject);
  }
  const installed = await hostedPluginSelection(input.plugins, [])?.load();
  if (installed) tools.push({ type: 'plugins', execution: input.pluginExecution === 'hosted' ? 'server' : 'client', plugins: installed.plugins });
  const models = savedModels(input);
  const empty: JsonObject & Pick<AgentDefinition, 'model'> = {};
  const { model: legacy, mcpServers: _legacyMcp, ...definition } = base ?? empty;
  const model = legacy ? savedModels({ ...input, models: [legacy] })[0] : legacy;
  return persistentAgentDefinition({ ...definition, ...(model !== undefined && { model }), name, description: base?.description?.trim() ? base.description : input.description,
    instructions: base?.instructions?.trim() ? base.instructions : input.instructions,
    ...(models.length && { models }), ...(input.transport && !base?.transport && { transport: input.transport }),
    tools });
}
