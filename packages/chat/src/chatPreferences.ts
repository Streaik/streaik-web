import type { ChatReasoning } from '@streaik/gateway';
import { extractionSettings, fileReadSettings } from './chatExtraction.ts';
import type { ExtractionSettings, FileReadSettings } from './chatExtraction.ts';
import { localDateTimePluginId, localPlugins, localResourceSearchPluginId, localToolSearchPluginId, skillSearchPluginId } from './localPlugins.ts';
import type { LocalPluginId } from './localPlugins.ts';
import { defaultMcpPreferences, mcpTimeoutRange } from './mcpPreferences.ts';
import type { McpPreferences } from './mcpPreferences.ts';
import { persistentProviderChatSettings } from './providerChat/settings.ts';
import type { ProviderChatSettings } from './providerChat/settings.ts';
import { hostedApprovalValue, normalizeToolConfiguration } from './toolConfiguration.ts';
import type { ToolConfiguration } from './toolConfiguration.ts';
import { normalizeToolPolicy } from './chatToolPolicy.ts';
import type { ChatToolPolicy } from './chatToolPolicy.ts';
import { normalizeRealtimeSettings } from './realtimeSettings.ts';
import type { RealtimeSettings } from './realtimeSettings.ts';
import { defaultTranscriptionSplit, legacyTranscriptionSplit, normalizeTranscriptionSplit } from './transcriptionSplitPreferences.ts';
import type { TranscriptionSplitPreferences } from './transcriptionSplitPreferences.ts';
import { normalizeChatModelContext } from './chatModelContext.ts';
import type { ChatExecution, ChatModelContext } from './chatModelContext.ts';
import { normalizeFavoriteKeys } from './favorites.ts';
import { defaultChatAttachmentPreferences, normalizeChatAttachmentPreferences } from './chatAttachmentPolicy.ts';
import type { ChatAttachmentPreferences } from './chatAttachmentPolicy.ts';
import { isObject } from './mcpConfiguration.ts';
import { normalizeClientPluginOverrides } from './chatClientPlugins.ts';
import type { ClientPluginOverrides } from './chatClientPlugins.ts';

export const pinnableViews = ['models', 'providers', 'files', 'plugins', 'structure', 'usage'] as const;
export type PinnableView = (typeof pinnableViews)[number];
export const reasoningLevels = ['none', 'low', 'medium', 'high'] as const satisfies readonly ('none' | ChatReasoning)[];
export type ReasoningLevel = (typeof reasoningLevels)[number];

const toolOutputDefaults = { text: true, links: true, images: false, audio: false, video: false, documents: false };
export type ToolOutputPreferences = typeof toolOutputDefaults;
export type SkillExecution = ChatExecution;

export const chatSearchPlugins = { toolSearch: localToolSearchPluginId, resourceSearch: localResourceSearchPluginId, skillDiscovery: skillSearchPluginId } as const;
export const chatSearchKinds = ['toolSearch', 'resourceSearch', 'skillDiscovery'] as const;
export type ChatSearchKind = (typeof chatSearchKinds)[number];
export type ChatToolExecutionSettings = { enabled: boolean; execution: 'client' | 'hosted'; require_approval?: 'always' | 'never' };
export type ResourceReadSettings = Pick<ChatToolExecutionSettings, 'enabled' | 'execution'>;
export const allowsResourceRead = (settings: ResourceReadSettings | undefined, execution: 'client' | 'hosted') =>
  settings?.enabled === true && settings.execution === execution;
export type ChatSearchSettings = ChatToolExecutionSettings & { model?: string; allowed_tools?: { read_only?: boolean } };
export type ChatSearchPreferences = Partial<Record<ChatSearchKind, ChatSearchSettings>>;
export const defaultChatSearch: ChatSearchSettings = { enabled: false, execution: 'client' };
export const hasDedicatedToolSetting = (id: LocalPluginId) => id === localDateTimePluginId || chatSearchKinds.some(kind => chatSearchPlugins[kind] === id);

