import type { CatalogModel, ChatMessage, ChatRoute } from '@streaik/gateway';
import { clientToolSearchName } from '@streaik/gateway';
import { chartInstructions } from '@streaik/themes/chart-spec';
import type { McpTool } from './mcp.ts';
import { allocateMcpToolNames, mcpToolNameKey } from './mcpToolNames.ts';
import { conversationTitle, newestFirst } from './conversations.ts';
import { convertedAttachmentName } from './chatAttachments.ts';
import { modelSearchDocument, providersForCatalog, providerSearchDocument } from './aiCatalog.ts';
import { searchCatalog } from './catalogLookup.ts';
import { csvInstructions } from './csvReply.ts';
import { define, string } from './localToolSpec.ts';
import type { LocalToolSpec, PluginContext, Property, ToolDefinition } from './localToolSpec.ts';
import { skillEditorTools } from './skillEditorTools.ts';
import { isJsonObject, structurePluginId } from './structure.ts';
import { structureTools } from './structurePlugin.ts';
import { extractionPluginId, extractionTools } from './extractionPlugin.ts';
import { activateSkill, discoveredSkillTools, readSkillResource, skillTools } from './skillTools.ts';
import { clientReadResourceName, readResourceTool } from './mcpChatContext.ts';
import { agentEditorTools, agentRuntimeTools } from './localAgentTools.ts';
import { googleMultiSpeakerTools } from './googleMultiSpeakerTools.ts';
import { fileTools } from './fileTools.ts';
import { canvasTools } from './canvasTools.ts';
import { memoryPluginId, memoryTools } from './memoryTools.ts';
import { applyPatchName, isAnthropicEditorName } from '@streaik/gateway';

export type { ToolDefinition } from './localToolSpec.ts';
type LocalResult = { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

const integer = (description: string): Property => ({ type: 'integer', description });
const keyword = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const order = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
const limit = (value: unknown, fallback = 500, max = 500) =>
  typeof value === 'number' ? Math.max(1, Math.min(max, Math.floor(value))) : fallback;

const providerFilters = {
  country: string('Optional provider country filter (exact ISO country code match, case-insensitive), e.g. NL.'),
  inferenceRegion: { ...string('Optional inference region filter (exact token match, case-insensitive).'),
    enum: ['World', 'Europe', 'Americas', 'Asia', 'Africa', 'Oceania'] },
  limit: integer('Optional max number of providers to return.'),
};
async function providerResults(catalog: readonly CatalogModel[], input: Record<string, unknown>) {
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  const country = keyword(input.country);
  const region = keyword(input.inferenceRegion);
  const providers = providersForCatalog(catalog);
  const matches = query ? await searchCatalog(providers, providerSearchDocument, query)
    : [...providers].sort((a, b) => order(a.name, b.name) || order(a.id, b.id));
  const filtered = matches.filter(p => (!country || keyword(p.country) === country) &&
    (!region || p.regions?.some(s => keyword(s) === region)));
  const items = filtered.slice(0, limit(input.limit)).map(({ id, name, description, country, regions, urls }) =>
    ({ key: id, name, description, providerCountry: country, inferenceRegions: regions, urls }));
  return { total: filtered.length, count: items.length, items };
}

const modelType = string('Optional model type filter (e.g. language, image, speech).');
async function modelResults(catalog: readonly CatalogModel[], input: Record<string, unknown>) {
  const provider = keyword(input.provider);
  const type = keyword(input.type);
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  let keys: Set<string> | undefined;
  if (provider) {
    const names = providersForCatalog(catalog);
    const matchProvider = ({ id, name }: (typeof names)[number], exact: boolean) => [id, name].some(value =>
      exact ? keyword(value) === provider : keyword(value).includes(provider));
    const exact = names.filter(item => matchProvider(item, true));
    keys = new Set((exact.length ? exact : names.filter(item => matchProvider(item, false))).map(item => item.id));
  }
  const matches = query ? await searchCatalog(catalog, modelSearchDocument, query) : catalog;
  const filtered = matches.filter(model => (!keys || keys.has(model.provider)) && (!type || keyword(model.type).includes(type)));
  return query ? filtered : filtered.sort((a, b) => order(a.name, b.name) || order(a.id, b.id));
}

const aiTools = [
  define('local_ai_providers_list', 'List providers in the Gateway model catalog.', providerFilters, [],
    (input, { catalog }) => providerResults(catalog, { ...input, query: undefined })),
  define('local_ai_provider_countries_list', 'List provider country codes and their provider counts.', {}, [], (_input, { catalog }) => {
    const counts = new Map<string, number>();
    for (const { country } of providersForCatalog(catalog)) {
      const code = country?.trim().toUpperCase();
      if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    const items = Array.from(counts, ([code, providerCount]) => ({ code, providerCount })).sort((a, b) => order(a.code, b.code));
    return { total: items.length, count: items.length, items };
  }),
  define('local_ai_providers_search', 'Search providers available in the Gateway model catalog.', {
    query: string('Words or prefixes from provider names, keys, descriptions, categories, countries, or regions.'), ...providerFilters,
  }, ['query'], (input, { catalog }) => providerResults(catalog, input)),
  define('local_ai_models_search', 'Search models and capabilities in the Gateway catalog.', {
    query: string('Words or prefixes from model names, IDs, descriptions, providers, types, or tags.', { minLength: 0 }),
    provider: string('Optional provider filter by provider key or display name.'),
    type: modelType, limit: integer('Max number of models to return.'),
  }, ['query', 'limit'], async (input, { catalog }) => ({ data: (await modelResults(catalog, input)).slice(0, limit(input.limit)) })),
  define('local_ai_models_list_by_provider', 'List Gateway models by provider, with an optional model type filter.', {
    provider: string('Provider key or display name.'), type: modelType, limit: integer('Optional max number of models to return.'),
  }, ['provider'], async (input, { catalog }) => {
    const matches = await modelResults(catalog, { ...input, query: undefined });
    const data = matches.slice(0, limit(input.limit));
    return { total: matches.length, count: data.length, data };
  }),
];

function isConversationText(message: ChatMessage) {
  return message.role === 'user' || message.role === 'assistant';
}

const historyTools = [
  define('local_conversations_list_all', 'List local conversation summaries for the current profile.', {}, undefined, (_input, { history }) => ({
    conversations: [...history].sort(newestFirst).map(record => ({ id: record.id, metadata: { name: conversationTitle(record) },
      messageCount: record.messages.filter(isConversationText).length, activityAt: record.metadata?.updatedAt })),
  })),
  define('local_conversations_search_text', 'Search local conversations by text. All query words must occur in the same text part.', {
    query: string('Words or word prefixes to find together in a user or assistant text part.'),
    limit: { type: 'number', description: 'Max results (default 20, max 50)' },
  }, ['query'], (input, { searchConversationText }) => {
    if (!searchConversationText) throw new Error('Local chat history search is not available.');
    return searchConversationText((input.query as string).trim(), limit(input.limit, 20, 50));
  }),
  define('local_conversations_get_conversation', 'Get the text of a local conversation by ID.', {
    conversationId: string('Id of the conversation'),
  }, ['conversationId'], (input, { history }) => {
    const record = history.find(item => item.id === input.conversationId);
    if (!record) throw new Error('Conversation not found.');
    return { id: record.id, metadata: { name: conversationTitle(record), updatedAt: record.metadata?.updatedAt },
      messages: record.messages.filter(isConversationText).flatMap(({ id, role, parts }) => {
        const text = parts.flatMap(part => part.type === 'text' && !convertedAttachmentName(part) ? [{ type: 'text', text: part.text }] : []);
        return text.length ? [{ id, role, parts: text }] : [];
      }) };
  }),
  define('local_conversations_delete_conversation', 'Delete a local conversation other than the active conversation by ID.', {
    conversationId: string('Id of the conversation'),
  }, ['conversationId'], async ({ conversationId }, { history, activeConversationId, deleteConversation }) => {
    if (conversationId === activeConversationId) throw new Error('The active conversation cannot be deleted by a tool.');
    if (!deleteConversation || !activeConversationId) throw new Error('Local chat history deletion is not available.');
    if (!history.some(item => item.id === conversationId)) throw new Error('Conversation not found.');
    await deleteConversation(conversationId as string);
    return { deletedId: conversationId, status: 'deleted' };
  }),
];

export const localDateTimePluginId = 'local-date-time';
export const currentDateTimeToolName = 'get_current_date_time';
export const localLocationPluginId = 'local-location';
export const localToolSearchPluginId = 'local-tool-search';
export const localResourceSearchPluginId = 'local-resource-search';
export const clientResourceSearchName = 'client_resource_search';
export const skillSearchPluginId = 'skill-search';
export const skillEditorPluginId = 'local-skill-editor';
export const agentRuntimePluginId = 'local-agent-runtime';
export const agentEditorPluginId = 'local-agent-editor';
export const googleMultiSpeakerPluginId = 'local-google-multi-speaker';
export const filesPluginId = 'local-files';
export const canvasPluginId = 'local-canvas';
export const searchSkillsName = 'discover_skills';

export const localPlugins = [
  { id: 'local-artificial-intelligence', label: 'Artificial Intelligence', requiresHistory: false, tools: aiTools },
  { id: 'local-conversations', label: 'Chat History', requiresHistory: true, tools: historyTools },
  { id: filesPluginId, label: 'Files', requiresHistory: true, tools: fileTools },
  { id: canvasPluginId, label: 'Canvas', requiresHistory: false, tools: canvasTools },
  { id: memoryPluginId, label: 'Memory', requiresHistory: false, tools: memoryTools },
  { id: 'local-charts', label: 'Charts', requiresHistory: false, tools: [
    define('local_chart_instructions', 'Get the format and an example for displaying a bar, line, or doughnut chart in your reply. Call when a chart would help.',
      {}, [], () => chartInstructions),
  ] },
  { id: 'local-csv', label: 'CSV', requiresHistory: false, tools: [
    define('local_csv_instructions', 'Get the format and an example for displaying CSV as a table in your reply. Call when the user asks for CSV or wants to preview CSV data.',
      {}, [], () => csvInstructions),
  ] },
  { id: localDateTimePluginId, label: 'Date time', requiresHistory: false, tools: [
    define(currentDateTimeToolName, 'Get the current date and time in UTC and on the client device.', {}, [], () => {
      const now = new Date();
      const offset = -now.getTimezoneOffset();
      const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, -1);
      const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
      const minutes = String(Math.abs(offset) % 60).padStart(2, '0');
      return { utcNow: now.toISOString(), localNow: `${local}${offset < 0 ? '-' : '+'}${hours}:${minutes}` };
    }),
  ] },
  { id: localLocationPluginId, label: 'Location', requiresHistory: false, tools: [
    define('get_current_location', 'Get the user’s current browser location as latitude, longitude, and accuracy in meters, subject to browser permission.',
      {}, [], async (_input, { readLocation, signal }) => {
        if (!readLocation) throw new Error('The Location tool is not enabled.');
        const result = await readLocation();
        signal?.throwIfAborted();
        if (!result) throw new Error('The location lookup was canceled.');
        if ('location' in result) return result.location;
        throw new Error({
          denied: 'Location permission was denied. You can change it in your browser settings.',
          unavailable: 'Your location could not be determined.',
          timeout: 'Getting your location timed out.',
        }[result.issue]);
      }),
  ] },
  { id: localToolSearchPluginId, label: 'Tool search', requiresHistory: false, tools: [
    define(clientToolSearchName, 'Find enabled tools that match a goal. Search before calling a deferred tool.',
      { goal: string('The task the requested tools should help with.') }, ['goal'], async ({ goal }, { searchTools }) => {
        if (!searchTools) throw new Error('The tool catalog is unavailable.');
        return { selectedTools: await searchTools(goal) };
      }),
  ] },
  { id: localResourceSearchPluginId, label: 'Resource search', requiresHistory: false, tools: [
    define(clientResourceSearchName, 'Find MCP resources and resource templates on a connected server. Does not read content.',
      { serverId: string('Connected MCP server ID, not a URL.'), query: string('What resources should help with.') },
      ['serverId', 'query'], async ({ serverId, query }, { searchResources }) => {
        if (!searchResources) throw new Error('The resource catalog is unavailable.');
        return searchResources(serverId, query);
      }),
  ] },
  { id: skillSearchPluginId, label: 'Skill Discovery', requiresHistory: false, tools: [
    define(searchSkillsName, 'Find skills in the caller’s catalog or browse without a query. Use activate_discovered_skill with an exact returned skill_id.', {
      query: string('Optional description of the needed capability.', { minLength: 0, maxLength: 512 }),
      limit: { type: 'integer', description: 'Maximum number of skills to return (default 10, max 20).', minimum: 1 },
    }, undefined, ({ query, limit: max }, { searchSkills }) => {
      if (!searchSkills) throw new Error('The skill catalog is unavailable.');
      return searchSkills((query as string | undefined)?.trim() ?? '', limit(max, 10, 20));
    }),
  ] },
  { id: skillEditorPluginId, label: 'Skill Editor', requiresHistory: false, tools: skillEditorTools },
  { id: structurePluginId, label: 'Structure', requiresHistory: false, tools: structureTools },
  { id: extractionPluginId, label: 'Extraction', requiresHistory: false, tools: extractionTools },
  { id: agentRuntimePluginId, label: 'Agent Runtime', requiresHistory: false, tools: agentRuntimeTools },
  { id: agentEditorPluginId, label: 'Agent Editor', requiresHistory: false, tools: agentEditorTools },
  { id: googleMultiSpeakerPluginId, label: 'Google Multi Speaker', requiresHistory: false, tools: googleMultiSpeakerTools },
] as const;
export type LocalPluginId = (typeof localPlugins)[number]['id'];
export type LocalPluginCapabilities = { runtimeConfigured: boolean; runtimeEnabled: boolean; agentEditor: boolean; transcriptFiles: boolean; files: boolean; memory?: boolean; extraction?: boolean };

export function localPluginAvailability(id: LocalPluginId, capabilities?: LocalPluginCapabilities): 'enabled' | 'disabled' | 'hidden' {
  if (id === agentRuntimePluginId) return !capabilities?.runtimeConfigured ? 'hidden' : capabilities.runtimeEnabled ? 'enabled' : 'disabled';
  if (id === agentEditorPluginId && !capabilities?.agentEditor) return 'disabled';
  if (id === googleMultiSpeakerPluginId && !capabilities?.transcriptFiles) return 'disabled';
  if (id === extractionPluginId && (!capabilities?.files || !capabilities.extraction)) return 'disabled';
  if ((id === filesPluginId || id === canvasPluginId) && !capabilities?.files) return 'disabled';
  if (id === memoryPluginId && !capabilities?.memory) return 'disabled';
  return 'enabled';
}

export type ChatTool = { source: 'local'; plugin: (typeof localPlugins)[number]; spec: LocalToolSpec; definition: ToolDefinition }
  | { source: 'skill'; definition: ToolDefinition }
  | { source: 'mcp-resource'; definition: ToolDefinition }
  | { source: 'mcp'; tool: McpTool; definition: ToolDefinition };

const registeredNames = new Set(localPlugins.flatMap(plugin => plugin.tools.map(({ definition }) => definition.name)));
if (registeredNames.size !== localPlugins.reduce((total, plugin) => total + plugin.tools.length, 0)) {
  throw new Error('Duplicate local tool name.');
}
for (const skill of skillTools) registeredNames.add(skill.name);
for (const skill of discoveredSkillTools) registeredNames.add(skill.name);
registeredNames.add('search_skills'); // legacy transcript
registeredNames.add(readResourceTool.name);
registeredNames.add(clientReadResourceName);

export function activeChatTools(route: ChatRoute, enabled: readonly LocalPluginId[], historyAvailable: boolean, mcpTools: readonly McpTool[], hasSkills = false,
  resourceTool?: ToolDefinition, skillSearchSupported = true, capabilities?: LocalPluginCapabilities, skillDiscoveryReadOnly = false): ChatTool[] {
  const tools: ChatTool[] = [];
  const hasSkillSearch = skillSearchSupported && enabled.includes(skillSearchPluginId);
  if (hasSkills && (route.mode === 'gateway' || route.mode === 'direct')) {
    for (const definition of skillTools) tools.push({ source: 'skill', definition });
  }
  if (hasSkillSearch && !skillDiscoveryReadOnly) for (const definition of discoveredSkillTools) tools.push({ source: 'skill', definition });
  for (const plugin of localPlugins) {
    if (enabled.includes(plugin.id) && localPluginAvailability(plugin.id, capabilities) === 'enabled' && (!plugin.requiresHistory || historyAvailable) &&
        (plugin.id !== localResourceSearchPluginId || resourceTool) && (plugin.id !== skillSearchPluginId || hasSkillSearch)) {
      for (const spec of plugin.tools) tools.push({ source: 'local', plugin, spec,
        definition: skillDiscoveryReadOnly && spec.definition.name === searchSkillsName
          ? { ...spec.definition, description: 'Find skills in the caller’s catalog or browse without a query. Catalog skills cannot be activated in this mode.' }
          : spec.definition });
    }
  }
  const reserved = new Set([...registeredNames, ...tools.map(tool => tool.definition.name), applyPatchName,
    clientToolSearchName, 'wait', 'async_wait', 'ai_input_required', 'memory']);
  for (const { remoteName } of mcpTools) if (isAnthropicEditorName(remoteName)) reserved.add(remoteName);
  const names = allocateMcpToolNames(mcpTools.map(tool => ({ server: tool.server.id, name: tool.remoteName,
    serverHint: tool.server.title, digest: tool.nameDigest })), reserved);
  const seen = new Set<string>();
  for (const tool of mcpTools) {
    const key = mcpToolNameKey(tool.server.id, tool.remoteName);
    if (seen.has(key)) continue;
    seen.add(key);
    tools.push({ source: 'mcp', tool, definition: { name: names.get(key)!, description: tool.description,
      inputSchema: tool.inputSchema, outputSchema: tool.outputSchema } });
  }
  if (resourceTool) tools.push({ source: 'mcp-resource', definition: resourceTool });
  return tools;
}

export async function runLocalTool(tool: Extract<ChatTool, { source: 'local' }>, input: unknown, context: PluginContext): Promise<LocalResult> {
  try {
    context.signal?.throwIfAborted();
    if (!isJsonObject(input)) throw new Error('Expected tool arguments as a JSON object.');
    const schema = tool.definition.inputSchema;
    const values = Object.fromEntries(Object.entries(input));
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(values, key)) throw new Error(`Missing argument: ${key}.`);
    }
    for (const [key, value] of Object.entries(values)) {
      if (!Object.hasOwn(schema.properties ?? {}, key)) throw new Error(`Unknown argument: ${key}.`);
      const property = schema.properties?.[key] as Property;
      if (property.type === 'string' ? typeof value !== 'string' || value.length > (property.maxLength ?? 4096) ||
          (!value.trim() && property.minLength !== 0) ||
          (property.enum && !property.enum.some(item => keyword(item) === keyword(value)))
        : property.type === 'boolean' ? typeof value !== 'boolean'
        : property.type === 'object' ? !isJsonObject(value)
        : property.type === 'array' ? !Array.isArray(value) || value.length < property.minItems || value.length > property.maxItems || !value.every(Number.isSafeInteger)
        : typeof value !== 'number' || !Number.isFinite(value) || (property.minimum === undefined ? value <= 0 : value < property.minimum) ||
          (property.type === 'integer' && !Number.isSafeInteger(value))) throw new Error(`Invalid argument: ${key}.`);
    }
    const structuredContent = await tool.spec.run(values, context);
    if (JSON.stringify(structuredContent).length > 128 * 1024) throw new Error('Result is too large. Try a narrower search.');
    return { content: [], structuredContent };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'The local tool could not be completed.' }] };
  }
}