export type ChatPreferences = {
  delay: number;
  plugins: LocalPluginId[];
  dateTime?: ChatToolExecutionSettings;
  extraction?: ExtractionSettings;
  wait?: ChatToolExecutionSettings;
  resourceRead?: ResourceReadSettings;
  search: ChatSearchPreferences;
  enabledAgentPluginIds: string[];
  remoteSkillIds: string[];
  skillExecution?: SkillExecution;
  agentPluginExecution?: 'client' | 'hosted';
  clientPluginOverrides?: ClientPluginOverrides;
  modelContext?: ChatModelContext;
  fileRead?: FileReadSettings;
  chatAttachments: ChatAttachmentPreferences;
  pinnedViews: PinnableView[];
  favoriteModelKeys: string[];
  favoriteAgentKeys: string[];
  favoriteSkillKeys: string[];
  shareTheme: boolean;
  shareSystemContext: boolean;
  shareUserContext: boolean;
  dictate: boolean;
  showContextSize: boolean;
  showMessageTokens: boolean;
  showProviderLogo: boolean;
  showMetrics: boolean;
  showDecisions: boolean;
  decisionExecution: 'client' | 'hosted';
  routeDecision: boolean;
  showVoiceModels: boolean;
  speechPreviewText?: string;
  toolOutput: ToolOutputPreferences;
  mcp: McpPreferences;
  transcriptionSplit: TranscriptionSplitPreferences;
  providerSettings: ProviderChatSettings;
  realtimeSettings?: RealtimeSettings;
  reasoning: ReasoningLevel;
  structureId?: string;
  toolRequestConfig: ToolConfiguration;
  useToolNamespaces: boolean;
  toolPolicy: ChatToolPolicy;
};
export const toolConfigurationDefaults: Pick<ChatPreferences, 'toolRequestConfig' | 'useToolNamespaces'> = {
  toolRequestConfig: {}, useToolNamespaces: false,
};
export const composerToolDefaults: Pick<ChatPreferences, 'delay' | 'plugins' | 'remoteSkillIds' | 'toolPolicy'> = {
  delay: 40, plugins: [], remoteSkillIds: [], toolPolicy: { stopTools: [] },
};
export const defaultChatPreferences: ChatPreferences = { ...composerToolDefaults, ...toolConfigurationDefaults, search: {}, enabledAgentPluginIds: [], pinnedViews: [],
  chatAttachments: defaultChatAttachmentPreferences, favoriteModelKeys: [], favoriteAgentKeys: [], favoriteSkillKeys: [],
  shareTheme: true, shareSystemContext: true, shareUserContext: true,
  dictate: true, showContextSize: true, showMessageTokens: true, showProviderLogo: true, showMetrics: false, showDecisions: false,
  decisionExecution: 'client', routeDecision: false, showVoiceModels: true, toolOutput: toolOutputDefaults, mcp: defaultMcpPreferences,
  transcriptionSplit: defaultTranscriptionSplit, providerSettings: {}, reasoning: 'none' };

type StoredPreferences = Partial<Omit<ChatPreferences, 'toolOutput' | 'mcp' | 'providerSettings' | 'modelContext' | 'chatAttachments'> & {
  toolOutput: Partial<ToolOutputPreferences>; mcp: Partial<McpPreferences>; providerSettings: unknown;
  chatAttachments: Partial<ChatAttachmentPreferences>;
  convertAttachmentsToText: boolean;
  modelContext: ChatModelContext & Partial<Record<ChatSearchKind, boolean>>;
}>;

const booleanPreference = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback;