export function toolPartName(part: ChatMessage['parts'][number]) {
  return part.type === 'dynamic-tool' ? part.toolName : part.type.startsWith('tool-') ? part.type.slice(5) : undefined;
}

function googleReplayMedia(message: ChatMessage, model: string | undefined) {
  const media = new Set<ChatMessage['parts'][number]>();
  if (message.role !== 'assistant' || !model?.startsWith('google/')) return media;
  let replay = false;
  // The gateway ends each round with the native snapshot, after the media cards.
  for (let index = message.parts.length - 1; index >= 0; index--) {
    const part = message.parts[index];
    if (part.type === 'step-start') { replay = false; continue; }
    if (part.type === 'reasoning') {
      const snapshot = part.providerMetadata?.google?.googleInteractionsReplay;
      if (snapshot && typeof snapshot === 'object' && 'model' in snapshot && 'media' in snapshot &&
          snapshot.model === model.slice('google/'.length) && snapshot.media === true) replay = true;
    }
    if (!replay || !('toolCallId' in part) || part.state !== 'output-available' || !part.providerExecuted ||
        part.approval || part.toolMetadata?.streaikHosted !== true) continue;
    const kind = /^(image|audio|video|document)_generation$/.exec(toolPartName(part) ?? '')?.[1];
    if (kind && part.toolCallId.endsWith(`/${kind}`)) media.add(part);
  }
  return media;
}

// Never replay unfinished calls or results from local plugins that are no longer enabled.
// Native routes use ordinary tool results, not signed API-chat approval records.
export function filterLocalToolReplay(messages: ChatMessage[], definitions: readonly ToolDefinition[], apiChat = true, enabledSkillIds?: ReadonlySet<string>,
  enabledMcpResourceServers?: ReadonlySet<string>, nativeMcp = false, skillDiscoveryCalls?: ReadonlySet<string>, model?: string,
  resourceReplayNames?: ReadonlySet<string>): ChatMessage[] {
  const allowed = new Set(definitions.map(({ name }) => name));
  return messages.flatMap(message => {
    const replayMedia = googleReplayMedia(message, apiChat ? model : undefined);
    let changed = false;
    const parts = message.parts.flatMap((part): ChatMessage['parts'] => {
      const name = toolPartName(part);
      if (!name || !('toolCallId' in part)) return [part];
      if (part.providerExecuted && name === 'audio_generation' && part.toolCallId.startsWith('mcp_openai_audio_')) {
        if (model === 'openai/gpt-audio-1.5' && part.state === 'output-available' && (apiChat || nativeMcp)) return [part];
        changed = true;
        return [];
      }
      if (part.toolMetadata?.streaikAgentNative !== undefined) {
        changed = true;
        return [];
      }
      if (part.providerExecuted && name === 'streaik_hosted_mcp_result') {
        if (apiChat && part.state === 'output-available' && !part.toolMetadata?.streaikAgent) return [part];
        changed = true;
        return [];
      }
      if (part.providerExecuted && !part.approval && part.toolMetadata?.streaikHosted === true) {
        if (replayMedia.has(part)) return [part];
        changed = true;
        return [];
      }
      if (part.providerExecuted && part.approval && typeof part.approval.approved === 'boolean') {
        if (nativeMcp && part.state === 'approval-responded' && name.startsWith('mcp.')) return [part];
        if (apiChat && part.state === 'approval-responded' && name === 'streaik_mcp_execution_approval') return [part];
        if (apiChat && part.state === 'approval-responded' && name === 'streaik_hosted_mcp_approval' && !part.toolMetadata?.streaikAgent) return [part];
        if (apiChat && name === 'streaik_mcp_result_review' && (part.state === 'approval-responded' || part.state === 'output-available')) {
          const { toolMetadata: _preview, ...decision } = part;
          const { descriptor: _descriptor, ...approval } = part.approval;
          changed = true;
          return [{ ...decision, approval, ...(!part.approval.approved && { output: undefined }) } as typeof part];
        }
      }
      // Replay of provider elicitation is scoped separately to the active frontier.
      if (name === 'ai_input_required' && apiChat && part.state === 'output-available') return [part];
      const declined = part.state === 'approval-responded' && part.approval?.approved === false;
      const complete = part.state === 'output-available' || part.state === 'output-error' || declined;
      const reviewed = part.approval?.id?.trim() && (declined || part.approval.approved === true);
      const unapproved = apiChat && !part.providerExecuted && !reviewed;
      const skillCall = name === activateSkill || name === readSkillResource;
      const skillId = skillCall && part.input && typeof part.input === 'object' && 'skill_id' in part.input ? part.input.skill_id : undefined;
      const sharesSkill = skillCall && part.state === 'output-available' &&
        !(part.output && typeof part.output === 'object' && 'isError' in part.output && part.output.isError === true);
      const isResource = name === readResourceTool.name || name === clientReadResourceName || name === clientResourceSearchName;
      const sourceId = isResource && part.input && typeof part.input === 'object' && 'serverId' in part.input ? part.input.serverId : undefined;
      const disconnectedResource = isResource && typeof sourceId === 'string' && !enabledMcpResourceServers?.has(sourceId);
      const outsideSkillScope = (name === searchSkillsName || name === 'search_skills' || discoveredSkillTools.some(tool => tool.name === name) ||
        sharesSkill && (typeof skillId !== 'string' || !enabledSkillIds?.has(skillId))) &&
        !skillDiscoveryCalls?.has(part.toolCallId);
      if (outsideSkillScope || disconnectedResource || unapproved || (!complete && !part.providerExecuted) || part.state === 'approval-requested' ||
        (part.providerExecuted && part.approval) || (registeredNames.has(name) && !allowed.has(name) &&
          !(isResource && complete && !part.providerExecuted && typeof sourceId === 'string' && resourceReplayNames?.has(name)))) {
        changed = true;
        return [];
      }
      if (apiChat || !part.approval) return [part];
      changed = true;
      const { approval, ...result } = part;
      if (approval.approved === false) return [{ ...result, state: 'output-available', output: 'The user declined to run this tool.', errorText: undefined }];
      if (part.state === 'output-available' || part.state === 'output-error') return [{ ...part, approval: undefined }];
      return [];
    });
    if (!changed) return [message];
    return parts.some(part => part.type !== 'step-start') ? [{ ...message, parts }] : [];
  });
}