export function normalizeChatPreferences(value: StoredPreferences | null | undefined, installedEndpoints?: readonly string[]): ChatPreferences {
  const delay = value?.delay;
  const fileRead = typeof value?.fileRead?.enabled === 'boolean' ? fileReadSettings(value.fileRead)
    : value?.convertAttachmentsToText === true ? { enabled: true, execution: 'client' as const } : undefined;
  const plugins = value?.plugins;
  const pinned = value?.pinnedViews;
  const timeout = value?.mcp?.toolTimeoutMinutes;
  const modelContext = normalizeChatModelContext(value?.modelContext, installedEndpoints);
  const clientPluginOverrides = normalizeClientPluginOverrides(value?.clientPluginOverrides);
  const search: ChatSearchPreferences = {};
  for (const kind of chatSearchKinds) {
    const saved = value?.search?.[kind];
    if (typeof saved?.enabled === 'boolean') {
      const model = typeof saved.model === 'string' ? saved.model.trim() : '';
      const approval = kind !== 'toolSearch' && hostedApprovalValue(saved.require_approval);
      search[kind] = { enabled: saved.enabled, execution: saved.execution === 'hosted' ? 'hosted' : 'client', ...(model && { model }),
        ...(approval && { require_approval: approval }),
        ...(kind === 'skillDiscovery' && saved.allowed_tools?.read_only === true && { allowed_tools: { read_only: true } }) };
    } else if (Array.isArray(plugins) && plugins.includes(chatSearchPlugins[kind])) {
      search[kind] = { enabled: true, execution: 'client' };
    } else if (value?.modelContext?.[kind] === true) {
      search[kind] = { enabled: true, execution: 'hosted' };
    }
  }
  const toolOutput = { ...toolOutputDefaults };
  for (const key of Object.keys(toolOutput) as (keyof ToolOutputPreferences)[]) {
    toolOutput[key] = booleanPreference(value?.toolOutput?.[key], toolOutputDefaults[key]);
  }
  return {
    delay: typeof delay === 'number' && Number.isFinite(delay) ? Math.round(Math.max(0, Math.min(1000, delay)) / 10) * 10 : composerToolDefaults.delay,
    plugins: localPlugins.filter(({ id }) => !hasDedicatedToolSetting(id) && Array.isArray(plugins) && plugins.includes(id)).map(({ id }) => id),
    ...(typeof value?.wait?.enabled === 'boolean' && { wait: { enabled: value.wait.enabled, execution: value.wait.execution === 'hosted' ? 'hosted' : 'client' } }),
    ...(value?.extraction && { extraction: extractionSettings(value.extraction) }),
    ...(typeof value?.resourceRead?.enabled === 'boolean' && { resourceRead: {
      enabled: value.resourceRead.enabled, execution: value.resourceRead.execution === 'hosted' ? 'hosted' : 'client',
    } }),
    ...(typeof value?.dateTime?.enabled === 'boolean' && { dateTime: { enabled: value.dateTime.enabled,
      execution: value.dateTime.execution === 'hosted' ? 'hosted' : 'client',
      ...(hostedApprovalValue(value.dateTime.require_approval) && { require_approval: value.dateTime.require_approval }) } }),
    search,
    enabledAgentPluginIds: Array.isArray(value?.enabledAgentPluginIds)
      ? [...new Set(value.enabledAgentPluginIds.filter(id => typeof id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)))] : [],
    remoteSkillIds: Array.isArray(value?.remoteSkillIds) ? [...new Set(value.remoteSkillIds.filter(id => typeof id === 'string' && id.trim()))] : [],
    ...(value?.skillExecution === 'hosted' || value?.skillExecution === 'client' ? { skillExecution: value.skillExecution } : {}),
    ...(value?.agentPluginExecution === 'hosted' || value?.agentPluginExecution === 'client' ? { agentPluginExecution: value.agentPluginExecution } : {}),
    ...(clientPluginOverrides && { clientPluginOverrides }),
    ...(modelContext && { modelContext }),
    ...(fileRead && { fileRead }),
    chatAttachments: normalizeChatAttachmentPreferences(value?.chatAttachments),
    pinnedViews: pinnableViews.filter(view => Array.isArray(pinned) && pinned.includes(view)),
    favoriteModelKeys: normalizeFavoriteKeys(value?.favoriteModelKeys),
    favoriteAgentKeys: normalizeFavoriteKeys(value?.favoriteAgentKeys),
    favoriteSkillKeys: normalizeFavoriteKeys(value?.favoriteSkillKeys),
    shareTheme: booleanPreference(value?.shareTheme, defaultChatPreferences.shareTheme),
    shareSystemContext: booleanPreference(value?.shareSystemContext, defaultChatPreferences.shareSystemContext),
    shareUserContext: booleanPreference(value?.shareUserContext, defaultChatPreferences.shareUserContext),
    dictate: booleanPreference(value?.dictate, defaultChatPreferences.dictate),
    showContextSize: booleanPreference(value?.showContextSize, defaultChatPreferences.showContextSize),
    showMessageTokens: booleanPreference(value?.showMessageTokens, defaultChatPreferences.showMessageTokens),
    showProviderLogo: booleanPreference(value?.showProviderLogo, defaultChatPreferences.showProviderLogo),
    showMetrics: booleanPreference(value?.showMetrics, defaultChatPreferences.showMetrics),
    showDecisions: booleanPreference(value?.showDecisions, defaultChatPreferences.showDecisions),
    decisionExecution: value?.decisionExecution === 'hosted' ? 'hosted' : defaultChatPreferences.decisionExecution,
    routeDecision: value?.routeDecision === true,
    showVoiceModels: booleanPreference(value?.showVoiceModels, defaultChatPreferences.showVoiceModels),
    ...(typeof value?.speechPreviewText === 'string' && value.speechPreviewText.trim() && { speechPreviewText: value.speechPreviewText }),
    toolOutput,
    transcriptionSplit: normalizeTranscriptionSplit(value?.transcriptionSplit),
    providerSettings: persistentProviderChatSettings(value?.providerSettings),
    ...(value?.realtimeSettings && { realtimeSettings: normalizeRealtimeSettings(value.realtimeSettings) }),
    reasoning: reasoningLevels.find(level => level === value?.reasoning) ?? defaultChatPreferences.reasoning,
    ...(typeof value?.structureId === 'string' && { structureId: value.structureId }),
    toolRequestConfig: normalizeToolConfiguration(value?.toolRequestConfig),
    useToolNamespaces: value?.useToolNamespaces === true,
    toolPolicy: normalizeToolPolicy(value?.toolPolicy),
    mcp: {
      formElicitation: booleanPreference(value?.mcp?.formElicitation, defaultMcpPreferences.formElicitation),
      toolTimeoutMinutes: typeof timeout === 'number' && Number.isFinite(timeout)
        ? Math.round(Math.max(mcpTimeoutRange.min, Math.min(mcpTimeoutRange.max, timeout))) : defaultMcpPreferences.toolTimeoutMinutes,
      resetTimeoutOnProgress: booleanPreference(value?.mcp?.resetTimeoutOnProgress, defaultMcpPreferences.resetTimeoutOnProgress),
    },
  };
}

const preferencesKey = (scope: string) => `streaik-chat-preferences:${scope}`;

export function loadChatPreferences(scope?: string, installed?: readonly { endpoint: string }[]): ChatPreferences {
  if (scope) {
    try {
      const stored = JSON.parse(localStorage.getItem(preferencesKey(scope)) ?? 'null');
      const preferences = normalizeChatPreferences({ ...stored, transcriptionSplit: stored?.transcriptionSplit ?? legacyTranscriptionSplit(scope) },
        installed?.map(server => server.endpoint));
      if (isObject(stored?.modelContext) && Object.hasOwn(stored.modelContext, 'policy')) saveChatPreferences(scope, preferences);
      return preferences;
    }
    catch { /* Preferences still work for this session when storage is unavailable. */ }
  }
  return defaultChatPreferences;
}

export function saveChatPreferences(scope: string | undefined, preferences: ChatPreferences) {
  if (!scope) return;
  try { localStorage.setItem(preferencesKey(scope), JSON.stringify({ ...preferences,
    providerSettings: persistentProviderChatSettings(preferences.providerSettings) })); }
  catch { /* Preferences still work for this session when storage is unavailable. */ }
}
