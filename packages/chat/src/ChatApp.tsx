import { useChat } from '@ai-sdk/react';
import { encodeSchedule, occurrence, type Schedule } from './conversationSchedule';
import { anthropicSandboxContinuation, clientVideoCall, openAIProgramContinuation, videoReadMode } from '@streaik/gateway';
import { GatewayError, gatewayChatEndpoints, isSpeechCatalogModel, nativeChatEndpoints, realtimeProtocolForModel, pickChatCatalogModels,
  managedAgentProvider, managedSessionReference, scopeManagedHistory, supportsScopedChatOptions } from '@streaik/gateway';
import type { AgentBackend, ChatRoute, DirectChat, GatewayChatEndpoint, HostedAgentSelection, HostedMcpTool } from '@streaik/gateway';
import type { CatalogModel, ChatMessage, ChatReasoning, ChatToolChoice, DecisionChoiceResult, Gateway } from '@streaik/gateway';
import { anthropicEditor, anthropicMemory, anthropicMemoryName, applyPatchName, hasApplyPatch, isAnthropicEditorName } from '@streaik/gateway';
import { isMemoryTool, memoryPluginId, memoryResult, withoutMemoryActivity } from './memoryTools';
import { runMemory } from './memoryStore';
import { Button, ThemeRoot, useColorScheme, useThemeName } from '@streaik/themes';
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ConversationRuntime, ConversationRuns } from './conversationRuns';
import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { AssistantAudio, AssistantImages, AssistantVideo } from './AssistantAttachments';
import { ChatComposer, AttachmentChip } from './ChatComposer';
import type { ComposerBadge } from './ChatComposer';
import { httpLink } from './chatAttachments';
import { MessageActions } from './MessageActions';
import { MessageClock, MessageTime } from './MessageTime';
import { csvPreviewAttachments } from './markdownPreviews';
import { outputAttachmentsByReply } from './outputAttachments';
import type { OutputAttachment } from './outputAttachments';
import { conversationCost, hasRealtimeUsage, latestContextUsage, withReplyMetadata } from './messageMetadata';
import { AssistantSpeaker } from './AssistantSpeaker';
import { ChatIcon } from './ChatIcon';
import { ChatNavigation } from './ChatNavigation';
import type { ChatAccount, ChatView, ConversationTransferActions } from './ChatNavigation';
import { ProviderFilters } from './ProviderFilters';
import type { ProviderMenuOptions } from './ProviderMenu';
import type { ProviderDefaults } from './providerSelection';
import { agentLaunchKey, chatLocation, conversationPath, launchQuery, pagePaths, rootModelPath, withoutLaunchPrompt } from './chatLocation';
import { linkedPromptNeedsInput, noLinkedPromptModel, unavailableLinkedModel, useLaunchPrompt, useModelPickerSelection } from './useModelLaunch';
import type { ModelLaunch } from './useModelLaunch';
import { ModelsView, ProvidersView } from './CatalogViews';
import { ModelPicker, ModelSelectionFavorites } from './ModelPicker';
import { AgentChatPicker, ChatModeButtons } from './AgentChatPicker';
import { SelectionFavorites } from './FavoriteButton';
import { toggleFavorite } from './favorites';
import { browserAgentModel, browserGatewayAgentModels } from './agentChat';
import { useAgentChat } from './useAgentChat';
import { hostedAgentSelection, hostedWorkflowSelection, selectAgentDecisionModel } from './agentWorkflows';
import type { AgentWorkflowPreference } from './agentWorkflows';
import { defaultAgentModelIds, resolveModelSelection } from './modelSelection';
import { selectDictationTarget } from './composerDictation';
import type { ComposerDictation } from './composerDictation';
import { chatVoiceSpeech, chatVoiceTranscription, transcriptionVoiceOptions } from './chatVoiceModels';
import { createChatVoiceOutput } from './chatVoiceSpeech';
import { runMicrophone } from './liveTranscription';
import { dictationFormat } from './microphone';
import { liveSession, realtimeSession } from './realtimeSettings';
import { startVoiceConversation, voiceHistory } from './voiceConversation';
import type { VoiceCallbacks, VoiceSession } from './voiceConversation';
import { startSocketVoiceConversation } from './socketVoiceConversation';
import { gemini4Live, googleLiveSpeech, socketVoiceSetup } from './socketVoiceSettings';
import { pageRouteMenu } from './routeMenu';
import { createGateway, lyriaChatHistory, lyriaChatModel, roboticsModel } from '@streaik/gateway';
import { loadDisabledRoutes, resolveRouteOptions } from './routePreferences';
import type { RouteKind, RouteOption } from './routePreferences';
import { directAgentRoutes, directModelRoutes } from './directRoutes';
import { AgentsProvider, useAgents } from './AgentsProvider';
import { AgentsView } from './AgentsView';
import { SettingsDialog } from './SettingsDialog';
import { ChatSettingsDialog, ToolApprovalDialog, ViewContextDialog } from './ChatToolsDialogs';
import type { ToolReview } from './ChatToolsDialogs';
import { ChatActivity, groupMessageParts, invocationName } from './ChatActivity';
import type { Invocation } from './ChatActivity';
import { ChatBackdrop, ChatBackgroundProvider } from './ChatBackground';
import { allowsResourceRead, chatSearchKinds, chatSearchPlugins, loadChatPreferences, saveChatPreferences } from './chatPreferences';
import type { ChatPreferences } from './chatPreferences';
import { asyncDialect, asyncWaitName, asyncWaitSeconds, clientToolSearchName, nativeAsyncKey, nativeAsyncReplayKey, waitInputSchema } from '@streaik/gateway';
import type { NativeAsyncReplay, NativeAsyncTurn } from '@streaik/gateway';
import { ClientAsyncTools } from './clientAsyncTools';
import { agentHostedMcp, browserMcpAllows, chatHostedMcp, chatHostedSearch, chatMcpExecution, chatMcpFormElicitation, chatMcpSettingsKey, hostedAsyncRequestTools, hostedMcpRoute, supportsHostedWait, withMcpHeaders } from './chatModelContext';
import { hostedToolConfigurationKey, toolOptions, wireToolOptions } from './toolConfiguration';
import { activeChatProviders, chatProviderForModel, chatProviderRequest, chatProviderLabel, scopedChatPreferences } from './providerChat/settings';
import type { ProviderChatSettings } from './providerChat/settings';
import { chatProviderTools, removeNativeTool } from './providerChat/tools';
import { filterToolOutputContent, withoutToolResultMetadata } from './toolOutputContent';
import { isWorldPart, remainingWorldInlineBytes, withoutWorldActivities, worldOutput, worldTool } from './worldActivity';
import type { WorldOutput } from './worldActivity';
import { startWorldRun, validWorldText } from './worldRun';
import type { WorldRun } from './worldRun';
import { WorldRunContext } from './WorldPlayer';
import { buildRequestContext, requestContextText, withRequestContext } from './chatContext';
import type { RequestContext, RequestUserIdentity } from './chatContext';
import { readChatGeolocation } from './chatGeolocation';
import { activeChatTools, agentEditorPluginId, agentRuntimePluginId, clientResourceSearchName, filesPluginId, filterLocalToolReplay, googleMultiSpeakerPluginId, localDateTimePluginId, localLocationPluginId, localPluginAvailability, localPlugins, localResourceSearchPluginId, localToolSearchPluginId, runLocalTool, searchSkillsName, skillSearchPluginId, skillEditorPluginId, toolPartName } from './localPlugins';
import type { ChatTool, LocalPluginCapabilities } from './localPlugins';
import { canvasPluginId } from './localPlugins';
import { isCanvasTool } from './canvasTools';
import { withEditorMarkdown, withoutEditorMarkdown } from './editorMarkdown';
import { runAnthropicEditor, runApplyPatch } from './fileEditor';
import type { MarkdownPreview } from './markdownPreview';
import { agentBuiltInTool, agentChatToolDefaults, agentMcpAllowsDiscoveredTool, agentMcpServers, agentSkillsTool, agentToolList } from './agentTools';
import { apiChatTools, chatRequestTools, chatToolCapabilities, configureChatTools, toolConfigurationKey, toolPolicyKey } from './chatToolRequest';
import type { ChatRequestTool } from './chatToolRequest';
import { isClientToolSearch, searchClientTools, searchGoogleClientTools, searchLocalToolCatalog } from './clientToolSearch';
import { googleTool } from './providerChat/google/options';
import { searchClientResources } from './clientResourceSearch';
import { searchModels } from './searchSelection';
import type { SearchAgent } from './searchSelection';
import { continueToolPolicy, toolComplete, toolPolicyForTurn } from './chatToolPolicy';
import type { ChatToolPolicy, ToolProgress } from './chatToolPolicy';
import { discoveredSkillTools, resolveSkillTool } from './skillTools';
import type { TurnSkillArchives } from './skillTools';
import { createSkillDiscovery } from './skillDiscovery';
import type { TurnSkillDiscovery } from './skillDiscovery';
import type { LocalSkill } from './skillBundles';
import { defaultSkillVersion } from './skillBundles';
import { SkillsView } from './SkillsView';
import { StructureView } from './StructureView';
import { readStructureFormat, structurePluginId, structureRoleId } from './structure';
import { extractionPluginId } from './extractionPlugin';
import type { StructureFormat } from './structure';
import { createStructureAgent } from './structurePlugin';
import { useStructures } from './useStructures';
import type { Structures } from './useStructures';
import { PluginsView } from './PluginsView';
import { PluginMcpNotices } from './PluginMcpNotices';
import { embeddedPluginSkills, pluginTitle } from './agentPlugins';
import { pluginItemKey, projectClientPlugin, setClientPluginOverride } from './chatClientPlugins';
import { agentPluginArchives, hostedPluginSelection, pluginExecutionForRoute } from './chatHostedPlugins';
import { agentFromChat, hasChatConfiguration, pluginFromChat } from './chatConfigurationSave';
import { agentExtraction, agentFileRead, attachmentConfigurationError, extractionDescriptor, extractionSettings, extractionStructures, extractionTurn, fileReadSettings } from './chatExtraction';
import type { ChatConfiguration, ChatSaveKind, ChatSaveResult } from './chatConfigurationSave';
import { useEmbeddedAgentPlugins } from './useEmbeddedAgentPlugins';
import { useAgentPlugins } from './useAgentPlugins';
import type { AgentPlugins } from './useAgentPlugins';
import { usePluginMcp } from './usePluginMcp';
import type { PluginCredentials } from './usePluginMcp';
import { FileLibraryProvider, useFileLibrary, useLibraryFiles } from './FileLibraryProvider';
import { isRemoteFile, pickLibraryFile } from './fileLibrary';
import { FilesView } from './FilesView';
import { useLocalSkills } from './useLocalSkills';
import type { LocalSkills } from './useLocalSkills';
import { useRemoteSkills } from './useRemoteSkills';
import type { RemoteSkills } from './useRemoteSkills';
import { ChatSkillsPicker, useChatSkillChoices } from './ChatSkillsPicker';
import { assignedAgent, selectAgentRoleId } from './agentCatalog';
import type { AgentsConfig } from './agentCatalog';
import { browserChatSkills, hostedChatSkills } from './agentChatSkills';
import { agentModels as configuredAgentModels, agentTransportEndpoint } from './agentDefinition';
import { evaluateAgentReply, readAgentChecks } from './agentEvaluations';
import type { AgentChecks } from './agentEvaluations';
import { agentChatProviderSettings, agentProviderOptions, agentProviderRequest, appAgentProviderDefaults, withAgentProviderOptions } from './agentProviderSettings';
import { conversationOpeningText, newConversation, newestFirst } from './conversations';
import type { Conversation } from './conversations';
import { createCloudContentStorage } from './cloudContentStorage';
import type { CloudContentConfig } from './cloudContentStorage';
import { contentStorageMessage, createLocalContentStorage, readStorageMode, saveStorageMode } from './contentStorage';
import type { ContentStorage, StorageMode } from './contentStorage';
import { downloadConversation, parseConversation } from './conversationTransfer';
import type { createConversationSearch, SearchConversationText, SearchHistory } from './conversationSearch';
import { callMcpTool, McpDescriptorAuthUnsupported, mcpFailureOutput, readMcpResource } from './mcp';
import type { McpOptions } from './mcp';
import { McpElicitationProvider, useElicitationQueue } from './McpElicitation';
import { isHostedInputCall, isProviderInputCall, providerElicitationForm, providerInputTool } from './providerElicitation';
import { clientReadResourceName, deferredReadResourceTool, hostedMcpContext, mcpContextBlocks, mcpResourceCatalog, readResourceTool, resolveResourceRead } from './mcpChatContext';
import type { HostedMcpContext } from './mcpChatContext';
import { McpServerEditor, McpServersView, ModelContextDialog } from './McpServersView';
import type { McpEditorTarget } from './McpServersView';
import { useAgentMcp } from './useAgentMcp';
import { useMcpSelection, useMcpServers } from './useMcpServers';
import { backgroundMcpLookupPageLimit, mcpArtworkUrls, useMcpRegistry } from './useMcpRegistry';
import { CatalogMark } from './CatalogMark';
import type { McpServers } from './useMcpServers';
import { CredentialSettings } from './CredentialSettings';
import { VaultUnlockDialog } from './VaultUnlockDialog';
import type { CredentialVault } from './useCredentialVault';
export { useCredentialVault } from './useCredentialVault';
export type { McpAppAuth, McpOptions, McpRemoteHeader } from './mcp';
export { isMcpRuntime } from './mcp';
import { agentModelDecisionInstructions, appDecisionRouter, catalogTokenRates, chatDecisionInput, chatModelDecision, modelDecisionRouter, selectModelRoleId, useDecisionRoute } from './modelDecisions';
import type { DecisionAgentContext, ModelDecision, ModelRouter } from './modelDecisions';
import { decideGatewayChatRoute, selectRouteRoleId } from './routeDecisions';
import type { HostedModelSelection } from '@streaik/gateway';
import { decisionActivity, routeDecisionActivity, withDecisionActivity, withoutDecisionActivity } from './decisionActivity';
import { conversationNameRoleId, resourceSearchRoleId, runTextAppAgent, skillDiscoveryRoleId, toolSearchRoleId, welcomeRoleId } from './textAppAgents';
import type { SearchRole, TextAppRequest } from './textAppAgents';
import { WelcomeHeading } from './WelcomeHeading';
import { useAppTranslation } from './i18n';
import './chat.css';
import { useImageRoute } from './imageRoute';
import type { ImageRouteSetting } from './imageRoute';
import { dictationLiveOptions, transcriptionPickerModels, useTranscriptionRoute } from './transcriptionPreferences';
import type { TranscriptionRouteSetting } from './transcriptionPreferences';
import { resolveSpeechRoute, useSpeechRoute } from './speechPreferences';
import type { SpeechRoute, SpeechRouteSetting } from './speechPreferences';
import { useMessageSpeech } from './useMessageSpeech';
import type { MessageSpeechState, ToggleMessageSpeech } from './useMessageSpeech';
import { useVideoJobs } from './useVideoJobs';
export { BrowserRouter as ChatRouter } from 'react-router';
export { localizationReady, useAppTranslation } from './i18n';
export { default as providerDirectory } from './provider-directory.json';
export { parseProviderDefaults } from './providerSelection';
export type { ProviderDefaults } from './providerSelection';
export type { AgentsConfig } from './agentCatalog';
export type { AgentDefinition } from './agentDefinition';

const AssistantMarkdown = lazy(() => import('./AssistantMarkdown'));
const UsageView = lazy(() => import('./UsageView'));
const ImagesView = lazy(() => import('./ImagesView'));
const VideosView = lazy(() => import('./VideosView'));
const TranscriptionsView = lazy(() => import('./TranscriptionsView'));
const SpeechView = lazy(() => import('./SpeechView'));

type Connection = {
  ready: boolean;
  /** Host-selected stable account/profile ID, never an auth token or key. Omit to disable persistence. */
  historyProfile?: string;
  modelRevision?: number;
  /** BYOK provider IDs with configured keys. Otherwise use providers from the gateway model catalog. */
  skillUploadProviderIds?: string[];
  emptyMessage?: string;
  /** Show the API-key settings shortcut when the BYOK connection needs a key. */
  providerKeyRequired?: boolean;
  /** Present while the BYOK vault is locked. */
  vaultUnlock?: { busy: boolean; open: () => void };
  credentialVault?: CredentialVault;
  promptVaultOnLoad?: boolean;
  account?: ChatAccount;
  /** Optional identity shared with the model in the main chat's user context. */
  userIdentity?: RequestUserIdentity;
  signIn?: ReactNode;
  settings?: ReactNode;
  apiKeySettings?: ReactNode;
  mcp?: McpOptions;
  /** Disallow MCP configuration and discard in-memory headers when the user signs out or locks the profile. */
  mcpSession?: boolean;
  direct?: DirectChat;
  agentBackend?: AgentBackend;
  /** Deployment capabilities can remain visible when credentials are unavailable. */
  agentBackendUrl?: string;
  gatewayRequired?: boolean;
  /** Hosted agent discovery allowlist. BYOK supplies configured key provider IDs, never key values. */
  agentProviderIds?: readonly string[];
  cloudContent?: CloudContentConfig;
};

function errorMessage(error: unknown, fallback: string) {
  return error instanceof GatewayError ? error.message : fallback;
}

function useModels(source: Gateway | DirectChat | undefined, ready: boolean, revision: number, scope?: string) {
  const { t } = useAppTranslation();
  const [result, setResult] = useState<{ source: Gateway | DirectChat; stamp: string; catalog: CatalogModel[]; error?: { detail?: string } }>();
  const [refresh, setRefresh] = useState(0);
  const stamp = JSON.stringify([scope, revision, refresh]);
  useEffect(() => {
    if (!ready || !source) return;
    const controller = new AbortController();
    void source.listModelCatalog(controller.signal).then(
      (catalog) => { if (!controller.signal.aborted) setResult({ source, stamp, catalog }); },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ source, stamp, catalog: [], error: { detail: errorMessage(error, '') || undefined } });
      },
    );
    return () => controller.abort();
  }, [source, ready, stamp]);
  const current = ready && result && result.source === source && result.stamp === stamp ? result : undefined;
  return { result: current && { catalog: current.catalog, error: current.error && t(current.error.detail ?? 'Could not load models.') },
    reload: () => setRefresh((n) => n + 1) };
}

type MessagePreferences = Pick<ChatPreferences, 'showMessageTokens' | 'showProviderLogo' | 'showMetrics' | 'showDecisions'>;

function AssistantHeader({ message, showProviderLogo }: { message: ChatMessage; showProviderLogo: boolean }) {
  const { t } = useAppTranslation();
  return <div className="chat-message-header">
    <AssistantSpeaker model={message.metadata?.model} showProviderLogo={showProviderLogo} />
    <span className="chat-badge chat-ai-badge"><ChatIcon name="agents" />{t('Generated by AI')}</span>
    <MessageTime timestamp={message.metadata?.timestamp} />
  </div>;
}

const Message = memo(function Message({ message, showMessageTokens, showProviderLogo, showMetrics, showDecisions, pendingReply, speechState,
  onReadAloud, attachments, replyAttachments, menuContainer, foldTrailingActivity, queued }: {
  message: ChatMessage; pendingReply: boolean; foldTrailingActivity: boolean; speechState?: MessageSpeechState; onReadAloud?: ToggleMessageSpeech;
  queued?: boolean;
  attachments?: readonly OutputAttachment[]; replyAttachments?: readonly OutputAttachment[]; menuContainer: HTMLDivElement | null;
} & MessagePreferences) {
  const { t } = useAppTranslation();
  const user = message.role === 'user';
  const groups = useMemo(() => groupMessageParts(message.parts, user, showDecisions, foldTrailingActivity),
    [message.parts, user, showDecisions, foldTrailingActivity]);
  const csv = useMemo(() => message.role === 'assistant' ? csvPreviewAttachments(message.id,
    groups.filter(group => group.type === 'text'), attachments) : undefined, [message.id, message.role, groups, attachments]);
  const menuFiles = csv?.files.length ? [...(attachments ?? []), ...csv.files] : attachments;
  if (!groups.length && !attachments?.length && !(message.role === 'assistant' && message.parts.some(part => part.type === 'source-url' && httpLink(part.url)))) return null;
  return <><article className="chat-message" data-role={message.role} aria-label={t(user ? 'You' : 'Assistant')}>
    {user ? <MessageTime timestamp={message.metadata?.timestamp} /> : <AssistantHeader message={message} showProviderLogo={showProviderLogo} />}
    <div className="chat-message-body">
      {groups.map((group) => {
        if (group.type === 'attachment') {
          const url = group.part.type === 'file' ? httpLink(group.part.url) : undefined;
          return <AttachmentChip key={group.start} name={group.name ?? t('Attachments')} url={url}
            note={group.part.type === 'text' ? t('As text') : undefined} />;
        }
        if (group.type === 'activity') return <ChatActivity key={group.start} parts={group.parts} replyAttachments={menuContainer ? replyAttachments : undefined}
          renderMarkdown={text => <Suspense fallback={<div className="chat-user-text">{text}</div>}><AssistantMarkdown text={text} /></Suspense>} />;
        return user ? <div key={group.start} className="chat-user-text">{group.text}</div>
          : <Suspense key={group.start} fallback={<div className="chat-user-text">{group.text}</div>}>
            <AssistantMarkdown text={group.text} previews structuredOutput={!pendingReply && message.metadata?.structuredOutput === true}
              csvNames={csv?.filenames.get(group.start)} menuAvailable={!!menuContainer} />
          </Suspense>;
      })}
      {attachments && <AssistantImages files={attachments} />}
      {attachments?.filter(file => file.preview === 'audio').map(file => <AssistantAudio key={file.id} file={file} />)}
    </div>
    <MessageActions message={message} showMessageTokens={showMessageTokens} showMetrics={showMetrics}
      pendingReply={pendingReply} queued={queued} speechState={speechState} onReadAloud={onReadAloud} attachments={menuFiles} menuContainer={menuContainer}
      userText={user ? groups.flatMap(group => group.type === 'text' ? [group.text] : []).join('\n\n') : undefined} />
  </article>
    {attachments?.filter(file => file.preview === 'video').map(file => <article key={file.id} className="chat-message" data-role="assistant"
      aria-label={t('Generated video')}>
      <AssistantHeader message={message} showProviderLogo={showProviderLogo} />
      <div className="chat-message-body"><AssistantVideo file={file} /></div>
    </article>)}
  </>;
});

function Transcript({ messages, showMessageTokens, showProviderLogo, showMetrics, showDecisions, gateway, speechModel, speechRoute, scope, pendingReply,
  menuContainer, latestReplySettled, queued }: {
  messages: ChatMessage[]; gateway: Gateway; speechModel?: CatalogModel; speechRoute: SpeechRoute; scope?: string; pendingReply?: string;
  menuContainer: HTMLDivElement | null; latestReplySettled: boolean; queued: ReadonlySet<string>;
} & MessagePreferences) {
  const { t } = useAppTranslation();
  const speech = useMessageSpeech(gateway, speechModel, speechRoute, scope);
  const { attachments, replyAttachments } = useMemo(() => {
    const attachments = outputAttachmentsByReply(messages);
    const replyAttachments = new Map<string, readonly OutputAttachment[]>();
    let files: readonly OutputAttachment[] | undefined;
    // The native menu is on the last assistant message of a turn, but tool previews can be on earlier ones.
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role !== 'assistant') { files = undefined; continue; }
      files = attachments.get(message.id) ?? files;
      if (files) replyAttachments.set(message.id, files);
    }
    return { attachments, replyAttachments };
  }, [messages]);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [messages, showMessageTokens, showProviderLogo, showMetrics, showDecisions, latestReplySettled]);
  return <section ref={scroll} onScroll={() => {
    const node = scroll.current;
    if (node) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
  }} className="chat-transcript" aria-label={t('Conversation')} tabIndex={0}>
    <MessageClock><div className="chat-column">{messages.map((message, index) => <Message key={message.id} message={message}
      attachments={attachments.get(message.id)} replyAttachments={replyAttachments.get(message.id)} menuContainer={menuContainer}
      pendingReply={message.id === pendingReply} queued={queued.has(message.id)} speechState={speech.state?.id === message.id ? speech.state : undefined}
      foldTrailingActivity={message.role === 'assistant' && message.id !== pendingReply &&
        (index === messages.length - 1 ? latestReplySettled : messages[index + 1].role !== 'assistant')}
      onReadAloud={message.role === 'assistant' ? speech.toggle : undefined}
      showMessageTokens={showMessageTokens} showProviderLogo={showProviderLogo} showMetrics={showMetrics} showDecisions={showDecisions} />)}</div></MessageClock>
  </section>;
}

type RoutedConnection = Connection & { agentExecution?: AgentBackend };

const noGateway = createGateway(undefined, () => ({}));

// Hosts outside the Streaik build can use ChatApp without a build stamp.
declare const __STREAIK_BUILD_STAMP__: string | undefined;
const buildStamp = typeof __STREAIK_BUILD_STAMP__ === 'undefined' ? undefined : __STREAIK_BUILD_STAMP__;

export function ChatApp({ appName = 'Streaik', gateway, connection, agents, providerDefaults, children }: {
  appName?: string; gateway: Gateway; connection: Connection; agents?: AgentsConfig;
  children?: ReactNode;
  /** Picker defaults by type, using catalog provider IDs. Missing types enable all; empty lists enable none. */
  providerDefaults?: ProviderDefaults;
}) {
  const scope = connection.historyProfile ? JSON.stringify([gateway.historyScope, connection.historyProfile]) : undefined;
  const location = useLocation();
  const navigate = useNavigate();
  const cloudContent = connection.ready && scope ? connection.cloudContent : undefined;
  const canUseCloud = !!cloudContent;
  const [storageChoice, setStorageChoice] = useState<{ scope: string; mode: StorageMode }>();
  const defaultStorage = useMemo(() => canUseCloud && scope ? readStorageMode(scope) : 'local', [canUseCloud, scope]);
  const storageMode = canUseCloud && storageChoice?.scope === scope ? storageChoice?.mode ?? defaultStorage : defaultStorage;
  const cloud = storageMode === 'cloud' ? cloudContent : undefined;
  const contentStorage = useMemo(() => cloud ? createCloudContentStorage(cloud) : scope ? createLocalContentStorage(scope) : undefined, [cloud, scope]);
  function changeStorage(mode: StorageMode) {
    if (!scope || !canUseCloud || mode === storageMode || routeEditsLocked) return;
    saveStorageMode(scope, mode);
    setStorageChoice({ scope, mode });
    if (chatLocation(location.pathname).kind === 'conversation') void navigate('/', { replace: true });
  }
  const mcpSession = connection.mcpSession ?? (!connection.signIn || connection.ready);
  const vault = connection.credentialVault;
  const mcpServers = useMcpServers(scope, connection.mcp, mcpSession, vault);
  const [unlockRequested, setUnlockRequested] = useState(() => !!connection.promptVaultOnLoad && vault?.state === 'locked');
  if (vault?.state === 'locked') connection = { ...connection, vaultUnlock: { busy: vault.busy, open: () => setUnlockRequested(true) } };
  const apiKeySettings = vault ? <CredentialSettings key={scope} vault={vault} store={mcpServers} options={connection.mcp}
    providerSettings={connection.apiKeySettings} /> : connection.apiKeySettings;
  const settings = useRef<HTMLDialogElement>(null);
  const [settingsTab, setSettingsTab] = useState('general');
  function openSettings(tab: 'general' | 'api-keys' = 'general') {
    setSettingsTab(tab);
    settings.current?.showModal();
  }
  const [requestedRoute, setRoute] = useState<ChatRoute>({ mode: 'gateway', endpoint: '/api/chat' });
  const routeKey = scope && `streaik.routes.v1:${scope}`;
  const [storedRoutes, setStoredRoutes] = useState(() => ({ key: routeKey, disabled: loadDisabledRoutes(routeKey) }));
  const currentRoutes = storedRoutes.key === routeKey ? storedRoutes : { key: routeKey, disabled: loadDisabledRoutes(routeKey) };
  if (currentRoutes !== storedRoutes) setStoredRoutes(currentRoutes);
  const routeOptions: RouteOption[] = [];
  if (connection.direct) routeOptions.push({ id: 'direct' });
  if (gateway.hasEndpoint) routeOptions.push({ id: 'gateway', url: gateway.baseUrl, required: connection.gatewayRequired });
  const agentUrl = connection.agentBackendUrl ?? connection.agentBackend?.baseUrl;
  if (agentUrl) routeOptions.push({ id: 'agents', url: agentUrl });
  const routes = resolveRouteOptions(routeOptions, currentRoutes.disabled);
  const routeEnabled = (id: RouteKind) => routes.some(option => option.id === id && option.enabled);
  const enabledGateway = routeEnabled('gateway') ? gateway : noGateway;
  const routedConnection: RoutedConnection = { ...connection, direct: routeEnabled('direct') ? connection.direct : undefined,
    agentExecution: routeEnabled('agents') ? connection.agentBackend : undefined };
  const availableDirect = routedConnection.direct?.endpoints(!connection.ready);
  const directEndpoint = availableDirect?.[0] ?? routedConnection.direct?.endpoints(true)[0];
  const route: ChatRoute = requestedRoute.mode === 'direct' && availableDirect?.length && !availableDirect.includes(requestedRoute.endpoint)
    ? { mode: 'direct', endpoint: availableDirect[0] } : routeEnabled(requestedRoute.mode) ? requestedRoute : enabledGateway.hasEndpoint
    ? { mode: 'gateway', endpoint: '/api/chat' } : directEndpoint
      ? { mode: 'direct', endpoint: directEndpoint } : { mode: 'gateway', endpoint: '/api/chat' };
  const [routeEditsLocked, setRouteEditsLocked] = useState(false);
  function toggleRoute(id: RouteKind, enabled: boolean) {
    const option = routes.find(item => item.id === id);
    if (!option || option.locked || option.enabled === enabled || routeEditsLocked) return;
    // Persist effective enablement, including a route recovered after a configuration change.
    const disabled = [...currentRoutes.disabled.filter(kind => !routes.some(item => item.id === kind)),
      ...routes.filter(item => item.id === id ? !enabled : !item.enabled).map(item => item.id)];
    if (!enabled && requestedRoute.mode === id) {
      if (id === 'gateway' && directEndpoint) setRoute({ mode: 'direct', endpoint: directEndpoint });
      else setRoute({ mode: 'gateway', endpoint: '/api/chat' });
    }
    setStoredRoutes({ key: routeKey, disabled });
    if (routeKey) try { localStorage.setItem(routeKey, JSON.stringify(disabled)); } catch { /* Keep the session preference. */ }
  }
  const [profile, setProfile] = useState(() => ({ scope, preferences: loadChatPreferences(scope, mcpServers.records) }));
  const decisions = useDecisionRoute(scope);
  const images = useImageRoute(scope);
  const transcriptions = useTranscriptionRoute(scope);
  const speech = useSpeechRoute(scope);
  const models = useModels(route.mode === 'direct' ? routedConnection.direct : enabledGateway.hasEndpoint ? enabledGateway : undefined,
    connection.ready, connection.modelRevision ?? 0, scope);
  // Reload preferences on profile changes without remounting the user settings dialog.
  let preferences = profile.preferences;
  if (profile.scope !== scope) {
    preferences = loadChatPreferences(scope, mcpServers.records);
    setProfile({ scope, preferences });
  }
  function updatePreferences(next: ChatPreferences) {
    setProfile({ scope, preferences: next });
    saveChatPreferences(scope, next);
  }
  return <ThemeRoot><ChatBackgroundProvider>
    <AgentsProvider config={agents} scope={scope}>
      <ProviderFilters key={scope} scope={scope} defaults={providerDefaults}>
        <McpElicitationProvider key={JSON.stringify([scope, mcpSession])}>
          <HistoryChat key={JSON.stringify([scope, storageMode, cloud?.base.href, cloud && connection.modelRevision])}
            appName={appName} gateway={enabledGateway} connection={routedConnection} scope={scope} models={models} mcpServers={mcpServers} onRouteLock={setRouteEditsLocked}
            contentStorage={contentStorage} storageMode={storageMode}
            route={route} onRoute={setRoute} decisions={decisions} images={images} transcriptions={transcriptions} speech={speech} onSettings={openSettings}
            preferences={preferences} onPreferences={updatePreferences} />
        </McpElicitationProvider>
      </ProviderFilters>
      <SettingsDialog dialog={settings} selected={settingsTab} onSelect={setSettingsTab} apiKeySettings={apiKeySettings} accountSettings={connection.settings}
        preferences={preferences} onPreferences={updatePreferences}
        storage={canUseCloud ? { mode: storageMode, onChange: changeStorage } : undefined}
        routes={routes} onToggleRoute={toggleRoute} routeEditsLocked={routeEditsLocked || !!connection.gatewayRequired && !connection.ready} />
      {children}
      {vault?.state === 'locked' && unlockRequested && <VaultUnlockDialog busy={vault.busy} onUnlock={async (password, signal) => {
        const unlocked = await vault.unlock(password, signal);
        if (unlocked) setUnlockRequested(false);
        return unlocked;
      }} onDismiss={() => setUnlockRequested(false)} />}
    </AgentsProvider>
  </ChatBackgroundProvider></ThemeRoot>;
}

function HistoryChat({ appName, gateway, connection, scope, contentStorage, storageMode, models, route, onRoute, decisions, images, transcriptions, speech, onSettings, preferences, onPreferences, mcpServers, onRouteLock }: {
  appName: string; gateway: Gateway; connection: RoutedConnection; scope?: string; models: ReturnType<typeof useModels>; onSettings: (tab?: 'api-keys') => void;
  contentStorage?: ContentStorage; storageMode: StorageMode;
  mcpServers: McpServers;
  route: ChatRoute; onRoute: (route: ChatRoute) => void;
  onRouteLock: (locked: boolean) => void;
  decisions: ReturnType<typeof useDecisionRoute>;
  images: ImageRouteSetting;
  transcriptions: TranscriptionRouteSetting;
  speech: SpeechRouteSetting;
  preferences: ChatPreferences; onPreferences: (preferences: ChatPreferences) => void;
}) {
  const { t } = useAppTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const [initialLocation] = useState(location);
  const target = chatLocation(location.pathname);
  const linkedAgentKey = agentLaunchKey(target, location.search);
  const query = linkedAgentKey ? undefined : launchQuery(target, location.search);
  const launchKey = (location.state?.launchKey as string | undefined) ?? location.key;
  const claimedPrompts = useRef(new Set<string>());
  const launch: ModelLaunch | undefined = query && { ...query, key: launchKey, claimPrompt() {
    if (claimedPrompts.current.has(launchKey)) return false;
    claimedPrompts.current.add(launchKey);
    void navigate({ pathname: location.pathname, search: withoutLaunchPrompt(location.search), hash: location.hash },
      { replace: true, state: { ...location.state, launchKey, newChat: true } });
    return true;
  } };
  const rootModel = target.kind === 'home' ? query?.modelId : undefined;
  const directChat = route.mode === 'direct';
  const result = models.result;
  const rootPath = rootModel && result ? rootModelPath(result.catalog, rootModel, directChat) : undefined;
  const lookupInGateway = !!rootModel && !!result && !rootPath && directChat && gateway.historyScope !== 'direct';
  const launchGateway = useModels(gateway, connection.ready && lookupInGateway, connection.modelRevision ?? 0, scope).result;
  const destination = rootPath ?? (rootModel && launchGateway ? rootModelPath(launchGateway.catalog, rootModel) : undefined);
  const redirectLaunch = destination && destination !== '/' ? destination : undefined;
  const resolvingLaunch = !!rootModel && (!result || lookupInGateway && !launchGateway || !!redirectLaunch);
  useEffect(() => {
    if (redirectLaunch) void navigate({ pathname: redirectLaunch, search: location.search, hash: location.hash }, { replace: true });
  }, [redirectLaunch, location.search, location.hash, navigate]);

  const [nav, setNav] = useState(false);
  const agentsEnabled = !!useAgents();
  const localSkills = useLocalSkills(scope);
  const structures = useStructures(scope);
  const agentPlugins = useAgentPlugins(scope);
  const pluginCredentials = useRef<PluginCredentials>(new Map()).current;
  const remoteSkills = useRemoteSkills(gateway, connection.ready && gateway.historyScope !== 'direct', connection.modelRevision ?? 0);
  const view = target.kind === 'page' && (target.view !== 'agents' || agentsEnabled) ? target.view : 'chat';
  const videos = useVideoJobs(gateway, contentStorage?.videos, view === 'videos' && gateway.hasEndpoint);
  const conversations = contentStorage?.conversations;
  const cloud = storageMode === 'cloud';
  const [draft, setDraft] = useState(newConversation);
  const [draftLaunchKey, setDraftLaunchKey] = useState<string>();
  const startingLaunch = target.kind === 'home' && !!(linkedAgentKey || launch);
  if (startingLaunch && draftLaunchKey !== launchKey) {
    setDraftLaunchKey(launchKey);
    setDraft(newConversation());
  }
  const [retained, setRetained] = useState(draft);
  const [registry] = useState(() => new ConversationRuns());
  const runs = useSyncExternalStore(registry.subscribe, registry.snapshot);
  useEffect(() => () => registry.stopAll(), [registry]);
  useLayoutEffect(() => onRouteLock(runs.size > 0), [runs.size, onRouteLock]);
  const [history, setHistory] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(!!conversations);
  const [recentId, setRecentId] = useState<string>();
  const [savedIds, setSavedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [storageIssue, setStorageIssue] = useState('');
  const [importing, setImporting] = useState(false);
  const importPending = useRef(false);
  const [importResult, setImportResult] = useState<{ added: number; duplicate: number; invalid: number; failed: number }>();
  const [exportFailed, setExportFailed] = useState(false);
  // Transcript effects and pin clicks can both enqueue writes before React renders again.
  const latestHistory = useRef<Conversation[]>([]);
  const searchIndex = useRef<Promise<ReturnType<typeof createConversationSearch>>>(undefined);
  const searchHistoryActive = useRef(false);
  const writes = useRef(Promise.resolve());
  const changingSchedule = useRef(new Set<string>());
  const retryAfter = useRef(new Map<string, number>());
  const [wake, setWake] = useState(0);
  const schedules = useMemo(() => {
    const result = new Map<string, NonNullable<ReturnType<typeof occurrence>>>();
    for (const { id, metadata } of history) {
      const next = occurrence(metadata?.schedule, metadata?.scheduleLast);
      if (next) result.set(id, next);
    }
    return result;
  }, [history, wake, runs]);
  useEffect(() => {
    if (!schedules.size) return;
    const now = Date.now();
    let delay = 60000;
    for (const { at } of schedules.values()) if (at > now) delay = Math.min(delay, at - now);
    const check = () => setWake(tick => tick + 1);
    const timer = window.setTimeout(check, delay);
    window.addEventListener('pageshow', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pageshow', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [schedules]);
  const pendingNames = useRef(new Map<string, AbortController>());
  const deletedIds = useRef(new Set<string>());
  const getSearchIndex = useCallback(() => {
    // HistoryChat is keyed by scope; neither stored history nor the index is shared with another profile.
    return searchIndex.current ??= import('./conversationSearch').then(({ createConversationSearch }) => createConversationSearch())
      .catch(error => { searchIndex.current = undefined; throw error; });
  }, []);
  const searchHistory = useCallback<SearchHistory>(async term => {
    searchHistoryActive.current = true;
    return (await getSearchIndex()).search(latestHistory.current, term);
  }, [getSearchIndex]);
  const searchConversationText = useCallback<SearchConversationText>(async (query, limit) => {
    return (await getSearchIndex()).searchText(latestHistory.current, query, limit);
  }, [getSearchIndex]);

  const resumeId = target.kind === 'home' && !startingLaunch && location === initialLocation && location.state?.newChat !== true ? recentId : undefined;
  const requestedId = target.kind === 'conversation' ? target.id : resumeId;
  const requested = requestedId ? history.find(item => item.id === requestedId) : undefined;
  const selected = view === 'chat' ? requested ?? draft : retained;
  // Preserve the session snapshot across catalog pages and when a draft's URL is promoted.
  const active = selected.id === retained.id ? retained : selected;
  if (active !== retained) setRetained(active);
  if (requested && target.kind === 'conversation' && requested.id === draft.id) setDraft(newConversation());
  const homeId = target.kind === 'home' && !loading ? requested?.id ?? (savedIds.has(draft.id) ? draft.id : undefined) : undefined;
  useEffect(() => {
    if (homeId && !redirectLaunch) {
      const search = claimedPrompts.current.has(launchKey) ? withoutLaunchPrompt(location.search) : location.search;
      void navigate({ pathname: conversationPath(homeId), search, hash: location.hash }, { replace: true });
    }
  }, [homeId, redirectLaunch, launchKey, location.search, location.hash, navigate]);

  useEffect(() => {
    const pending = pendingNames.current;
    return () => {
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    };
  }, [gateway, connection.ready, connection.modelRevision]);

  function updateHistory(records: Conversation[]) {
    latestHistory.current = records;
    setHistory(records);
    // Search is derived data. A background index failure must not affect the chat or its persistence.
    if (searchHistoryActive.current) void searchIndex.current?.then(index => index.sync(latestHistory.current)).catch(() => {});
  }

  useEffect(() => {
    if (!conversations) return;
    let live = true;
    const controller = new AbortController();
    void conversations.list(controller.signal).then((records) => {
      if (!live) return;
      records.sort(newestFirst);
      updateHistory(records);
      setRecentId(records[0]?.id);
    }).catch((error: unknown) => {
      if (live) setStorageIssue(contentStorageMessage(error, cloud ? 'Could not open cloud chat history.' : 'Could not open local chat history.'));
    })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; controller.abort(); };
  }, [conversations, cloud]);

  function save(conversation: Conversation) {
    if (conversations) writes.current = writes.current.then(async () => {
      await conversations.save(conversation);
      if (latestHistory.current.some(item => item.id === conversation.id)) {
        setSavedIds(ids => ids.has(conversation.id) ? ids : new Set(ids).add(conversation.id));
      }
    }).catch((error: unknown) => setStorageIssue(contentStorageMessage(error, cloud
      ? 'Could not save this conversation to cloud storage.' : 'Could not save this conversation to this browser.')));
  }

  async function changeSchedule(next: Conversation, expected?: Conversation) {
    if (!conversations || changingSchedule.current.has(next.id)) throw new Error('Could not save schedule.');
    changingSchedule.current.add(next.id);
    const write = writes.current.then(async () => {
      if (latestHistory.current.find(item => item.id === next.id) !== expected) throw new Error('Conversation changed.');
      if (expected) await conversations.updateSchedule(expected, next);
      else if (!await conversations.add(next)) throw new Error('Conversation already exists.');
      retryAfter.current.delete(next.id);
      updateHistory([next, ...latestHistory.current.filter(item => item.id !== next.id)].sort(newestFirst));
    }).finally(() => changingSchedule.current.delete(next.id));
    writes.current = write.catch(error => {
      retryAfter.current.set(next.id, Date.now() + 60000);
      setStorageIssue(contentStorageMessage(error, 'Could not save schedule.'));
    });
    await write;
  }

  function persist(conversation: Conversation, nameRequest?: TextAppRequest) {
    // A closing stream may still call onFinish after this conversation was deleted.
    if (deletedIds.current.has(conversation.id)) return;
    const records = latestHistory.current;
    const previous = records.find((item) => item.id === conversation.id);
    const merged = { ...conversation, metadata: { ...conversation.metadata,
      schedule: previous?.metadata?.schedule, scheduleLast: previous?.metadata?.scheduleLast,
      scheduleRoute: previous?.metadata?.scheduleRoute,
      name: previous?.metadata?.name ?? conversation.metadata?.name, pinned: previous?.metadata?.pinned } };
    updateHistory([merged, ...records.filter((item) => item.id !== merged.id)]);
    save(merged);

    if (previous || !nameRequest || merged.metadata.name) return;
    const text = conversationOpeningText(merged);
    if (!text) return;
    const { id } = merged;
    const controller = new AbortController();
    pendingNames.current.set(id, controller);
    void runTextAppAgent(conversationNameRoleId, nameRequest, text, controller.signal).then(name => {
      if (pendingNames.current.get(id) !== controller) return;
      pendingNames.current.delete(id);
      if (!name || controller.signal.aborted) return;
      // Merge into the latest record, not the transcript that started the request.
      const records = latestHistory.current;
      const current = records.find(item => item.id === id);
      if (!current || current.metadata?.name) return;
      const renamed = { ...current, metadata: { ...current.metadata, name } };
      updateHistory(records.map(item => item.id === id ? renamed : item));
      save(renamed);
    });
  }

  function togglePin(id: string) {
    if (changingSchedule.current.has(id)) return;
    const records = latestHistory.current;
    const record = records.find((item) => item.id === id);
    if (!record) return;
    const updated = { ...record, metadata: { ...record.metadata, pinned: record.metadata?.pinned !== true } };
    updateHistory(records.map((item) => item.id === id ? updated : item));
    save(updated);
  }

  function exportChat(id: string) {
    const record = latestHistory.current.find(item => item.id === id);
    if (!record) return;
    try {
      downloadConversation(record);
      setExportFailed(false);
    } catch { setExportFailed(true); }
  }

  async function importChats(files: File[]) {
    if (!conversations || importPending.current || !files.length) return;
    importPending.current = true;
    setImporting(true);
    const result = { added: 0, duplicate: 0, invalid: 0, failed: 0 };
    try {
      for (const file of files) {
        let record: Conversation;
        try {
          if (!file.name.toLowerCase().endsWith('.json')) { result.invalid++; continue; }
          record = parseConversation(await file.text());
          // A portable transcript is not authorization for unattended requests.
          delete record.metadata?.schedule;
          delete record.metadata?.scheduleLast;
          delete record.metadata?.scheduleRoute;
        } catch { result.invalid++; continue; }

        const write = writes.current.then(async () => {
          if (record.id === draft.id || latestHistory.current.some(item => item.id === record.id)) return false;
          if (!await conversations.add(record)) return false;
          deletedIds.current.delete(record.id);
          updateHistory([record, ...latestHistory.current].sort(newestFirst));
          return true;
        });
        writes.current = write.then(() => {}, () => {});
        try {
          if (await write) result.added++;
          else result.duplicate++;
        } catch { result.failed++; }
      }
    } finally {
      setImportResult(result);
      importPending.current = false;
      setImporting(false);
    }
  }

  async function remove(id: string) {
    if (registry.snapshot().has(id) || changingSchedule.current.has(id)) throw new Error('Stop this conversation before deleting it.');
    registry.forget(id);
    const record = latestHistory.current.find(item => item.id === id);
    if (!record) throw new Error('Conversation not found.');
    deletedIds.current.add(id);
    pendingNames.current.get(id)?.abort();
    pendingNames.current.delete(id);
    updateHistory(latestHistory.current.filter((item) => item.id !== id));
    if (view === 'chat' && active.id === id) startDraft(true);
    else if (retained.id === id) setRetained(draft);
    if (recentId === id) setRecentId(undefined);
    setSavedIds(ids => {
      if (!ids.has(id)) return ids;
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
    if (conversations) {
      const removed = writes.current.then(() => conversations.remove(id));
      writes.current = removed.catch(() => {});
      try { await removed; }
      catch (error) {
        deletedIds.current.delete(id);
        updateHistory([...latestHistory.current, record].sort(newestFirst));
        const message = contentStorageMessage(error, cloud ? 'Could not delete this conversation from cloud storage.' : 'Could not delete this conversation from this browser.');
        setStorageIssue(message);
        throw new Error(message);
      }
    }
  }

  function startDraft(replace = false) {
    setDraft(newConversation());
    void navigate('/', { replace: replace || target.kind === 'home', state: { newChat: true } });
  }

  if (loading) return <p className="chat-start" role="status">{t('Loading chat history…')}</p>;
  const locationIssue = target.kind === 'conversation' && !requested && !(cloud && storageIssue) ? (cloud
    ? 'This conversation is not available in cloud storage for this account.' : 'This conversation is not available in this browser or profile.')
    : target.kind === 'unavailable' || target.kind === 'page' && view === 'chat' ? 'This page is not available.' : undefined;
  const transferNotice = [exportFailed && t('Could not export this conversation.'), ...(importing ? [t('Importing conversations…')] : [
    importResult?.added && t('Conversations imported: {{count}}.', { count: importResult.added }),
    importResult?.duplicate && t('Duplicates skipped: {{count}}.', { count: importResult.duplicate }),
    importResult?.invalid && t('Invalid conversation files: {{count}}.', { count: importResult.invalid }),
    importResult?.failed && t('Conversations that could not be saved: {{count}}.', { count: importResult.failed }),
  ])].filter(Boolean).join(' ');
  const controllers = [...runs.values()].map(run => run.runtime.conversation);
  if (!runs.has(active.id)) controllers.push(active);
  const due = (id: string) => connection.ready && (schedules.get(id)?.at ?? Infinity) <= Date.now() &&
    !runs.has(id) && !changingSchedule.current.has(id) && (retryAfter.current.get(id) ?? 0) <= Date.now();
  for (const item of history) if (item.id !== active.id && due(item.id)) controllers.push(item);
  return <FileLibraryProvider key={scope} scope={scope} history={history}>{controllers.map(conversation => {
    const selected = conversation.id === active.id;
    const run = runs.get(conversation.id);
    const record = schedules.has(conversation.id) ? history.find(item => item.id === conversation.id) : undefined;
    const savedRoute = record?.metadata?.scheduleRoute;
    return <ConversationController key={conversation.id} selected={selected} registry={registry} runs={runs}
      scheduling={{ record, next: schedules.get(conversation.id), due: due(conversation.id), change: changeSchedule }}
      appName={appName} gateway={gateway} connection={connection} conversation={conversation} history={history}
      searchHistory={searchHistory} searchConversationText={scope ? searchConversationText : undefined} storageIssue={storageIssue} locationIssue={selected ? locationIssue : undefined}
      launch={selected ? launch : undefined} linkedAgentKey={savedRoute?.agent ?? (selected ? linkedAgentKey : undefined)} resolvingLaunch={selected && resolvingLaunch}
      nav={nav} view={selected ? view : 'chat'} onView={(next) => {
        if (next !== 'chat' && next !== view) void navigate(pagePaths[next]);
        if (window.matchMedia('(max-width: 42rem)').matches) setNav(false);
      }} toggleNav={() => setNav((open) => !open)} onPersist={persist}
      onNew={() => startDraft()}
      onSwitch={(item) => {
        if (target.kind !== 'conversation' || target.id !== item.id) void navigate(conversationPath(item.id));
        if (window.matchMedia('(max-width: 42rem)').matches) setNav(false);
      }} onPin={togglePin} onDelete={id => { void remove(id).catch(() => {}); }} deleteLocalConversation={scope ? remove : undefined}
      transfer={{ onExport: exportChat, onImport: scope ? files => { void importChats(files); } : undefined, importing, notice: transferNotice }}
      models={models} route={run?.route ?? savedRoute ?? route} onRoute={onRoute} decisions={decisions} images={images} videos={videos} transcriptions={transcriptions} speech={speech} scope={scope} onSettings={onSettings}
      contentStorage={contentStorage} storageMode={storageMode}
      preferences={run?.preferences ?? preferences} onPreferences={onPreferences}
      localSkills={localSkills} structures={structures} agentPlugins={agentPlugins} pluginCredentials={pluginCredentials} remoteSkills={remoteSkills} mcpServers={mcpServers}
      readHistory={scope ? () => latestHistory.current : undefined} />;
  })}</FileLibraryProvider>;
}

type HostedTurn = { endpoint: GatewayChatEndpoint; selection: HostedAgentSelection; key?: string };
const hostedNativeToolScope = ({ endpoint, key, selection }: HostedTurn) =>
  endpoint !== '/api/chat' && !selection.workflow && key ? JSON.stringify([endpoint, key]) : undefined;
type VoiceRun = { controller: AbortController; session?: VoiceSession };
type ChatVoiceRun = { controller: AbortController; finish?: AbortController; output?: ReturnType<typeof createChatVoiceOutput>; queue: string[];
  hearing: boolean; setMuted?: (muted: boolean) => void; reply?: { userId: string; settled: boolean; silent: boolean; interrupted?: boolean } };
type TurnDecision = { choice: ModelDecision; settings?: ReadonlyMap<string, ProviderChatSettings>; agent?: { context: DecisionAgentContext;
  settings: ReadonlyMap<string, ProviderChatSettings | undefined> } };
type AgentSelectionDecision = { choice: ModelDecision; names: ReadonlyMap<string, string>;
  prepare: (key: string, signal?: AbortSignal) => Promise<object> };
type AgentSelectionPreparation = { key: string; complete: (body: object | Error) => void };
type HostedChatSkills = NonNullable<ReturnType<typeof hostedChatSkills>>;
type HostedChatPlugins = NonNullable<ReturnType<typeof hostedPluginSelection>>;
type Turn = { model: string; route: ChatRoute; tools: ChatTool[]; context?: RequestContext; hosted?: HostedTurn;
  agentChecks?: AgentChecks;
  requestTools: ChatRequestTool[]; apiProgram?: boolean; asyncTools?: ClientAsyncTools; asyncModel?: string;
  voiceMessage?: string; liveClient?: { id: string; lastId?: string; finished: boolean };
  catalog: readonly CatalogModel[]; skills: readonly LocalSkill[]; skillArchives?: TurnSkillArchives; skillDiscovery?: TurnSkillDiscovery;
  hostedSkills?: HostedChatSkills;
  hostedPlugins?: HostedChatPlugins;
  hostedMcp: HostedMcpTool[];
  extractAttachments?: ReturnType<typeof extractionTurn>;
  pluginMcpHeaders: ReadonlyMap<string, { endpoint: string; descriptorHeaders: () => Headers }>;
  agentMcpCredentials: Readonly<Record<string, boolean>>;
  nativeApprovalSubmitting?: boolean;
  programContinuations?: number;
  providerSettings?: ProviderChatSettings; reasoning?: ChatReasoning; toolSearchAgent?: SearchAgent; resourceSearchAgent?: SearchAgent;
  structure?: StructureFormat;
  resourceServers: ReadonlyMap<string, string>;
  resourceReplay: { ids: string[]; names: string[] };
  toolPolicy: ChatToolPolicy; toolChoice?: ChatToolChoice; toolProgress: ToolProgress; resolved: Set<string>; memoryCalls?: Set<string> };
const isApiChat = (route: ChatRoute | undefined) => !route || (route.mode === 'gateway' && route.endpoint === '/api/chat');
const isApiChatTurn = (turn: Turn) => turn.hosted ? turn.hosted.endpoint === '/api/chat' : isApiChat(turn.route);
const isResponsesTurn = (turn: Turn) => turn.hosted ? turn.hosted.endpoint === '/v1/responses'
  : turn.route.endpoint === '/v1/responses';
const isConvertedMcpReview = (part: Invocation) => part.providerExecuted === true && toolPartName(part) === 'streaik_mcp_result_review';
const isProviderMcpApproval = (part: Invocation) => part.providerExecuted === true && toolPartName(part) === 'streaik_mcp_execution_approval';
const isHostedMcpApproval = (part: Invocation) => part.providerExecuted === true && toolPartName(part) === 'streaik_hosted_mcp_approval';
const isHostedMcpResult = (part: Invocation) => part.providerExecuted === true && toolPartName(part) === 'streaik_hosted_mcp_result';
const isNativeMcpApproval = (part: Invocation) => part.providerExecuted === true && !!part.approval
  && (isProviderMcpApproval(part) || toolPartName(part)?.startsWith('mcp.'));
const isOneShotMcpApproval = (part: Invocation) => !!part.approval && (isNativeMcpApproval(part) || isHostedMcpApproval(part));
const mcpOutcomeUnknown = 'The MCP tool may have run, but no result was received. Check the MCP server before trying again.';
const asyncClientTool = (tool: ChatTool) => tool.definition.name !== clientToolSearchName && !isCanvasTool(tool.definition.name) && !isMemoryTool(tool.definition.name);

function mcpReviewOutput(part: Invocation): { output: unknown } | undefined {
  const descriptor = part.approval?.descriptor;
  if (descriptor && typeof descriptor === 'object' && 'output' in descriptor) return { output: descriptor.output };
  if (part.toolMetadata && 'mcpReviewOutput' in part.toolMetadata) return { output: part.toolMetadata.mcpReviewOutput };
}

async function recordNativeMcpSubmission(conversationId: string, ids: string[]) {
  const key = `streaik-mcp-submitted:${conversationId}`;
  const record = () => {
    let stored: string[];
    try {
      stored = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (ids.some(id => stored.includes(id))) throw new GatewayError('This MCP approval was already submitted.');
      localStorage.setItem(key, JSON.stringify([...stored, ...ids]));
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError('The MCP approval could not be saved. The tool was not run by this request.');
    }
  };
  if (navigator.locks) await navigator.locks.request(key, record);
  else record();
}

// One headless controller per live conversation, plus the selected idle draft.
// The view can unmount independently of transport, tools and persistence.
function ConversationController({ appName, gateway, connection, conversation, history, searchHistory, searchConversationText, storageIssue, locationIssue, launch, linkedAgentKey, resolvingLaunch, nav, view, onView, toggleNav, onPersist, onNew, onSwitch, onPin, onDelete, deleteLocalConversation, transfer, models, route, onRoute, decisions, images, videos, transcriptions, speech, scope, contentStorage, storageMode, onSettings, preferences, onPreferences, localSkills, structures, agentPlugins, pluginCredentials, remoteSkills, mcpServers, readHistory, selected: attached, runs, registry, scheduling }: {
  scheduling: { record?: Conversation; next: ReturnType<typeof occurrence>; due: boolean; change: (next: Conversation, expected?: Conversation) => Promise<void> };
  appName: string; gateway: Gateway; connection: RoutedConnection; conversation: Conversation; history: Conversation[]; storageIssue: string;
  searchHistory: SearchHistory;
  searchConversationText?: SearchConversationText;
  locationIssue?: string;
  launch?: ModelLaunch;
  linkedAgentKey?: string;
  resolvingLaunch: boolean;
  nav: boolean; toggleNav: () => void; onPersist: (conversation: Conversation, nameRequest?: TextAppRequest) => void; onNew: () => void;
  view: ChatView; onView: (view: ChatView) => void;
  onSwitch: (conversation: Conversation) => void; onPin: (id: string) => void; onDelete: (id: string) => void;
  transfer: ConversationTransferActions;
  models: ReturnType<typeof useModels>; onSettings: (tab?: 'api-keys') => void;
  route: ChatRoute; onRoute: (route: ChatRoute) => void;
  selected: boolean; registry: ConversationRuns; runs: ReturnType<ConversationRuns['snapshot']>;
  decisions: ReturnType<typeof useDecisionRoute>;
  images: ImageRouteSetting;
  videos: ReturnType<typeof useVideoJobs>;
  transcriptions: TranscriptionRouteSetting;
  speech: SpeechRouteSetting;
  scope?: string;
  contentStorage?: ContentStorage; storageMode: StorageMode;
  preferences: ChatPreferences; onPreferences: (preferences: ChatPreferences) => void;
  localSkills: LocalSkills;
  structures: Structures;
  agentPlugins: AgentPlugins;
  pluginCredentials: PluginCredentials;
  remoteSkills: RemoteSkills;
  mcpServers: McpServers;
  readHistory?: () => readonly Conversation[];
  deleteLocalConversation?: (id: string) => Promise<void>;
}) {
  const { t, i18n } = useAppTranslation();
  const fileLibrary = useFileLibrary();
  const libraryFiles = useLibraryFiles(preferences.plugins.includes(skillEditorPluginId) ? fileLibrary : undefined);
  const darkMode = useColorScheme() === 'dark';
  const themeName = useThemeName();
  const sharedTheme = preferences.shareTheme ? themeName : undefined;
  const { shareSystemContext, shareUserContext } = preferences;
  const agents = useAgents();
  const defaultChatAgent = assignedAgent(agents, 'chat');
  const [useAgentMode, setAgentMode] = useState(!!linkedAgentKey);
  const agentModeEnabled = !!(agents || connection.agentBackend);
  const agentMode = useAgentMode && agentModeEnabled;
  const chatActive = view === 'chat' || runs.has(conversation.id) || scheduling.due;
  const [schedule, setSchedule] = useState<Schedule>();
  const [cancelling, setCancelling] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const chatLaunch = view === 'chat' ? launch : undefined;
  const [linkedDraft, setLinkedDraft] = useState<string>();
  const [pendingModel, setPendingModel] = useState<string>();
  const [deciding, setDeciding] = useState<'agent' | 'model' | 'route'>();
  const [workflow, setWorkflow] = useState<AgentWorkflowPreference>('none');
  const [workflowLead, setWorkflowLead] = useState<string>();
  const [winnerKey, setWinnerKey] = useState<string>();
  const [agentSelectionPreparation, setAgentSelectionPreparation] = useState<AgentSelectionPreparation>();
  const [turn, setTurn] = useState<Turn>();
  const [hostedContexts, setHostedContexts] = useState<HostedMcpContext[]>([]);
  const mcpRequest = useRef(0);
  const asyncRun = turn?.asyncTools;
  useEffect(() => () => { asyncRun?.controller.abort(); }, [asyncRun]);
  const voiceRun = useRef<VoiceRun | undefined>(undefined);
  const chatVoiceRun = useRef<ChatVoiceRun | undefined>(undefined);
  const drainingVoice = useRef(new Set<ChatVoiceRun>());
  useEffect(() => {
    const pending = drainingVoice.current;
    return () => { for (const run of pending) run.controller.abort(); pending.clear(); };
  }, [conversation.id]);
  const [voicePhase, setVoicePhase] = useState<'connecting' | 'active' | 'closing'>();
  const worldRun = useRef<WorldRun | undefined>(undefined);
  const [worldPhase, setWorldPhase] = useState<'connecting' | 'active' | 'closing'>();
  const [worldDetail, setWorldDetail] = useState<{ id: string; message: string }>();
  useEffect(() => {
    const hide = () => { void worldRun.current?.stop('interrupted'); };
    const blur = () => worldRun.current?.release();
    window.addEventListener('pagehide', hide);
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('pagehide', hide); window.removeEventListener('blur', blur); hide(); };
  }, []);
  const [voiceNotice, setVoiceNotice] = useState('');
  const [voicePreview, setVoicePreview] = useState('');
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [translationLanguages, setTranslationLanguages] = useState({ source: 'en', target: 'es' });
  const [, updateVoiceQueue] = useState(0);
  useEffect(() => () => {
    const run = voiceRun.current;
    voiceRun.current = undefined;
    run?.controller.abort();
    const chat = chatVoiceRun.current;
    chatVoiceRun.current = undefined;
    chat?.controller.abort();
    chat?.output?.close();
  }, []);
  const chatSettings = useRef<HTMLDialogElement>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [menuContainer, setMenuContainer] = useState<HTMLDivElement | null>(null);
  const [catalogToolbar, setCatalogToolbar] = useState<HTMLDivElement | null>(null);
  const [mediaToolbar, setMediaToolbar] = useState<HTMLDivElement | null>(null);
  const saved = useRef(conversation.messages);
  const nameRequest = useRef<TextAppRequest>(undefined);
  const direct = connection.direct;
  const hasGateway = gateway.historyScope !== 'direct';
  const directEndpoints = direct?.endpoints(!connection.ready);
  const revision = connection.modelRevision ?? 0;
  // Agents, media, and the signed-in skill picker use the gateway catalog even when chat is routed directly.
  const mediaView = view === 'images' || view === 'videos' || view === 'transcriptions' || view === 'speech';
  const dictateChat = preferences.dictate && view === 'chat' && !locationIssue;
  const dictateView = dictateChat || preferences.dictate && (view === 'images' || view === 'videos' || view === 'speech');
  const transcriptionAgent = assignedAgent(agents, 'transcription');
  const speechAgent = assignedAgent(agents, 'speech');
  const transcriptionModelIds = dictateView ? defaultAgentModelIds(transcriptionAgent) : [];
  const speechModelIds = defaultAgentModelIds(speechAgent);
  const fetchGatewayModels = route.mode === 'direct' && hasGateway && (view === 'agents' ||
    view === 'skills' && !connection.skillUploadProviderIds || mediaView || transcriptionModelIds.length > 0 || view === 'chat' && !locationIssue &&
      (agentMode || speechModelIds.length > 0 || !!defaultChatAgent?.transcription || !!transcriptionAgent));
  const gatewayModels = useModels(gateway, connection.ready && fetchGatewayModels, connection.modelRevision ?? 0, scope);
  const selectorAgent = assignedAgent(agents, selectAgentRoleId);
  const agentSelectionModel = selectAgentDecisionModel(selectorAgent, (route.mode === 'direct' ? gatewayModels.result : models.result)?.catalog ?? []);
  const canDecideAgent = !!agentSelectionModel && decisions.selected !== 'off' && hasGateway;
  const agentChat = useAgentChat({ active: agentMode && chatActive, discover: chatActive || view === 'agents', browse: view === 'agents',
    backend: connection.agentBackend, executionEnabled: !!connection.agentExecution, providerIds: connection.agentProviderIds, ready: connection.ready,
    scope, revision, entries: agents?.entries ?? [], gateway: hasGateway, direct: directEndpoints ?? [], supportsDirect: direct?.supports, linkedAgentKey,
    deciding: canDecideAgent, workflow: workflow !== 'none', winner: winnerKey });
  const agentRoute = agentMode ? agentChat.route : undefined;
  const hostedRoute = agentRoute?.mode === 'agents' ? agentRoute : undefined;
  const activeWorkflow = hostedRoute && workflow !== 'none' ? workflow : undefined;
  const runRoute = agentRoute && agentRoute.mode !== 'agents' ? agentRoute : route;
  const chatAgent = agentMode ? agentChat.definition : defaultChatAgent;
  const fallbackSource = runRoute.mode !== route.mode ? runRoute.mode === 'direct' ? direct : gateway : undefined;
  const fallbackModels = useModels(fallbackSource, connection.ready && agentMode && !hostedRoute, revision, scope);
  // Execution decisions are input for one request; completed receipts are the replayable history.
  const sentNativeApprovals = useRef(new Set<string>());
  const [queue, setQueue] = useState<ChatMessage[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  const [queueNotice, setQueueNotice] = useState('');
  const [steered, setSteered] = useState<ChatMessage[]>([]);
  const [cancelPending, setCancelPending] = useState(false);
  const [retryWait, setRetryWait] = useState<429 | 503>();
  const steering = useRef<{ controller: AbortController; done: Promise<void> }>(null);
  const steeringRetry = useRef<number | undefined>(undefined);
  const dispatching = useRef(false);
  const [, wakeQueue] = useState(0);
  useEffect(() => () => {
    steering.current?.controller.abort();
    window.clearTimeout(steeringRetry.current);
  }, []);
  const latestMcpServers = useRef(mcpServers);
  useLayoutEffect(() => { latestMcpServers.current = mcpServers; }, [mcpServers]);
  const transport = useMemo<ReturnType<Gateway['chatTransport']>>(() => {
    const apiChat = gateway.chatTransport(undefined, setRetryWait);
    return {
      async sendMessages(request) {
        const epoch = ++mcpRequest.current;
        setHostedContexts([]);
        const observeMcp = (value: unknown) => {
          const snapshot = hostedMcpContext(value);
          if (!snapshot || request.abortSignal?.aborted || mcpRequest.current !== epoch) return;
          setHostedContexts(current => [...current.filter(previous => previous.location !== snapshot.location), snapshot]);
        };
        request = { ...request, messages: withoutWorldActivities(request.messages.filter(message => message.parts.length || !hasRealtimeUsage(message))) };
        const last = request.messages.at(-1);
        const previous = request.trigger === 'submit-message' && last?.role === 'assistant' ? last : undefined;
        const usedIds = new Set(request.messages.map(message => message.id));
        request = { ...request, messages: withoutEditorMarkdown(withoutDecisionActivity(request.messages)).map(message => {
          if (!message.metadata || !('structuredOutput' in message.metadata || 'evaluations' in message.metadata)) return message;
          const { structuredOutput: _displayOnly, evaluations: _testResults, ...metadata } = message.metadata;
          return { ...message, metadata };
        }) };
        const agentSelection = (request.body as { agentSelection?: AgentSelectionDecision } | undefined)?.agentSelection;
        let activity: ReturnType<typeof decisionActivity> | undefined;
        if (agentSelection) {
          const { endpoint, ...choice } = agentSelection.choice;
          setDeciding('agent');
          try {
            const { choice: key, ...scores } = await gateway.decideChoiceResult(endpoint,
              { ...choice, input: chatDecisionInput(request.messages) }, request.abortSignal);
            request.abortSignal?.throwIfAborted();
            const name = agentSelection.names.get(key);
            if (name === undefined) throw new GatewayError('Decisions did not return one of the selected agents.');
            activity = decisionActivity(agentSelection.choice, undefined, { selectedAgent: name, ...scores }, 'agent');
            request = { ...request, body: await agentSelection.prepare(key, request.abortSignal) };
          } catch (error) {
            request.abortSignal?.throwIfAborted();
            if (error instanceof Error && error.name === 'AbortError') throw error;
            return withDecisionActivity({ error }, activity ?? decisionActivity(agentSelection.choice, undefined, undefined, 'agent'));
          } finally { setDeciding(undefined); }
        }
        const { route: initialRoute, decision, routeDecision, hostedModelSelection, context, resourceReplay, skillDiscoveryCalls, skillContinuation, memoryCalls, providerSettings: initialSettings, clientToolSearch, hosted, loadHostedSkills, loadHostedPlugins, extractAttachments, ...body } = (request.body ?? {}) as {
          extractAttachments?: Turn['extractAttachments'];
          model?: string; route?: ChatRoute; decision?: TurnDecision; routeDecision?: ModelRouter; context?: RequestContext; tools?: ChatRequestTool[];
          hostedModelSelection?: HostedModelSelection;
          providerSettings?: ProviderChatSettings; hosted?: HostedTurn; reasoning?: ChatReasoning; structure?: StructureFormat; toolChoice?: ChatToolChoice;
          clientToolSearch?: boolean; loadHostedSkills?: HostedChatSkills['load']; hostedMcp?: HostedMcpTool[]; clientAsync?: boolean;
          loadHostedPlugins?: HostedChatPlugins['load'];
          agentMcpCredentials?: Turn['agentMcpCredentials'];
          pluginMcpHeaders?: Turn['pluginMcpHeaders'];
          resourceReplay?: Turn['resourceReplay']; skillDiscoveryCalls?: ReadonlySet<string>; skillContinuation?: { messageId: string; callIds: string[] };
          memoryCalls?: ReadonlySet<string>;
        };
        let route = initialRoute;
        let model = body.model;
        let providerSettings = initialSettings;
        async function selectModel(decision: TurnDecision) {
          const { endpoint, ...choice } = decision.choice;
          const input = chatDecisionInput(request.messages, decision.agent?.context);
          setDeciding('model');
          try {
            let result: DecisionChoiceResult | undefined;
            try {
              result = await gateway.decideChoiceResult(endpoint, { ...choice, input }, request.abortSignal);
            } catch (error) {
              request.abortSignal?.throwIfAborted();
              if (error instanceof Error && error.name === 'AbortError') throw error;
              // Browser agents can still answer with their first candidate when model selection fails.
              if (!decision.agent) return withDecisionActivity({ error }, decisionActivity(decision.choice, undefined));
            }
            request.abortSignal?.throwIfAborted();
            const { choice: winner, ...scores } = result ?? {};
            if (winner) {
              model = winner;
              if (decision.agent) providerSettings = decision.agent.settings.get(winner);
              else if (decision.settings) providerSettings = decision.settings.get(winner);
              setTurn(current => current && { ...current, model: winner, providerSettings });
            }
            activity = [...activity ?? [], ...decisionActivity(decision.choice, decision.agent?.context,
              winner ? { selectedModel: winner, ...scores } : { selectedModel: model, fallback: true })];
            setPendingModel(model);
          } finally { setDeciding(undefined); }
        }

        // Decide before building protocol-specific history and before acquiring tool credentials.
        // A continuation keeps the protocol that supplied its tool calls and approvals.
        const chooseRoute = routeDecision && initialRoute?.mode === 'gateway' && !hosted && !hostedModelSelection && !previous;
        if (chooseRoute) {
          if (decision) {
            const failure = await selectModel(decision);
            if (failure) return failure;
          }
          if (model) {
            setDeciding('route');
            try {
              const { decision: routeChoice, ...result } = await decideGatewayChatRoute(gateway, routeDecision, initialRoute.endpoint, model, request.messages, {
                tools: body.toolChoice === 'none' ? undefined : body.tools, hostedMcp: body.hostedMcp, providerSettings, clientToolSearch,
              }, request.abortSignal);
              if (routeChoice) activity = [...activity ?? [], ...routeDecisionActivity(routeChoice, result)];
              if (result.selectedRoute !== initialRoute.endpoint) {
                const chosen = { mode: 'gateway', endpoint: result.selectedRoute } as const;
                route = chosen;
                setTurn(current => current && { ...current, route: chosen });
              }
            } finally { setDeciding(undefined); }
          }
        }
        const endpoint = hosted?.endpoint ?? route?.endpoint;
        const apiRoute = hosted ? endpoint === '/api/chat' : isApiChat(route);
        if (endpoint === '/v1/responses' || apiRoute) {
          const active: string[] = [];
          request = { ...request, messages: request.messages.map(message => ({ ...message, parts: message.parts.filter(part => {
            if (!('toolCallId' in part) || !isOneShotMcpApproval(part)) return true;
            if (hosted?.selection.workflow || (isHostedMcpApproval(part) && (!apiRoute || part.toolMetadata?.streaikAgent !== hosted?.selection.id))) return false;
            if (message.id !== previous?.id || part.state !== 'approval-responded' || sentNativeApprovals.current.has(part.approval.id)) return false;
            sentNativeApprovals.current.add(part.approval.id);
            active.push(part.approval.id);
            return true;
          }) })) };
          if (active.length) await recordNativeMcpSubmission(request.chatId, active);
          else if (previous?.parts.some(part => 'toolCallId' in part && isOneShotMcpApproval(part) && part.state === 'approval-responded') &&
            !request.messages.at(-1)?.parts.some(part => 'toolCallId' in part && !part.providerExecuted && toolComplete(part))) {
            throw new GatewayError('This MCP approval was already submitted.');
          }
        } else request = { ...request, messages: request.messages.map(message => {
          if (!message.metadata?.responsesMcp) return message;
          const { responsesMcp: _native, ...metadata } = message.metadata;
          return { ...message, metadata };
        }) };
        if (hosted) {
          if (!connection.agentExecution) throw new GatewayError('The Agents route is unavailable.');
          const api = hosted.endpoint === '/api/chat';
          const nativeScope = hostedNativeToolScope(hosted);
          const tools = hosted.selection.workflow ? [] : (body.tools ?? []).map(({ name, description, inputSchema, async }) => ({ name, description, inputSchema,
            ...(api && body.clientAsync && async && { async }) }));
          const names = new Set(tools.map(tool => tool.name));
          // Replays are scoped to the agent and protocol that produced the call.
          const messages = request.messages.flatMap(message => {
            const snapshot = message.metadata?.[nativeAsyncReplayKey] as NativeAsyncReplay | undefined;
            const asyncReplay = api && body.clientAsync && snapshot?.agent === hosted.selection.id && message.role === 'assistant';
            const metadata = { ...message.metadata };
            if (!asyncReplay) delete metadata[nativeAsyncReplayKey];
            const parts = message.parts.flatMap((part): ChatMessage['parts'] => {
              if (part.type === 'text' || (message.role === 'user' && part.type === 'file')) return [part];
              if (part.type === 'step-start') return [part];
              if (endpoint === '/v1/responses' && 'toolCallId' in part && isNativeMcpApproval(part)) return [part];
              if (hosted.selection.workflow || message.role !== 'assistant' || !('toolCallId' in part)
                || !(asyncReplay && part.state === 'approval-responded') && !toolComplete(part)) return [];
              if (!api) {
                if (!nativeScope || part.toolMetadata?.streaikAgentNative !== nativeScope || part.providerExecuted ||
                    !names.has(toolPartName(part) ?? '')) return [];
                const { toolMetadata: _private, approval, ...replay } = part;
                // Preserve denials from older conversations without sending the old browser approval record.
                if (part.state === 'approval-responded' && approval?.approved === false) return [{ ...replay,
                  state: 'output-error', errorText: 'The user declined to run this tool.' } as Invocation];
                return part.state === 'output-available' || part.state === 'output-error' ? [replay as Invocation] : [];
              }
              if (!('toolMetadata' in part) || typeof part.toolMetadata !== 'object' || part.toolMetadata === null
                || !('streaikAgent' in part.toolMetadata) || part.toolMetadata.streaikAgent !== hosted.selection.id) return [];
              if (isHostedMcpApproval(part)) return part.state === 'approval-responded' ? [part] : [];
              if (isHostedMcpResult(part)) return part.state === 'output-available' ? [part] : [];
              if (!part.approval) return [];
              const { toolMetadata: _private, ...replay } = part;
              if (isConvertedMcpReview(part)) {
                const { descriptor: _preview, ...approval } = part.approval;
                return [{ ...replay, approval, ...(!part.approval.approved && { output: undefined }) } as Invocation];
              }
              return !part.providerExecuted && names.has(toolPartName(part) ?? '') ? [replay] : [];
            });
            return asyncReplay || parts.some(part => part.type !== 'step-start') ? [{ ...message, parts, metadata }] : [];
          });
          try {
            const stream = await connection.agentExecution.chatTransport(hosted.endpoint, hosted.selection)
              .sendMessages({ ...request, body: { tools, mcpContext: api, onMcpContext: observeMcp, ...(api && body.clientAsync && { clientAsync: true }) },
                messages: filterToolOutputContent(messages, api ? undefined : preferences.toolOutput) });
            const reply = withReplyMetadata(stream.pipeThrough(new TransformStream({ transform(chunk, controller) {
              // Agent endpoints send public diagnostics in the same error part as the gateway.
              if (chunk.type === 'error') throw new GatewayError(chunk.errorText);
              if (chunk.type === 'data-streaik-mcp-context') { observeMcp(chunk.data); return; }
              if (chunk.type === 'tool-input-available') {
                if (api) {
                  controller.enqueue({ ...chunk, toolMetadata: { ...chunk.toolMetadata, streaikAgent: hosted.selection.id } });
                  return;
                }
                if (nativeScope && !chunk.providerExecuted && names.has(chunk.toolName)) {
                  controller.enqueue({ ...chunk, toolMetadata: { ...chunk.toolMetadata, streaikAgentNative: nativeScope } });
                  return;
                }
              }
              controller.enqueue(chunk);
            } })), body.model, previous, usedIds, { accumulateCost: api });
            return activity ? withDecisionActivity({ stream: reply }, activity, body.model) : reply;
          } catch (error) {
            request.abortSignal?.throwIfAborted();
            if (!activity || (error instanceof Error && error.name === 'AbortError')) throw error;
            return withDecisionActivity({ error }, activity, body.model);
          }
        }
        const reply = async (send: ReturnType<typeof apiChat.sendMessages>) => {
          try {
            const source = await send;
            // The SDK turns error parts into untyped errors. Surface the gateway's
            // validated text without displaying unrelated parser or transport errors.
            const stream = withReplyMetadata(route?.mode === 'gateway' ? source.pipeThrough(new TransformStream({
              transform(chunk, controller) {
                if (chunk.type === 'error') throw new GatewayError(chunk.errorText);
                if (chunk.type === 'data-streaik-mcp-context') { observeMcp(chunk.data); return; }
                if (hostedModelSelection && (chunk.type === 'start' || chunk.type === 'finish' || chunk.type === 'message-metadata')) {
                  const selected = (chunk.messageMetadata as ChatMessage['metadata'])?.model;
                  if (selected && selected !== model && hostedModelSelection.models.includes(selected)) {
                    model = selected;
                    setTurn(current => current && { ...current, model: selected });
                    setPendingModel(selected);
                  } else if (selected && hostedModelSelection.models.includes(selected)) setPendingModel(selected);
                }
                controller.enqueue(chunk);
              },
            })) : source, hostedModelSelection ? undefined : model, previous, usedIds, { structuredOutput: !!body.structure });
            const replay = previous?.metadata?.[nativeAsyncReplayKey];
            const retained = body.clientAsync && replay ? stream.pipeThrough(new TransformStream({ transform(chunk, controller) {
                const carriesMetadata = chunk.type === 'start' || chunk.type === 'finish' || chunk.type === 'message-metadata';
                controller.enqueue(carriesMetadata
                  ? { ...chunk, messageMetadata: { ...(chunk.messageMetadata as ChatMessage['metadata']), [nativeAsyncReplayKey]: replay } } : chunk);
              } })) : stream;
            return activity ? withDecisionActivity({ stream: retained }, activity, model) : retained;
          } catch (error) {
            if (!activity || request.abortSignal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
            return withDecisionActivity({ error }, activity, model);
          }
        };
        // Use the same turn snapshot that advertises skills to the model, not the
        // render that created this memoized transport.
        const enabledSkillIds = new Set(context?.skills?.skills.map(({ skill_id }) => skill_id));
        const resourceServers = new Set(resourceReplay?.ids);
        const resourceNames = new Set(resourceReplay?.names);
        const pluginPayload = route?.mode === 'gateway' && loadHostedPlugins ? await loadHostedPlugins() : undefined;
        request.abortSignal?.throwIfAborted();
        const reviewTools = body.hostedMcp?.filter(tool => tool.type !== 'resource_read').map(tool => {
          if (tool.type !== 'mcp') return tool;
          const { headers: _headers, authorization: _authorization, ...safe } = tool;
          return safe;
        }) ?? [];
        const hostedScope = (model: string | null | undefined) => JSON.stringify([model, reviewTools, ...(pluginPayload ? [pluginPayload.binding] : [])]);
        const hostedReviewScope = hostedScope(body.model);
        const legacyReviewScope = reviewTools.length ? hostedReviewScope : undefined;
        if (!chooseRoute && route?.mode === 'gateway' && decision) {
          const failure = await selectModel(decision);
          if (failure) return failure;
        }
        if (extractAttachments) {
          const prepared = await extractAttachments(request.messages, model, route?.mode === 'gateway', request.abortSignal);
          request = { ...request, messages: prepared.messages };
          if (prepared.serverRead) body.hostedMcp = [...body.hostedMcp ?? [], { type: 'file_read' }];
          if (prepared.server) body.hostedMcp = [...body.hostedMcp ?? [], prepared.server];
        }
        const history = request.messages.map(message => ({
          ...message, parts: message.parts.filter(part => {
            if (!('toolCallId' in part) || part.toolMetadata?.streaikGatewayHostedMcp === undefined) return true;
            if (!isApiChat(route) || hostedModelSelection) return false;
            const scope = part.toolMetadata.streaikGatewayHostedMcp;
            return scope === (isConvertedMcpReview(part) ? legacyReviewScope : hostedReviewScope) ||
              message.metadata?.model === body.model && scope === hostedScope(null);
          }),
        })).filter(message => message.parts.some(part => part.type !== 'step-start'));
        const gatewayToolSearch = route?.mode === 'gateway' && body.hostedMcp?.some(tool => tool.type === 'tool_search');
        const configured = chatProviderRequest(providerSettings, model, clientToolSearch === true || gatewayToolSearch === true, undefined, route?.mode !== 'direct');
        if (route?.mode === 'gateway' && model === lyriaChatModel && !hostedModelSelection) {
          const headers = new Headers(request.headers);
          for (const [key, value] of Object.entries(configured?.headers ?? {})) headers.set(key, value);
          const music = { ...request, headers, messages: lyriaChatHistory(request.messages),
            body: { model, ...(configured && { providerMetadata: configured.providerMetadata }) } };
          if (isApiChat(route)) return reply(apiChat.sendMessages(music));
          if (gatewayChatEndpoints.includes(route.endpoint)) return reply(gateway.chatTransport(route.endpoint, setRetryWait).sendMessages(music));
        }
        const patch = hasApplyPatch(configured?.providerMetadata.openai);
        const editor = anthropicEditor(configured?.providerMetadata.anthropic);
        const memory = anthropicMemory(configured?.providerMetadata.anthropic);
        if (memory && body.toolChoice !== 'none' && (!apiRoute && route?.endpoint !== '/v1/messages' || !scope)) {
          throw new GatewayError('Anthropic Memory requires a local profile and API Chat or V1 Messages.');
        }
        if (!hosted && !hostedModelSelection && body.toolChoice !== 'none' && !apiRoute &&
          (patch && route?.endpoint !== '/v1/responses' || editor && route?.endpoint !== '/v1/messages')) {
          throw new GatewayError(patch ? 'Apply Patch requires API Chat or V1 Responses.' : 'Text Editor requires API Chat or V1 Messages.');
        }
        const tools = body.tools ?? [];
        const editorHistory = history.map(message => {
          const parts = message.parts.filter(part => {
          if (!('toolCallId' in part)) return true;
          const name = toolPartName(part);
          if (isMemoryTool(name)) return memoryCalls?.has(part.toolCallId) === true && !part.providerExecuted && !!part.approval === apiRoute &&
            (name !== anthropicMemoryName || !!memory && (apiRoute || route?.endpoint === '/v1/messages'));
          if (!name || (name !== applyPatchName && !isAnthropicEditorName(name))) return true;
          if (hosted || hostedModelSelection || part.providerExecuted || message.metadata?.model !== model || !!part.approval !== apiRoute) return false;
          return name === applyPatchName ? patch && (apiRoute || route?.endpoint === '/v1/responses')
            : name === editor?.name && (apiRoute || route?.endpoint === '/v1/messages');
          });
          const staleMemory = message.parts.some(part => 'toolCallId' in part && isMemoryTool(toolPartName(part)) && !memoryCalls?.has(part.toolCallId));
          if (!staleMemory) return { ...message, parts };
          return withoutMemoryActivity(message);
        });
        const replay = editorHistory.flatMap(message => {
          const native = message.metadata?.[nativeAsyncReplayKey] as NativeAsyncReplay | undefined;
          if (apiRoute && body.clientAsync && native?.agent === undefined && native?.model === model && message.role === 'assistant') return [message];
          return filterLocalToolReplay([message], tools, isApiChat(route), enabledSkillIds, resourceServers,
            route?.endpoint === '/v1/responses', skillDiscoveryCalls, model, resourceNames);
        });
        // Older results can intentionally fall out of scope. Only a result from
        // the batch we are continuing must survive this filter.
        if (skillContinuation) {
          const parts = replay.find(message => message.id === skillContinuation.messageId)?.parts;
          if (skillContinuation.callIds.some(id => !parts?.some(part => 'toolCallId' in part && part.toolCallId === id && toolComplete(part)))) {
            throw new GatewayError('Could not continue: a browser skill result could not be replayed.');
          }
        }
        request = { ...request, body: { ...body, model, tools }, messages: filterToolOutputContent(replay, preferences.toolOutput) };
        // Send provider answers only at the continuation frontier, not with a new prompt.
        request = { ...request, messages: request.messages.flatMap((message, index, history) => {
          const frontier = index === history.length - 1 && message.role === 'assistant' &&
            (message.metadata?.model === undefined || message.metadata.model === model);
          const stepStart = message.parts.findLastIndex(part => part.type === 'step-start');
          const parts = message.parts.filter((part, partIndex) => !('toolCallId' in part && isProviderInputCall(part)) ||
            frontier && (apiRoute || route?.mode === 'gateway' && isHostedInputCall(part)) &&
              partIndex > stepStart && part.state === 'output-available' && !!providerElicitationForm(part));
          return parts.length === message.parts.length ? [message] : parts.some(part => part.type !== 'step-start') ? [{ ...message, parts }] : [];
        }) };
        const provider = isApiChat(route) || route?.endpoint === '/v1/responses' || model?.startsWith('anthropic/')
          ? configured : undefined;
        const headers = new Headers(request.headers);
        for (const [key, value] of Object.entries(provider?.headers ?? {})) headers.set(key, value);
        const hostedSkills = route?.mode === 'gateway' && loadHostedSkills ? await loadHostedSkills() : undefined;
        request.abortSignal?.throwIfAborted();
        const hostedOptions = { ...(hostedSkills?.length && { hostedSkills }), ...(pluginPayload && { hostedPlugins: pluginPayload.plugins }),
          ...(hostedModelSelection && { hostedModelSelection }) };
        const resolvedMcp = async () => {
          if (route?.mode !== 'gateway' || !body.hostedMcp?.length) return {};
          const vaultChecks: (() => boolean)[] = [];
          if (body.hostedMcp.some(tool => tool.type === 'wait') && !supportsHostedWait(route.endpoint, model))
            throw new GatewayError('Hosted Wait requires OpenAI Responses or Anthropic Messages.');
          const hostedMcp = await withMcpHeaders(hostedAsyncRequestTools(body.hostedMcp), async (endpoint, label) => {
            const plugin = body.pluginMcpHeaders?.get(label);
            if (plugin) {
              if (plugin.endpoint !== endpoint) throw new GatewayError(`MCP server “${label}” changed. Start a new turn.`);
              return plugin.descriptorHeaders();
            }
            const store = latestMcpServers.current;
            const record = store.records.find(server => server.endpoint === endpoint);
            const requiresCredentials = body.agentMcpCredentials?.[endpoint];
            if (!record && requiresCredentials === undefined)
              throw new GatewayError(`MCP server “${label}” is no longer installed. Select it again and start a new turn.`);
            let resolved: HeadersInit | undefined;
            try {
              resolved = await (requiresCredentials !== undefined
                ? store.agentDescriptorHeaders(endpoint, requiresCredentials, request.abortSignal)
                : store.descriptorHeaders(record!, request.abortSignal));
            } catch (error) {
              request.abortSignal?.throwIfAborted();
              if (error instanceof McpDescriptorAuthUnsupported)
                throw new GatewayError(`MCP server “${label}” requires a browser authentication challenge. Use Client execution or configure server credentials.`);
              throw new GatewayError(`Could not resolve credentials for MCP server “${label}”. Check the connection and try again.`);
            }
            const headers = new Headers(resolved);
            if (resolved === undefined || (record?.requiresEntra && !headers.has('authorization')))
              throw new GatewayError(`Credentials for MCP server “${label}” are unavailable. Sign in or configure its credentials in Model Context and try again.`);
            if (record && store.auth(record) === 'vault') {
              vaultChecks.push(() => {
                const current = latestMcpServers.current;
                if (!current.records.includes(record)) return false;
                const active = current.descriptorHeaders(record, request.abortSignal);
                return active instanceof Headers && [...headers].every(([key, value]) => active.get(key) === value);
              });
            }
            return headers;
          });
          request.abortSignal?.throwIfAborted();
          if (vaultChecks.some(check => !check())) throw new GatewayError('MCP credentials changed before the request was sent. Try again.');
          return { hostedMcp };
        };
        if (isApiChat(route)) {
          const anthropicWait = body.clientAsync && model?.startsWith('anthropic/');
          const apiTools = apiChatTools(anthropicWait ? tools.filter(tool => tool.name !== 'wait') : tools, route, model, body.clientAsync);
          const { tools: functionTools, namespaces } = apiTools;
          const providerMetadata = provider?.providerMetadata;
          const openai = providerMetadata?.openai;
          const existing = Array.isArray(openai?.tools) ? openai.tools : [];
          const anthropic = providerMetadata?.anthropic;
          const messagesTools = Array.isArray(anthropic?.tools) ? anthropic.tools : [];
          if (anthropicWait && messagesTools.some(tool => tool && typeof tool === 'object' && 'name' in tool && tool.name === 'wait'))
            throw new GatewayError('The Wait name conflicts with a configured tool.');
          const metadata = anthropicWait ? { ...providerMetadata, anthropic: { ...anthropic,
            tools: [...messagesTools, { type: 'wait_20261101', name: 'wait', max_wait_seconds: asyncWaitSeconds }] } }
            : namespaces.length ? { ...providerMetadata, openai: { ...openai, tools: [...existing, ...namespaces] } } : providerMetadata;
          const hasTools = functionTools.length || body.hostedMcp?.some(tool => tool.type !== 'extraction' && tool.type !== 'file_read') || hostedSkills?.length || pluginPayload?.plugins.length ||
            Object.values(metadata ?? {}).some(options => Array.isArray(options?.tools) && options.tools.length > 0);
          const apiToolChoice = body.toolChoice === 'required' && !hasTools ? undefined : body.toolChoice;
          const sent = apiChat.sendMessages({ ...request, headers, body: { ...request.body,
            tools: functionTools, toolChoice: apiToolChoice, mcpContext: true, ...hostedOptions, ...await resolvedMcp(), ...(metadata && { providerMetadata: metadata }),
            ...(anthropic?.resumption && { anthropicMaxResumptions: providerSettings?.anthropic?.max_resumptions }) },
            messages: withRequestContext(scopeManagedHistory(request.messages, model, !!managedAgentProvider(model, metadata)), context) });
          // Do not carry hosted receipts onto a different model or hosted-tool configuration.
          return reply(sent.then(stream => stream.pipeThrough(new TransformStream({ transform(chunk, controller) {
            const scoped = chunk.type === 'tool-input-available' && (chunk.toolName === 'streaik_hosted_mcp_approval' ||
              chunk.toolName === 'streaik_hosted_mcp_result' || (body.hostedMcp?.length && chunk.toolName === 'streaik_mcp_result_review'));
            controller.enqueue(scoped
              ? { ...chunk, toolMetadata: { ...chunk.toolMetadata,
                // API Chat reports the winner at finish. Bind this receipt to the reply's reported model on replay.
                streaikGatewayHostedMcp: hostedScope(hostedModelSelection ? null : model) } } : chunk);
          } }))));
        }
        // The native transport serializes only the settings supported by its target.
        // Keep OpenAI settings scoped to Responses, including managed-agent options.
        const nativeOptions = configured && (!configured.providerMetadata.openai || route?.endpoint === '/v1/responses')
          ? { providerMetadata: configured.providerMetadata,
              ...(configured.providerMetadata.anthropic?.resumption && { anthropicMaxResumptions: providerSettings?.anthropic?.max_resumptions }) } : {};
        if (route?.mode === 'gateway' && gatewayChatEndpoints.includes(route.endpoint)) {
          return reply(gateway.chatTransport(route.endpoint, setRetryWait).sendMessages({ ...request, headers,
            body: { ...request.body, ...nativeOptions, ...hostedOptions, ...await resolvedMcp(), onMcpContext: observeMcp,
              ...(context && { instructions: requestContextText(context) }) } }));
        }
        if (route?.mode === 'direct' && direct && nativeChatEndpoints.includes(route.endpoint)) {
          // Direct native transports use this field for client-provided system context.
          return reply(direct.chatTransport(route.endpoint).sendMessages({ ...request, headers,
            body: { ...request.body, ...nativeOptions, ...(context && { mcpInstructions: requestContextText(context) }) } }));
        }
        throw new GatewayError('The selected chat route is unavailable.');
      },
      async reconnectToStream() { return null; },
    };
  }, [gateway, direct, connection.agentExecution, preferences.toolOutput]);
  const [evaluatedReply, setEvaluatedReply] = useState<{ id: string; evaluations: NonNullable<ReturnType<typeof evaluateAgentReply>> }>();
  const [runtime] = useState(() => runs.get(conversation.id)?.runtime ?? new ConversationRuntime(conversation));
  const { messages, sendMessage, regenerate, setMessages, addToolApprovalResponse, addToolOutput, stop, status, error: sdkError } = useChat({
    chat: runtime.chat, throttle: preferences.delay || undefined,
  });
  const error = sdkError ?? registry.failure(conversation.id);
  const bindings: ConversationRuntime['bindings'] = { transport,
    onFinish({ message, messages, isAbort, isDisconnect, isError, finishReason }) {
      if (!turn?.agentChecks || turn.hosted || turn.voiceMessage || turn.liveClient || isAbort || isDisconnect || isError
          || finishReason !== 'stop' || message.role !== 'assistant') return;
      const step = message.parts.slice(message.parts.findLastIndex(part => part.type === 'step-start') + 1);
      if (turn.asyncTools?.pending || openAIProgramContinuation(step, turn.model) || step.some(part => 'toolCallId' in part &&
          (part.state === 'approval-requested' || (!part.providerExecuted || isProviderInputCall(part)) && (!toolComplete(part) ||
            part.state === 'approval-responded')))) return;
      const evaluations = evaluateAgentReply(turn.agentChecks, messages);
      if (evaluations) setEvaluatedReply({ id: message.id, evaluations });
    },
  };
  useLayoutEffect(() => { runtime.bindings = bindings; });
  useEffect(() => {
    if (!evaluatedReply) return;
    setMessages(current => current.map(message => message.id === evaluatedReply.id
      ? { ...message, metadata: { ...message.metadata, evaluations: evaluatedReply.evaluations } } : message));
    setEvaluatedReply(undefined);
  }, [evaluatedReply, setMessages]);
  const latestMessages = useRef(messages);
  useLayoutEffect(() => { latestMessages.current = messages; }, [messages]);
  const [modelContextOpen, setModelContextOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [mcpEditor, setMcpEditor] = useState<McpEditorTarget>();
  const [toolNotice, setToolNotice] = useState('');
  const [toolBusy, setToolBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const { ask: elicitProvider, dialog: inputDialog } = useElicitationQueue();
  const clientFormElicitation = (record: Parameters<typeof chatMcpSettingsKey>[0]) =>
    chatMcpFormElicitation(preferences.modelContext?.servers?.[chatMcpSettingsKey(record)], preferences.mcp.formElicitation);
  const hasHistory = !!readHistory;
  const language = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  const gatewayRoute = !hostedRoute && runRoute.mode === 'gateway';
  const { result, reload } = models;
  const catalog = result?.catalog ?? [];
  const textCatalog = pickChatCatalogModels(catalog);
  const compatible = route.mode === 'direct' ? catalog.filter(item => direct?.supports(item.provider, route.endpoint))
    : [...textCatalog, ...catalog.filter(model => !!realtimeProtocolForModel(model))];
  const router = !agentMode && gatewayRoute ? modelDecisionRouter(agents, catalog, decisions.selected) : undefined;
  const { models: pickerModels, selected, setSelectedIds } = useModelPickerSelection(compatible, !!router, preferences.showVoiceModels,
    defaultAgentModelIds(defaultChatAgent), chatLaunch, conversation.metadata?.model ? [conversation.metadata.model] : undefined);
  const realtimeProtocol = !agentMode && route.mode === 'gateway' && selected[0] ? realtimeProtocolForModel(selected[0]) : undefined;
  const worldProtocol = realtimeProtocol === 'world';
  const voiceProtocol = worldProtocol ? undefined : realtimeProtocol;
  const hostedSkillsSupported = gatewayRoute && !agentMode && !realtimeProtocol;
  const useHostedSkills = chatActive && hostedSkillsSupported && preferences.skillExecution === 'hosted';
  const mcpRoute = chatActive && hostedSkillsSupported ? hostedMcpRoute(runRoute) : undefined;
  const toolDefaults = useMemo(() => agentChatToolDefaults(chatAgent?.tools), [chatAgent]);
  const resourceReadSettings = (!agentMode ? preferences.resourceRead : undefined) ?? toolDefaults.resourceRead;
  const clientResourcesAllowed = allowsResourceRead(resourceReadSettings, 'client');
  const hostedResourcesAllowed = allowsResourceRead(resourceReadSettings, 'hosted');
  const agentTools = chatActive && !hostedRoute ? chatAgent?.tools : undefined;
  const gatewayPlugins = gatewayRoute && !realtimeProtocol;
  const pluginExecution = pluginExecutionForRoute(preferences.agentPluginExecution, gatewayPlugins ? 'gateway' : 'direct');
  const embeddedPlugins = useMemo(() => agentPluginArchives(agentTools, gatewayPlugins, 'client'), [agentTools, gatewayPlugins]);
  const embeddedBrowser = useEmbeddedAgentPlugins(embeddedPlugins.client);
  const embeddedHosted = useEmbeddedAgentPlugins(embeddedPlugins.hosted);
  const loadingPluginAttachments = embeddedBrowser.loading || embeddedHosted.loading;
  const availableAgentPlugins = useMemo(() => {
    if (!chatActive || hostedRoute || realtimeProtocol || loadingPluginAttachments || agentMode && agentChat.loadingDefinition) return [];
    // Reserve the name even when the attachment is disabled locally; the installed copy must not replace it.
    const attachedNames = new Set([...embeddedBrowser.plugins, ...embeddedHosted.plugins].map(plugin => plugin.manifest.name));
    return agentPlugins.items.filter(plugin => !attachedNames.has(plugin.manifest.name));
  }, [chatActive, hostedRoute, realtimeProtocol, loadingPluginAttachments, agentMode, agentChat.loadingDefinition, embeddedBrowser.plugins, embeddedHosted.plugins, agentPlugins.items]);
  const activeAgentPlugins = useMemo(() => availableAgentPlugins.filter(plugin => preferences.enabledAgentPluginIds.includes(plugin.id)),
    [availableAgentPlugins, preferences.enabledAgentPluginIds]);
  const browserPluginSelection = useMemo(() => {
    const candidates = [...embeddedBrowser.plugins, ...(pluginExecution === 'client' ? activeAgentPlugins : [])];
    return candidates.filter((plugin, index) => candidates.findIndex(item => item.manifest.name === plugin.manifest.name) === index)
      .map(plugin => ({ source: plugin, selection: projectClientPlugin(plugin, preferences.clientPluginOverrides?.[plugin.id]) }));
  }, [embeddedBrowser.plugins, pluginExecution, activeAgentPlugins, preferences.clientPluginOverrides]);
  const browserPlugins = useMemo(() => browserPluginSelection.flatMap(({ selection }) => selection.state === 'off' ? [] : [selection.plugin]),
    [browserPluginSelection]);
  const selectedPlugins = useMemo(() => hostedPluginSelection(pluginExecution === 'hosted' ? activeAgentPlugins : [], embeddedPlugins.hosted),
    [pluginExecution, activeAgentPlugins, embeddedPlugins.hosted]);
  const availablePluginMcp = useMemo(() => mcpServers.available ? browserPlugins : [], [browserPlugins, mcpServers.available]);
  const pluginMcpRoute = gatewayPlugins ? hostedMcpRoute(runRoute) : undefined;
  const pluginMcp = usePluginMcp(availablePluginMcp, connection.mcp, pluginCredentials, connection.modelRevision, clientResourcesAllowed,
    preferences.modelContext, pluginMcpRoute);
  const attachedPluginMcp = [...pluginMcp.connected, ...pluginMcp.remote];
  const { hostedDeclarations, hostedEndpoints, declaredMcp } = useMemo(() => {
    const declarations = agentMcpServers(agentTools);
    const hostedDeclarations = declarations.filter(({ server }) => server.execution === 'server');
    const hostedEndpoints = new Set(hostedDeclarations.flatMap(({ endpoint }) => endpoint ? [endpoint] : []));
    const declaredMcp = declarations.filter(({ server, endpoint }) => server.execution !== 'server' && (!endpoint || !hostedEndpoints.has(endpoint)));
    return { hostedDeclarations, hostedEndpoints, declaredMcp };
  }, [agentTools]);
  const agentHostedMcpRoute = gatewayRoute && !realtimeProtocol ? hostedMcpRoute(runRoute) : undefined;
  const invalidHostedMcp = agentHostedMcpRoute && hostedDeclarations.some(({ endpoint }) => !endpoint);
  const mcpSelection = useMcpSelection(mcpServers, undefined, record => chatMcpExecution(preferences.modelContext, record, mcpRoute), hostedEndpoints, clientResourcesAllowed);
  const agentMcp = useAgentMcp(mcpServers, declaredMcp, connection.mcp, {
    enabled: connection.ready, execution: 'client', revision: connection.modelRevision,
    hosted: agentHostedMcpRoute ? hostedEndpoints : undefined, includeResources: clientResourcesAllowed,
  });
  const manualSelection = ({ record }: { record: { endpoint: string } }) => !hostedEndpoints.has(record.endpoint) &&
    !declaredMcp.some(entry => entry.endpoint === record.endpoint);
  const browserConnectedMcp = mcpSelection.connected.filter(manualSelection);
  const attachedMcp = mcpSelection.entries.filter(entry => manualSelection(entry) && (entry.state === 'ready' || mcpSelection.mode(entry.record) !== 'client'));
  const connectedMcp = hostedRoute ? [] : [...agentMcp.connected, ...browserConnectedMcp];
  const allBrowserMcp = [...connectedMcp, ...pluginMcp.connected];
  const availableMcp = chatActive && !hostedRoute ? mcpServers.records.filter(record =>
    manualSelection({ record }) && !mcpSelection.selectedRecords.includes(record) &&
    !attachedPluginMcp.some(entry => entry.record.endpoint === record.endpoint) && mcpSelection.ready(record)) : [];
  const mcpArtworkScheme = useColorScheme();
  const { byEndpoint: composerMcpRegistry } = useMcpRegistry(connection.mcp, false,
    chatActive && !hostedRoute ? [...availableMcp, ...[...attachedMcp, ...allBrowserMcp, ...pluginMcp.remote].map(({ record }) => record)] : undefined,
    backgroundMcpLookupPageLimit);
  const browserConnection = (record: typeof mcpServers.records[number]) => pluginMcp.connection(record) ?? mcpServers.connection(record);
  const contextMcp = [...agentMcp.connected, ...mcpSelection.entries.filter(manualSelection), ...pluginMcp.entries];
  const missingMcp = declaredMcp.filter(({ endpoint }) => !agentMcp.connected.some(({ record }) => record.endpoint === endpoint));
  const manualMcp = [...missingMcp, ...(agentHostedMcpRoute ? hostedDeclarations : [])].filter(({ endpoint }) => agentMcp.needsCredentials(endpoint));
  const unavailableMcp = missingMcp.filter(entry => !manualMcp.includes(entry));
  const connectingMcp = loadingPluginAttachments || pluginMcp.loading || agentMcp.loading || (!hostedRoute && mcpSelection.loading);
  const searchSettings = agentMode ? preferences.search : { ...toolDefaults.search, ...preferences.search };
  const { toolSearch, resourceSearch } = searchSettings;
  const skillDiscovery = agentMode ? toolDefaults.search.skillDiscovery : searchSettings.skillDiscovery;
  const skillDiscoverySupported = !hostedRoute && chatActive && !realtimeProtocol;
  const deviceSkillDiscovery = skillDiscoverySupported && skillDiscovery?.enabled && skillDiscovery.execution === 'client';
  const dateTime = (!agentMode ? preferences.dateTime : undefined) ?? toolDefaults.dateTime;
  const agentExtractionSettings = extractionSettings(agentBuiltInTool(chatAgent?.tools, 'extraction'));
  const agentFileReadSettings = fileReadSettings(agentBuiltInTool(chatAgent?.tools, 'file_read'));
  const fileRead = !hostedRoute && !realtimeProtocol ? (agentMode ? agentFileReadSettings : preferences.fileRead) : undefined;
  const extractionChoices = useMemo(() => extractionStructures(structures.items), [structures.items]);
  const extraction = !hostedRoute && !realtimeProtocol ? (!agentMode ? preferences.extraction : undefined) ?? agentExtractionSettings : undefined;
  const attachmentIssue = attachmentConfigurationError(fileRead, extraction);
  useEffect(() => {
    // Do not clear preferences during library loading or on a transient storage failure.
    if (agentMode || !structures.ready || structures.failed || !preferences.extraction?.enabled) return;
    if (!extractionChoices.length || !Object.keys(preferences.extraction.fields ?? {}).length)
      onPreferences({ ...preferences, extraction: { ...preferences.extraction, enabled: false } });
  }, [agentMode, structures.ready, structures.failed, extractionChoices, preferences, onPreferences]);
  const clockExecution = chatActive && dateTime?.enabled ? dateTime.execution : undefined;
  const hostedBuiltInOptions = (kind: 'date_time' | 'resource_search' | 'skill_discovery') =>
    (!agentMode ? preferences.toolRequestConfig[hostedToolConfigurationKey(kind)] : undefined)
      ?? toolOptions(agentBuiltInTool(chatAgent?.tools, kind));
  const searchable = chatActive && !hostedRoute && !realtimeProtocol;
  const agentHostedServers = agentHostedMcpRoute ? hostedDeclarations.flatMap(entry => agentHostedMcp(entry) ?? []) : [];
  const hostedMcpWait = gatewayRoute && !agentMode && !realtimeProtocol && chatActive && preferences.wait?.enabled && preferences.wait.execution === 'hosted';
  const preferenceMcp = mcpRoute ? chatHostedMcp(preferences.modelContext, attachedMcp, { route: mcpRoute,
    formElicitation: preferences.mcp.formElicitation, hostedWait: hostedMcpWait,
    reservedLabels: agentHostedServers.map(server => server.server_label) }) : [];
  const hostedPluginServers = pluginMcpRoute ? chatHostedMcp(preferences.modelContext, pluginMcp.remote, { route: pluginMcpRoute,
    formElicitation: preferences.mcp.formElicitation, hostedWait: hostedMcpWait,
    reservedLabels: [...agentHostedServers, ...preferenceMcp].map(server => server.server_label) }) : [];
  const pluginMcpDescriptors = new Map(hostedPluginServers.map(({ server_label }, index) => [server_label, pluginMcp.remote[index]]));
  const hostedServers = [...agentHostedServers, ...preferenceMcp, ...hostedPluginServers];
  const hasHostedServers = hostedServers.some(server => server.execution !== 'server') ||
    selectedPlugins?.preview.some(plugin => plugin.mcpServers !== 0) === true;
  const hostedResourceCatalog = [...preferenceMcp, ...hostedPluginServers].some(server => server.execution !== 'server');
  const hasResources = ({ discovery }: (typeof allBrowserMcp)[number]) =>
    discovery.resources.length > 0 || discovery.resourceTemplates.length > 0;
  const resourceServers = clientResourcesAllowed ? allBrowserMcp.filter(hasResources) : [];
  const replayResourceServers = allBrowserMcp.filter(entry => hasResources(entry) || entry.discovery.resourcesDeferred);
  const mcpTools = allBrowserMcp.flatMap(({ record, discovery }) => {
    const declaration = !pluginMcp.connection(record) && declaredMcp.find(entry => entry.endpoint === record.endpoint);
    return discovery.tools.filter(tool => (!declaration || agentMcpAllowsDiscoveredTool(declaration.server, tool.remoteName,
      tool.annotations?.readOnlyHint === true)) && browserMcpAllows(tool, preferences.modelContext));
  });
  const searchAvailable = {
    toolSearch: searchable,
    resourceSearch: searchable && (resourceServers.length > 0 || hostedResourcesAllowed && hostedResourceCatalog),
    skillDiscovery: skillDiscoverySupported,
  };
  useEffect(() => {
    // Wait for discovery to settle before turning off a saved search preference.
    if (!searchable || !connection.ready || connectingMcp) return;
    const search = { ...preferences.search };
    let changed = false;
    for (const kind of ['toolSearch', 'resourceSearch'] as const) {
      const settings = search[kind];
      if (kind === 'resourceSearch' && settings && !allowsResourceRead(resourceReadSettings, settings.execution)) continue;
      const available = kind === 'toolSearch' ? searchAvailable.toolSearch : searchAvailable.resourceSearch;
      if (available || !settings?.enabled) continue;
      search[kind] = { ...settings, enabled: false };
      changed = true;
    }
    if (changed) onPreferences({ ...preferences, search });
  }, [searchable, connection.ready, connectingMcp, searchAvailable.toolSearch, searchAvailable.resourceSearch, resourceReadSettings, preferences, onPreferences]);
  const localToolSearch = searchable && toolSearch?.enabled && toolSearch.execution === 'client';
  const deferredResources = searchable && resourceServers.length > 0 && resourceSearch?.enabled && resourceSearch.execution === 'client';
  // Keep the search descriptor in the approval binding even when Read resources is off.
  const hostedSearch = chatHostedSearch({ toolSearch: searchable && mcpRoute ? toolSearch : undefined,
    resourceSearch: hostedResourceCatalog ? resourceSearch : undefined }, hasHostedServers, {
      ...preferences.toolRequestConfig, ...(!agentMode && {
        [hostedToolConfigurationKey('resource_search')]: hostedBuiltInOptions('resource_search'),
      }),
    });
  const hostedDateTime: HostedMcpTool[] = clockExecution === 'hosted' && gatewayRoute && !voiceProtocol ? [{ type: 'date_time',
    require_approval: dateTime?.require_approval, ...wireToolOptions(hostedBuiltInOptions('date_time')) }] : [];
  const hostedDiscovery: HostedMcpTool[] = skillDiscoverySupported && gatewayRoute && skillDiscovery?.enabled && skillDiscovery.execution === 'hosted'
    ? [{ type: 'skill_discovery', ...(skillDiscovery.model && { model: skillDiscovery.model }),
      require_approval: skillDiscovery.require_approval,
      ...(skillDiscovery.allowed_tools?.read_only === true && { allowed_tools: { read_only: true } }),
      ...wireToolOptions(hostedBuiltInOptions('skill_discovery')) }] : [];
  const hostedWait: HostedMcpTool[] = hostedMcpWait ? [{ type: 'wait' }] : [];
  const hostedRead: HostedMcpTool[] = hasHostedServers && hostedResourcesAllowed ? [{ type: 'resource_read' }] : [];
  const hostedMcp = [...hostedDateTime, ...hostedServers, ...hostedSearch, ...hostedDiscovery, ...hostedWait, ...hostedRead];
  const appAgentContext = useMemo(() => buildRequestContext(appName, language, darkMode, [], [], undefined, sharedTheme,
    { shareSystemContext, shareUserContext }), [appName, language, darkMode, sharedTheme, shareSystemContext, shareUserContext]);
  const appAgentTransport = useMemo(() => route.mode === 'direct' ? direct?.chatTransport(route.endpoint)
    : gateway.chatTransport(route.endpoint), [gateway, direct, route]);
  const { online: skillsOnline, skills: providerSkills, busy: skillsBusy, needsLoad: needsSkills, cursor: skillCursor,
    error: skillCatalogError, load: loadSkills } = remoteSkills;
  const skillMode = hostedRoute ? 'agents' : runRoute.mode;
  const skillsTool = chatActive ? agentSkillsTool(chatAgent?.tools) : undefined;
  const attachedSkills = skillsTool?.execution === 'server' ? undefined : skillsTool?.skills;
  const pluginSkillItems = useMemo(() => browserPlugins.flatMap(plugin => embeddedPluginSkills([plugin]).map(skill => ({
    pluginId: plugin.id, pluginName: pluginTitle(plugin.manifest), skill, name: defaultSkillVersion(skill).metadata.name,
  }))), [browserPlugins]);
  const pluginSkills = useMemo(() => pluginSkillItems.map(({ skill }) => skill), [pluginSkillItems]);
  const standaloneSkills = useMemo(() => browserChatSkills({ mode: skillMode, skills: attachedSkills, local: localSkills.skills,
    catalog: providerSkills, selectedIds: preferences.remoteSkillIds, gateway: skillsOnline ? gateway : undefined, hostedPreferences: useHostedSkills }),
  [skillMode, attachedSkills, localSkills.skills, providerSkills, preferences.remoteSkillIds, skillsOnline, gateway, useHostedSkills]);
  const chatSkills = useMemo(() => ({ ...standaloneSkills, local: [...standaloneSkills.local, ...pluginSkills] }), [standaloneSkills, pluginSkills]);
  function setAgentPlugin(id: string, enabled: boolean) {
    const embedded = embeddedBrowser.plugins.some(plugin => plugin.id === id);
    onPreferences({ ...preferences,
      enabledAgentPluginIds: embedded ? preferences.enabledAgentPluginIds : enabled
        ? [...new Set([...preferences.enabledAgentPluginIds, id])] : preferences.enabledAgentPluginIds.filter(item => item !== id),
      clientPluginOverrides: setClientPluginOverride(preferences.clientPluginOverrides, id, embedded && !enabled ? false : undefined),
    });
  }
  function removePluginItem(id: string, kind: 'mcp' | 'skill', name: string) {
    const current = preferences.clientPluginOverrides?.[id];
    if (current === false) return;
    onPreferences({ ...preferences, clientPluginOverrides: setClientPluginOverride(preferences.clientPluginOverrides, id,
      [...new Set([...(current ?? []), pluginItemKey(kind, name)])]) });
  }
  // Restore saved selections even if the user never opens the Skills picker in this session.
  const restoringSkills = chatActive && chatSkills.missingCatalog
    && skillCatalogError === undefined && (skillsBusy || needsSkills || !!skillCursor);
  useEffect(() => {
    if (restoringSkills && !skillsBusy) loadSkills(skillCursor);
  }, [restoringSkills, skillsBusy, loadSkills, skillCursor]);
  const hasSkills = chatSkills.archives.length > 0 || chatSkills.local.some(({ enabled }) => enabled);
  // The gateway can also expose read_resource; keep browser resource calls distinct on mixed turns.
  const resourceReadName = hasHostedServers ? clientReadResourceName : readResourceTool.name;
  const mcpCatalog = deferredResources ? undefined : mcpResourceCatalog(resourceServers, resourceReadName);
  const resourceSearchInstructions = deferredResources ?
    `Use ${clientResourceSearchName} to find resources and templates, and ${resourceReadName} to fetch selected content. Connected MCP servers (metadata only): ${JSON.stringify(resourceServers.map(({ record }) => ({ serverId: record.id, title: record.title })))}` : undefined;
  const localToolsSupported = !hostedRoute || !activeWorkflow;
  const editorFiles = fileLibrary?.editable && fileLibrary.tools
    ? { ...fileLibrary.editable, removeUpload: fileLibrary.tools.removeUpload } : undefined;
  const localPluginCapabilities: LocalPluginCapabilities = {
    runtimeConfigured: !!connection.agentBackend,
    runtimeEnabled: !!(agents && connection.agentExecution && connection.ready),
    agentEditor: !!agents,
    transcriptFiles: !!fileLibrary?.editable,
    files: !!fileLibrary?.tools,
    extraction: hasGateway && structures.ready && !structures.failed,
    memory: !!scope && !hostedRoute,
  };
  const enabledPlugins: typeof preferences.plugins = preferences.plugins.filter(id => id !== skillSearchPluginId);
  if (deviceSkillDiscovery) enabledPlugins.push(skillSearchPluginId);
  if (clockExecution === 'client') enabledPlugins.push(localDateTimePluginId);
  if (localToolSearch) enabledPlugins.push(localToolSearchPluginId);
  if (deferredResources) enabledPlugins.push(localResourceSearchPluginId);
  const resourceRead = deferredResources ? deferredReadResourceTool : mcpCatalog ? readResourceTool : undefined;
  const enabledTools = hostedRoute ? localToolsSupported
    ? activeChatTools({ mode: 'gateway', endpoint: hostedRoute.endpoint }, enabledPlugins.filter(id => id !== canvasPluginId),
      hasHistory, [], false, undefined, false, localPluginCapabilities) : []
    : activeChatTools(runRoute, enabledPlugins, hasHistory, mcpTools, hasSkills,
      resourceRead && { ...resourceRead, name: resourceReadName }, deviceSkillDiscovery === true, localPluginCapabilities,
      skillDiscovery?.allowed_tools?.read_only === true);
  const configuredTools = configureChatTools(enabledTools, preferences.toolRequestConfig, preferences.useToolNamespaces, chatAgent);
  const baseContext = useMemo(() => gatewayRoute || hasSkills
    ? buildRequestContext(appName, language, darkMode, chatSkills.local, chatSkills.archives, connection.userIdentity, sharedTheme,
      { shareSystemContext, shareUserContext }) : undefined,
    [gatewayRoute, hasSkills, appName, language, darkMode, chatSkills, connection.userIdentity, sharedTheme, shareSystemContext, shareUserContext]);
  const chatInstructions = hostedRoute ? undefined : chatAgent?.instructions;
  const mcpBlocks = view === 'chat' && !hostedRoute ? mcpContextBlocks(allBrowserMcp, composerMcpRegistry, mcpCatalog) : [];
  const context = mcpBlocks.length || resourceSearchInstructions || chatInstructions ? { ...baseContext, ...(mcpBlocks.length && { mcp: mcpBlocks }),
    ...(resourceSearchInstructions && { resourceSearchInstructions }),
    ...(chatInstructions && { chatInstructions }) } : baseContext;
  const last = turn?.voiceMessage ? messages.find(message => message.id === turn.voiceMessage)
    : messages.findLast(message => message.parts.length || !hasRealtimeUsage(message));
  const parts = last?.role === 'assistant' ? last.parts : [];
  const googleSearch = turn && !turn.voiceMessage && isApiChatTurn(turn) && turn.model.startsWith('google/') && turn.providerSettings?.google
    ? googleTool(turn.providerSettings.google, 'tool_search') : undefined;
  const googleSearchName = googleSearch?.execution === 'client' && typeof googleSearch.name === 'string' ? googleSearch.name : undefined;
  const isSearch = (part: Invocation) => googleSearchName !== undefined && toolPartName(part) === googleSearchName ||
    !!turn?.toolSearchAgent && !turn.voiceMessage && turn.model.startsWith('openai/') &&
    toolPartName(part) === 'tool_search' && isClientToolSearch(part.input, part.toolCallId, part.callProviderMetadata);
  const editorOptions = turn && !turn.voiceMessage && !turn.hosted ? chatProviderRequest(turn.providerSettings, turn.model)?.providerMetadata : undefined;
  const textEditor = anthropicEditor(editorOptions?.anthropic);
  const nativeMemory = scope && anthropicMemory(editorOptions?.anthropic);
  const openAIPatch = hasApplyPatch(editorOptions?.openai);
  const localVideo = videoReadMode(editorOptions?.openai) === 'client';
  const toolParts = parts.flatMap<{ part: Invocation; tool?: ChatTool; editor?: 'patch' | 'anthropic' | 'memory'; video?: true }>(part => {
    if (!('toolCallId' in part) || isWorldPart(part) || !turn || turn.toolProgress.seen.has(part.toolCallId)) return [];
    if (isResponsesTurn(turn) && isNativeMcpApproval(part)) return [{ part, tool: undefined }];
    if (isProviderInputCall(part)) return !turn.voiceMessage && (isApiChatTurn(turn) || turn.route.mode === 'gateway' && isHostedInputCall(part)) ? [{ part }] : [];
    if (turn.hosted && !isApiChatTurn(turn)) {
      const scope = hostedNativeToolScope(turn.hosted);
      if (!scope || part.toolMetadata?.streaikAgentNative !== scope) return [];
    }
    if (isApiChatTurn(turn) && (isConvertedMcpReview(part) || isProviderMcpApproval(part) || isHostedMcpApproval(part))) return [{ part, tool: undefined }];
    if (part.providerExecuted || (!turn.voiceMessage && turn.toolChoice === 'none')) return [];
    const name = toolPartName(part);
    if (localVideo && (isApiChatTurn(turn) || isResponsesTurn(turn)) && clientVideoCall(part.input, part.toolCallId) &&
      clientVideoCall(part.callProviderMetadata?.openai?.nativeItem, part.toolCallId)) return [{ part, video: true }];
    if (name === applyPatchName && openAIPatch && (isApiChatTurn(turn) || isResponsesTurn(turn)) &&
      typeof part.callProviderMetadata?.openai?.itemId === 'string' && part.callProviderMetadata.openai.itemId &&
      part.input && typeof part.input === 'object' && 'callId' in part.input && part.input.callId === part.toolCallId) return [{ part, editor: 'patch' }];
    if (textEditor && name === textEditor.name && (isApiChatTurn(turn) || turn.route.endpoint === '/v1/messages')) return [{ part, editor: 'anthropic' }];
    if (nativeMemory && name === anthropicMemoryName && (isApiChatTurn(turn) || turn.route.endpoint === '/v1/messages')) return [{ part, editor: 'memory' }];
    const tool = turn.tools.find(tool => tool.definition.name === name && (!turn.hosted || !isCanvasTool(tool.definition.name)));
    return tool || isSearch(part) || (isApiChatTurn(turn) && part.state === 'approval-requested') ? [{ part, tool }] : [];
  });
  const waitingForBrowserOutput = (part: Invocation) => !part.providerExecuted && part.state === 'approval-responded' && part.approval.approved;
  const pending = toolParts.find(({ part }) => (!toolComplete(part) || waitingForBrowserOutput(part)) && !turn?.resolved.has(part.toolCallId));
  useEffect(() => () => { operation.current?.abort(); }, []);

  function requestBody(turn: Turn) {
    return { model: turn.model, route: turn.route, context: turn.context, providerSettings: turn.providerSettings, hosted: turn.hosted,
      ...(turn.asyncTools && !turn.voiceMessage && { clientAsync: true }),
      resourceReplay: turn.resourceReplay,
      skillDiscoveryCalls: turn.skillDiscovery?.calls,
      memoryCalls: turn.memoryCalls,
      loadHostedSkills: turn.hostedSkills?.load, loadHostedPlugins: turn.hostedPlugins?.load,
      extractAttachments: turn.extractAttachments,
      ...(turn.hostedMcp.length > 0 && { hostedMcp: turn.hostedMcp, agentMcpCredentials: turn.agentMcpCredentials, pluginMcpHeaders: turn.pluginMcpHeaders }),
      tools: turn.requestTools, toolChoice: turn.toolChoice, clientToolSearch: !!turn.toolSearchAgent,
      ...(turn.reasoning && { reasoning: turn.reasoning }), ...(turn.structure && { structure: turn.structure }) };
  }

  // Browser approval is not a result. Continue only after the approved browser calls have finished.
  useEffect(() => {
    if (status === 'error' && turn?.asyncTools) turn.asyncTools.controller.abort();
    if (status === 'error' && turn?.nativeApprovalSubmitting) {
      setToolNotice(mcpOutcomeUnknown);
      setTurn(undefined);
      return;
    }
    if (status !== 'ready' || toolBusy || operation.current || steering.current || dispatching.current || !turn) return;
    if (pending && isProviderInputCall(pending.part)) {
      void answerProviderForm(pending.part);
      return;
    }
    const native = last?.metadata?.[nativeAsyncKey] as NativeAsyncTurn | undefined;
    if (turn.asyncTools && !turn.voiceMessage && native && last?.role === 'assistant') {
      if (isApiChatTurn(turn)) {
        const pending = toolParts.filter(({ part }) => part.state === 'approval-requested');
        const wait = pending.find(({ part }) => toolPartName(part) === turn.asyncTools!.waitName &&
          turn.asyncTools!.hasNativeCall(native, part.toolCallId, turn.asyncTools!.waitName));
        // Wait only joins previously authorized jobs. Record its signed API Chat response
        // without asking the user to re-approve execution of those jobs.
        if (wait?.part.state === 'approval-requested') {
          void addToolApprovalResponse({ id: wait.part.approval.id, approved: true });
          return;
        }
        if (pending.length) return;
      }
      if (!turn.asyncTools.handled.has(native.id)) void continueAsyncTools(turn, last, native);
      return;
    }
    const step = parts.slice(parts.findLastIndex(part => part.type === 'step-start') + 1);
    const programPending = !turn.voiceMessage && openAIProgramContinuation(step, turn.model);
    if (!toolParts.length) {
      if (programPending && !step.some(part => 'toolCallId' in part && !part.providerExecuted)) {
        if ((turn.programContinuations ?? 0) >= 8) {
          setToolNotice('OpenAI did not return a final message within the program continuation limit.');
          setTurn(undefined);
          return;
        }
        turn.programContinuations = (turn.programContinuations ?? 0) + 1;
        void sendMessage(undefined, { body: requestBody(turn) });
        return;
      }
      if (turn.liveClient && last?.role === 'assistant' && last.id !== turn.liveClient.lastId) finishLiveClient(turn, last);
      return;
    }
    if (pending?.video && pending.part.state === 'input-available') {
      void completeVideo(pending.part);
      return;
    }
    if (pending && isApiChatTurn(turn)) {
      const { part, tool, editor } = pending;
      if (isConvertedMcpReview(part) || isProviderMcpApproval(part) || isHostedMcpApproval(part)) return;
      if (waitingForBrowserOutput(part)) {
        if (isSearch(part)) void completeSearch(turn, part);
        else if (editor) void completeEditor(part, editor);
        else if (tool) void completeTool(part, tool);
      } else if (part.state !== 'approval-requested' || (!tool && !editor && !isSearch(part))) {
        setToolNotice('The gateway did not return an approval for this client tool.');
        setTurn(undefined);
      }
      return;
    }
    if (pending?.part.state === 'input-available' && isSearch(pending.part)) {
      void completeSearch(turn, pending.part);
      return;
    }
    if (pending?.part.state === 'input-available' && pending.editor) {
      void completeEditor(pending.part, pending.editor);
      return;
    }
    if (pending?.part.state === 'input-available' && pending.tool) {
      void completeTool(pending.part, pending.tool);
      return;
    }
    if (toolParts.every(({ part }) => toolComplete(part) && !waitingForBrowserOutput(part))) {
        for (const { part } of toolParts) if (isMemoryTool(toolPartName(part))) (turn.memoryCalls ??= new Set()).add(part.toolCallId);
        const choice = continueToolPolicy(turn.toolPolicy, parts, turn.toolProgress);
      if (!turn.hosted) turn.toolChoice = choice;
      if (turn.voiceMessage) {
        voiceRun.current?.session?.continueTools(turn.toolChoice, turn.toolChoice === 'none' && (voiceProtocol === 'live' || voiceProtocol === 'spacexsi'));
        setTurn(undefined);
      } else {
        turn.nativeApprovalSubmitting = toolParts.some(({ part }) => (isNativeMcpApproval(part) || isHostedMcpApproval(part)) && part.approval?.approved === true);
        const callIds = toolParts.flatMap(({ part, tool }) => tool?.source === 'skill' ? [part.toolCallId] : []);
        const body = { ...requestBody(turn), ...(!turn.hosted && last && callIds.length && { skillContinuation: { messageId: last.id, callIds } }) };
        // A trailing user message is safe only when this continuation carries
        // ordinary results. Provider approvals and managed-session results have
        // their own frontier and must be submitted separately.
        const queued = queue[0];
        if (queued && !programPending && !anthropicSandboxContinuation(step, turn.model) && !queuePaused && !chatVoiceRun.current && !turn.hosted && !turn.hostedMcp.length &&
            !managedAgentProvider(turn.model) && !last?.metadata?.responsesMcp &&
            toolParts.every(({ part }) => !part.providerExecuted && !isProviderInputCall(part))) {
          sendQueued(queued, body);
        } else void sendMessage(undefined, { body });
      }
    }
  });

  async function completeVideo(part: Invocation) {
    const target = turn;
    const call = part.callProviderMetadata?.openai?.nativeItem;
    if (!target || target.resolved.has(part.toolCallId) || operation.current || status !== 'ready' || !clientVideoCall(call, part.toolCallId)) return;
    const controller = new AbortController();
    operation.current = controller;
    setToolBusy(true);
    try {
      const { readClientVideo } = await import('./clientVideoRead');
      const output = await readClientVideo(messages, call, controller.signal);
      if (!controller.signal.aborted) {
        target.resolved.add(part.toolCallId);
        await addToolOutput({ tool: String(call.type), toolCallId: part.toolCallId, output });
      }
    } catch {
      if (!controller.signal.aborted) { setToolNotice('The local video read could not be completed.'); setTurn(undefined); }
    } finally {
      if (operation.current === controller) operation.current = null;
      setToolBusy(false);
    }
  }

  async function completeEditor(part: Invocation, editor: 'patch' | 'anthropic' | 'memory') {
    if (!turn || !last || turn.resolved.has(part.toolCallId) || operation.current || status !== 'ready') return;
    const controller = new AbortController();
    turn.resolved.add(part.toolCallId);
    operation.current = controller;
    setToolBusy(true);
    const id = part.toolCallId;
    let preview: MarkdownPreview | undefined;
    const capture = (snapshot: MarkdownPreview) => { preview = snapshot; };
    try {
      if (editor === 'patch') {
        const output = await runApplyPatch(editorFiles, part.input, controller.signal, capture);
        if (!controller.signal.aborted) await addToolOutput({ tool: applyPatchName, toolCallId: id, output });
      } else if (editor === 'memory') {
        let output: { text: string; isError: boolean };
        try {
          if (!scope) throw new Error('Memory is not enabled for this local profile.');
          output = { text: await runMemory(scope, part.input, undefined, controller.signal), isError: false };
        } catch (error) {
          output = { text: error instanceof Error ? error.message : 'Could not access local memory.', isError: true };
        }
        if (!controller.signal.aborted) await addToolOutput({ tool: anthropicMemoryName, toolCallId: id,
          ...(output.isError ? { state: 'output-error' as const, errorText: output.text } : { output: output.text }) });
      } else {
        const cap = textEditor?.max_characters;
        const output = await runAnthropicEditor(editorFiles, part.input, controller.signal, typeof cap === 'number' ? cap : undefined, capture);
        if (!controller.signal.aborted) await addToolOutput({ tool: toolPartName(part)!, toolCallId: id,
          ...(output.isError ? { state: 'output-error' as const, errorText: output.text } : { output: output.text }) });
      }
      if (preview && !controller.signal.aborted) {
        const snapshot = preview;
        setMessages(messages => withEditorMarkdown(messages, last.id, id, snapshot));
      }
    } catch {
      if (!controller.signal.aborted) { setToolNotice('Could not apply the editor result.'); setTurn(undefined); }
    } finally {
      if (operation.current === controller) { operation.current = null; setToolBusy(false); }
    }
  }

  async function completeSearch(target: Turn, part: Invocation) {
    if (target.resolved.has(part.toolCallId) || operation.current) return;
    const google = googleSearchName !== undefined && toolPartName(part) === googleSearchName;
    if (!google && !target.toolSearchAgent) return;
    const controller = new AbortController();
    operation.current = controller;
    setToolBusy(true);
    try {
      const output = google
        ? await searchGoogleClientTools(target.toolSearchAgent, part.input, target.requestTools, googleSearchName, controller.signal)
        : await searchClientTools(target.toolSearchAgent!, part.input, target.requestTools, target.route, target.model, controller.signal);
      controller.signal.throwIfAborted();
      target.resolved.add(part.toolCallId);
      await addToolOutput({ tool: google ? googleSearchName : 'tool_search', toolCallId: part.toolCallId, output });
    } catch {
      if (!controller.signal.aborted) { setToolNotice('Could not complete the tool search.'); setTurn(undefined); }
    } finally {
      if (operation.current === controller) { operation.current = null; setToolBusy(false); }
    }
  }

  async function answerProviderForm(part: Invocation) {
    if (!turn || !last || operation.current || turn.resolved.has(part.toolCallId)) return;
    const form = providerElicitationForm(part);
    if (!form) { setToolNotice('Invalid provider input form.'); setTurn(undefined); return; }
    if (!elicitProvider || !(part.state === 'input-available' || part.state === 'approval-requested' && part.approval.id)) {
      setToolNotice('The provider input request could not be answered.'); setTurn(undefined); return;
    }
    const controller = new AbortController();
    operation.current = controller;
    setToolBusy(true);
    try {
      const output = await elicitProvider(form, { title: 'Provider input', origin: providerInputTool }, controller.signal);
      if (controller.signal.aborted) return;
      turn.resolved.add(part.toolCallId);
      // Decline and cancel are MCP result values, not permission to read/send form data.
      const approval = part.state === 'approval-requested' ? { ...part.approval, approved: true as const } : undefined;
      const answered: Invocation = { ...part, state: 'output-available', approval, output };
      setMessages(current => current.map(message => message.id === last.id ? { ...message,
        parts: message.parts.map(item => 'toolCallId' in item && item.toolCallId === part.toolCallId ? answered : item) } : message));
    } catch {
      if (!controller.signal.aborted) { setToolNotice('Could not apply the provider input result.'); setTurn(undefined); }
    } finally {
      if (operation.current === controller) { operation.current = null; setToolBusy(false); }
    }
  }

  async function completeTool(part: Invocation, tool: ChatTool) {
    if (!turn || !last || turn.resolved.has(part.toolCallId) || operation.current || status !== 'ready') return;
    const controller = new AbortController();
    // The render snapshot can lag behind addToolOutput when message updates are throttled.
    turn.resolved.add(part.toolCallId);
    operation.current = controller; setToolBusy(true);
    try {
      const { output, preview } = await executeTool(turn, part, tool, controller.signal);
      if (controller.signal.aborted) return;
      await applyToolOutput(turn, part.toolCallId, tool, output);
      if (preview && !controller.signal.aborted) {
        const snapshot = preview;
        setMessages(messages => withEditorMarkdown(messages, last.id, part.toolCallId, snapshot));
      }
    } catch {
      if (!controller.signal.aborted && turn.voiceMessage && turn.model.startsWith('phonic/')) {
        await applyToolOutput(turn, part.toolCallId, tool, { error: 'Tool execution failed.' });
      } else if (!controller.signal.aborted) { setToolNotice('Could not apply the tool result.'); setTurn(undefined); }
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        if (!controller.signal.aborted) setToolBusy(false);
      }
    }
  }

  async function executeTool(turn: Turn, part: Invocation, tool: ChatTool, signal: AbortSignal) {
      const controller = { signal };
      let output: unknown;
      let preview: MarkdownPreview | undefined;
      if (tool.source === 'local') {
        const discovery = turn.skillDiscovery;
        if (discovery && tool.definition.name === searchSkillsName) discovery.calls.add(part.toolCallId);
        const pluginId = tool.plugin.id;
        const pluginReady = localToolsSupported && preferences.plugins.includes(pluginId) &&
          localPluginAvailability(pluginId, localPluginCapabilities) === 'enabled';
        const runtime = connection.agentExecution;
        output = await runLocalTool(tool, part.input, { catalog: turn.catalog, signal: controller.signal,
            history: tool.plugin.requiresHistory ? readHistory?.() ?? [] : [],
            activeConversationId: conversation.id,
            saveStructure: pluginReady && pluginId === structurePluginId && structures.ready && !structures.failed ? structures.save : undefined,
            extraction: pluginReady && pluginId === extractionPluginId ? { structures: structures.read, extract: gateway.extract } : undefined,
            agentEditor: pluginReady && pluginId === agentEditorPluginId ? agents?.local : undefined,
            agentRuntime: pluginReady && pluginId === agentRuntimePluginId && runtime && agents ? {
              read: agents.local.read,
              run(definition, input) {
                const modelIds = configuredAgentModels(definition).map(({ id }) => id);
                if (!modelIds.length) throw new Error('Configure a model before running this local agent.');
                return runtime.runAgent({ definition, modelIds }, input, controller.signal);
              },
            } : undefined,
            transcriptFiles: pluginReady && pluginId === googleMultiSpeakerPluginId ? fileLibrary?.editable : undefined,
            transcriptSpeech: pluginReady && pluginId === googleMultiSpeakerPluginId && hasGateway && contentStorage?.speech ? {
              generate: (...args) => gateway.generateSpeech(...args), library: contentStorage.speech, catalog: agentModels?.catalog ?? turn.catalog,
            } : undefined,
            fileLibrary: pluginReady && (pluginId === filesPluginId || pluginId === extractionPluginId) ? fileLibrary?.tools : undefined,
            editorFiles: pluginReady && pluginId === canvasPluginId ? editorFiles : undefined,
            memoryScope: pluginReady && pluginId === memoryPluginId ? scope : undefined,
            captureMarkdown: pluginId === canvasPluginId ? snapshot => { preview = snapshot; } : undefined,
            readLocation: pluginReady && pluginId === localLocationPluginId ? () => readChatGeolocation(controller.signal) : undefined,
            searchConversationText: tool.plugin.requiresHistory ? searchConversationText : undefined,
            deleteConversation: tool.plugin.requiresHistory ? deleteLocalConversation : undefined,
            searchSkills: discovery && ((query, limit) => discovery.search(query, limit, controller.signal)),
            skillEditor: localSkills.ready && tool.plugin.id === skillEditorPluginId ? {
              read: localSkills.read, update: localSkills.update, async readFile(name) {
                if (fileLibrary?.loading) throw new Error('The local file library is still loading.');
                const file = libraryFiles.find(item => item.name === name && !isRemoteFile(item));
                if (!file) throw new Error('Local file not found.');
                const picked = await pickLibraryFile(file, controller.signal);
                controller.signal.throwIfAborted();
                if (!(picked instanceof Blob)) throw new Error('Local file not found.');
                return picked;
              },
            } : undefined,
            searchTools: goal => searchLocalToolCatalog(turn.toolSearchAgent, goal, turn.requestTools,
              turn.model.startsWith('anthropic/') && (isApiChat(turn.route) || turn.route.endpoint === '/v1/messages'), controller.signal),
            searchResources: (serverId, query) => {
              const server = clientResourcesAllowed && allBrowserMcp.find(({ record, discovery }) => record.id === serverId && discovery.hasResources &&
                turn.resourceServers.get(record.id) === record.endpoint && browserConnection(record));
              if (!server) throw new Error('Choose a connected MCP resource server.');
              return searchClientResources(turn.resourceSearchAgent, server, query, controller.signal);
            } });
      } else if (tool.source === 'skill') {
        output = await resolveSkillTool(tool.definition.name, part.input, turn.skills, turn.skillArchives, controller.signal, turn.skillDiscovery);
        if (discoveredSkillTools.some(definition => definition.name === tool.definition.name)) turn.skillDiscovery?.calls.add(part.toolCallId);
      } else if (tool.source === 'mcp-resource') {
        const target = resolveResourceRead(allBrowserMcp, part.input);
        const enabled = clientResourcesAllowed && target && turn.resourceServers.get(target.record.id) === target.record.endpoint;
        const server = enabled ? browserConnection(target.record) : undefined;
        if (!target || !server) output = 'Choose a connected MCP server and an absolute resource URI, with valid paging options if supplied.';
        else try {
          const elicit = clientFormElicitation(target.record) ? elicitProvider : undefined;
          const { contents, nextCursor } = await readMcpResource(server, target.uri, controller.signal, elicit, target);
          output = nextCursor === undefined ? { contents } : { contents, nextCursor };
        } catch (error) { output = mcpFailureOutput(error); }
      } else {
        const matches = ({ id, endpoint }: Pick<typeof tool.tool.server, 'id' | 'endpoint'>) =>
          id === tool.tool.server.id && endpoint === tool.tool.server.endpoint;
        const record = mcpServers.records.find(matches) ?? allBrowserMcp.find(({ record }) => matches(record))?.record;
        const server = record && browserConnection(record);
        if (!server) output = 'MCP is unavailable.';
        else try {
          // A server can request input during any eligible call, independently of tool approval.
          const formElicitation = clientFormElicitation(record ?? tool.tool.server);
          ({ output } = await callMcpTool({ ...tool.tool, server }, part.input, controller.signal, { ...preferences.mcp, formElicitation }, elicitProvider));
        } catch (error) { output = mcpFailureOutput(error); }
      }
      return { output, preview };
  }

  async function continueAsyncTools(turn: Turn, message: ChatMessage, native: NativeAsyncTurn) {
    const run = turn.asyncTools!;
    if (run.signal.aborted || run.handled.has(native.id)) return;
    run.handled.add(native.id);
    const model = turn.asyncModel ?? turn.model;
    const previous = message.metadata?.[nativeAsyncReplayKey] as NativeAsyncReplay | undefined;
    const prior = previous?.model === model && previous?.agent === turn.hosted?.selection.id ? previous : undefined;
    const nativeCalls = native.items.filter(item => item.type === (run.dialect === 'messages' ? 'tool_use' : 'function_call'));
    if (!run.pending && !nativeCalls.length) {
      if (prior) setMessages(current => current.map(entry => entry.id !== message.id ? entry : {
        ...entry, metadata: { ...entry.metadata, [nativeAsyncReplayKey]: { ...prior, items: [...prior.items, ...run.replay(native, [])] } },
      }));
      return;
    }
    const controller = run.controller;
    operation.current = controller; setToolBusy(true);
    try {
      if (run.handled.size > 12 || nativeCalls.length > 16 || run.dialect === 'messages' &&
        (native.stop !== 'tool_use' && native.stop !== 'end_turn'))
        throw new Error('This reply cannot continue the async tool turn.');
      const seen = new Set<string>();
      const plans = nativeCalls.map(item => {
        const id = run.dialect === 'messages' ? item.id : item.call_id;
        if (typeof id !== 'string' || typeof item.name !== 'string' || seen.has(id) || turn.resolved.has(id) || turn.toolProgress.seen.has(id)
          || !run.hasNativeCall(native, id, item.name) || turn.toolChoice === 'none') throw new Error('Invalid async tool call.');
        seen.add(id);
        const api = isApiChatTurn(turn);
        const part = message.parts.find((value): value is Invocation => 'toolCallId' in value && value.toolCallId === id
          && (api ? value.state === 'approval-responded' : value.state === 'input-available') && !value.providerExecuted);
        if (!part) throw new Error('Missing client tool call.');
        if (part.approval?.approved === false) return { id, part, denied: true as const };
        if (item.name === run.waitName) return { id, part, wait: true as const };
        if (item.name === anthropicMemoryName && nativeMemory && scope && run.dialect === 'messages' && item.async !== true)
          return { id, part, memory: true as const };
        const tool = turn.tools.find(tool => tool.definition.name === item.name);
        if (!tool) throw new Error('This async batch contains a tool that is not enabled.');
        const eligible = asyncClientTool(tool) && turn.requestTools.some(tool => tool.name === item.name && tool.async === true && !tool.allowed_callers?.includes('programmatic'));
        const launch = eligible && run.hasNativeCall(native, id, item.name, true);
        if (item.async === true && !launch) throw new Error('The provider returned an unexpected async tool call.');
        const args = eligible ? run.executionInput(part.input, id, launch) : { input: part.input, key: id };
        return { id, part, tool, launch, args };
      });
      const waits = plans.filter(plan => plan.wait);
      if (waits.length > 1 || native.items.some(item => item.type === 'custom_tool_call' || item.type === 'apply_patch_call'
        || item.type === 'mcp_approval_request' || run.dialect === 'messages' && (item.type === 'server_tool_use' || item.type === 'mcp_tool_use')))
        throw new Error('This async batch contains unsupported tool calls.');
      run.validateLaunches(plans.flatMap(plan => plan.launch ? [plan.args.key] : []));
      const earlier = run.earlierIds();
      const results: Record<string, unknown>[] = [];
      const completed: { id: string; output: unknown; error?: string }[] = [];
      for (const plan of plans) {
        if (isMemoryTool(toolPartName(plan.part))) (turn.memoryCalls ??= new Set()).add(plan.id);
        if (plan.denied) { results.push(run.result(plan.id, 'The user declined to run this tool.', 'failed')); continue; }
        if (plan.wait) continue;
        if (plan.memory) {
          try {
            const output = await runMemory(scope!, plan.part.input, undefined, run.signal);
            results.push(run.result(plan.id, output)); completed.push({ id: plan.id, output });
          } catch (error) {
            run.signal.throwIfAborted();
            const text = error instanceof Error ? error.message : 'Could not access local memory.';
            results.push(run.result(plan.id, text, 'failed')); completed.push({ id: plan.id, output: undefined, error: text });
          }
          continue;
        }
        const call = { ...plan.part, input: plan.args.input } as Invocation;
        if (plan.launch) {
          const running = run.launch(plan.id, plan.args.key, signal => executeTool(turn, call, plan.tool, signal).then(result => result.output));
          if (running) results.push(running);
        } else {
          const { output } = await executeTool(turn, call, plan.tool, run.signal);
          run.signal.throwIfAborted();
          const memory = isMemoryTool(toolPartName(plan.part)) && memoryResult(output);
          results.push(run.result(plan.id, memory ? memory.text : JSON.stringify(withoutToolResultMetadata(output)) ?? 'null', memory && memory.isError ? 'failed' : undefined));
          completed.push(memory ? { id: plan.id, output: memory.text, ...(memory.isError && { error: memory.text }) } : { id: plan.id, output });
        }
      }
      const wait = waits[0];
      const { late, completed: finished } = await run.collect(wait && { id: wait.id, input: wait.part.input }, earlier,
        !plans.length || !!wait && (run.dialect === 'responses' || plans.length === 1));
      completed.push(...finished);
      const rendered = new Map(completed.map(result => [result.id, result]));
      const items = run.appendReplay(prior?.dialect === run.dialect ? prior.items : [], native, [...results, ...late]);
      for (const id of seen) { turn.resolved.add(id); turn.toolProgress.seen.add(id); }
      setMessages(current => current.map(entry => ({ ...entry, ...(entry.id === message.id && { metadata: {
        ...entry.metadata, [nativeAsyncReplayKey]: { model, dialect: run.dialect, items, agent: turn.hosted?.selection.id },
      } }), parts: entry.parts.map(part => 'toolCallId' in part && (part.state === 'input-available' || part.state === 'approval-responded' && part.approval.approved)
        && rendered.has(part.toolCallId)
         ? { ...part, ...(rendered.get(part.toolCallId)!.error ? { state: 'output-error' as const, errorText: rendered.get(part.toolCallId)!.error! }
             : { state: 'output-available' as const, output: rendered.get(part.toolCallId)!.output }),
          approval: part.approval && { ...part.approval, approved: true as const } } : part) })));
      await sendMessage(undefined, { body: requestBody(turn) });
    } catch {
      if (!run.signal.aborted) { setToolNotice('Could not continue the async tool turn.'); setTurn(undefined); }
      run.controller.abort();
    } finally {
      if (operation.current === controller) { operation.current = null; setToolBusy(false); }
    }
  }

  async function applyToolOutput(target: Turn, id: string, tool: ChatTool, output: unknown) {
    const memory = isMemoryTool(tool.definition.name) && memoryResult(output);
    if (memory && !target.voiceMessage) return addToolOutput({ tool: tool.definition.name, toolCallId: id,
      ...(memory.isError ? { state: 'output-error' as const, errorText: memory.text } : { output: memory.text }) });
    if (!target.voiceMessage) return addToolOutput({ tool: tool.definition.name, toolCallId: id, output });
    const session = voiceRun.current?.session;
    if (!session) return;
    const result: Invocation = { type: 'dynamic-tool', toolName: tool.definition.name, toolCallId: id, state: 'output-available', input: undefined, output };
    const [filtered] = filterToolOutputContent([{ id: target.voiceMessage, role: 'assistant', parts: [result] }], preferences.toolOutput);
    const part = filtered.parts[0];
    session.toolResult(id, 'output' in part ? part.output : output);
    setMessages(current => current.map(message => message.id !== target.voiceMessage ? message : { ...message,
      parts: message.parts.map(part => part.type === 'dynamic-tool' && (part.state === 'input-available' || part.state === 'approval-responded' && part.approval.approved) && part.toolCallId === id
        ? { ...part, state: 'output-available' as const, output,
          approval: part.state === 'approval-responded' ? { ...part.approval, approved: true as const } : undefined } : part) }));
  }

  function answerTool(approved: boolean) {
    if (!turn || !pending || !last || toolBusy || operation.current || status !== 'ready') return;
    const { part } = pending;
    if (!isApiChatTurn(turn) && !(isResponsesTurn(turn) && isNativeMcpApproval(part))) return;
    if (part.state !== 'approval-requested' || turn.resolved.has(part.toolCallId)) return;
    if (turn.voiceMessage && turn.model.startsWith('phonic/')) {
      // The SDK updates the last message; a live transcript may already have advanced past this call.
      const session = voiceRun.current?.session;
      if (!session) return;
      if (!approved) session.toolResult(part.toolCallId, { error: 'The user declined the tool call.' });
      const answered: Invocation = { ...part, state: 'approval-responded', approval: { ...part.approval, approved } };
      setMessages(rows => rows.map(row => row.id !== turn.voiceMessage ? row : { ...row,
        parts: row.parts.map(item => item.type === 'dynamic-tool' && item.toolCallId === part.toolCallId && item.state === 'approval-requested' ? answered : item) }));
      return;
    }
    if (approved && isConvertedMcpReview(part)) {
      const reviewed = mcpReviewOutput(part);
      if (!reviewed) return;
      turn.resolved.add(part.toolCallId);
      const answered: Invocation = { ...part, state: 'output-available', output: reviewed.output, approval: { ...part.approval, approved: true } };
      setMessages(current => current.map(message => message.id === last.id ? { ...message,
        parts: message.parts.map(item => 'toolCallId' in item && item.toolCallId === part.toolCallId ? answered : item) } : message));
    } else {
      const controller = new AbortController();
      operation.current = controller;
      setToolBusy(true);
      void Promise.resolve(addToolApprovalResponse({ id: part.approval.id, approved })).catch(() => {
        if (!controller.signal.aborted) { setToolNotice('Could not record the tool approval.'); setTurn(undefined); }
      }).finally(() => {
        if (operation.current === controller) { operation.current = null; setToolBusy(false); }
      });
    }
  }

  function selectedHostedSkills() {
    if (!agentHostedMcpRoute || view !== 'chat' || hostedRoute) return;
    return hostedChatSkills(useHostedSkills ? localSkills.skills : [], useHostedSkills ? chatSkills.preferenceSkills : [],
      skillsTool?.execution === 'server' ? skillsTool.skills : undefined);
  }

  function searchAgentFor(role: SearchRole, override?: string): SearchAgent | undefined {
    if (hostedRoute) return;
    const agent = assignedAgent(agents, role);
    const { decision, language } = searchModels(configuredAgentModels(agent), catalog, id => compatibleById.has(id), override);
    if (gateway.hasEndpoint && decision && decisions.selected !== 'off')
      return { decision: { model: decision.id, instructions: agent?.instructions ?? '', endpoint: decisions.selected, gateway } };
    if (agent && language && appAgentTransport)
      return { model: language.id, instructions: agent.instructions, transport: appAgentTransport, context: appAgentContext,
        provider: chatProviderRequest(undefined, language.id) };
  }

  function planClientTools(model: string) {
    const policyNames = new Map(enabledTools.map(tool => [toolPolicyKey(tool), tool.definition.name]));
    const savedPolicy = toolPolicyForTurn(preferences.toolPolicy, new Set(policyNames.keys()));
    const toolPolicy = { ...savedPolicy, stopTools: savedPolicy.stopTools.map(key => policyNames.get(key)!) };
    const requestTools = chatRequestTools(configuredTools);
    const hostedSkills = selectedHostedSkills();
    const providerSettings = hostedRoute ? undefined : agentMode ? agentChatProviderSettings(agentModelOptions)
      : modelProviderSettings(hostedModelSelection?.models ?? [model]);
    const apiProgram = !hostedRoute && model.startsWith('anthropic/') && runRoute.mode === 'gateway' && (() => {
      // Once this conversation has handed a program across executors, native Messages cannot restore that step.
      if (latestMessages.current.some(message => message.parts.some(part => {
        if (part.type !== 'reasoning') return false;
        const step = part.providerMetadata?.anthropic?.nativeMessagesStep;
        return step && typeof step === 'object' && 'model' in step && step.model === model && 'hostedProof' in step;
      }))) return true;
      if (toolPolicy.toolChoice === 'none' || !requestTools.length) return false;
      const gatewayTools = hostedMcp.filter(tool => tool.type !== 'mcp' || tool.execution !== 'server');
      if (!gatewayTools.length && !hostedSkills && !selectedPlugins) return false;
      const nativeTools = chatProviderRequest(providerSettings, model)?.providerMetadata.anthropic?.tools;
      if (!Array.isArray(nativeTools) || !nativeTools.some(tool => tool && typeof tool === 'object' && 'type' in tool &&
        typeof tool.type === 'string' && /^code_execution_\d{8}$/.test(tool.type) && tool.type >= 'code_execution_20260120')) return false;
      return requestTools.some(tool => tool.allowed_callers?.includes('programmatic')) ||
        gatewayTools.some(tool => 'allowed_callers' in tool && tool.allowed_callers?.includes('programmatic'));
    })();
    const agentModels = new Set(hostedSelection?.modelIds);
    const asyncModel = hostedRoute ? agentModels.size === 1 ? [...agentModels][0] : undefined : model;
    const asyncEndpoint = hostedRoute ? hostedRoute.endpoint === '/api/chat' && !hostedSelection?.workflow && !agentToolList(chatAgent?.tools).length
      ? agentTransportEndpoint(chatAgent?.transport) ?? '/v1/responses' : undefined
      : isApiChat(runRoute) ? model.startsWith('anthropic/') ? '/v1/messages' : '/v1/responses' : runRoute.endpoint;
    const dialect = !apiProgram && !voiceProtocol && toolPolicy.toolChoice !== 'none' && !decision && !hostedModelSelection
      && preferences.wait?.enabled && preferences.wait.execution === 'client' && !hostedMcp.length && !hostedSkills && !selectedPlugins
      ? asyncDialect(asyncEndpoint, asyncModel) : undefined;
    const wait: ChatRequestTool | undefined = dialect && { name: asyncWaitName(dialect),
      description: dialect === 'messages' ? 'Wait for a pending tool result.' : 'Wait for selected pending tasks. Their results arrive on the original calls.',
      inputSchema: dialect === 'messages' ? { type: 'object', properties: { timeout_seconds: { type: 'integer' } }, additionalProperties: false } : waitInputSchema };
    for (const definition of requestTools) if (!wait || !enabledTools.some(tool => tool.definition.name === definition.name && asyncClientTool(tool))) delete definition.async;
    return { toolPolicy, requestTools, hostedSkills, providerSettings, apiProgram, dialect, wait, asyncModel };
  }

  function createTurn(model: string): Turn {
    if (attachmentIssue) throw new GatewayError(t(attachmentIssue));
    const seen = new Set(latestMessages.current.flatMap(message => message.parts.flatMap(part => 'toolCallId' in part ? [part.toolCallId] : [])));
    const { toolPolicy, requestTools, hostedSkills, providerSettings, apiProgram, dialect, wait, asyncModel } = planClientTools(model);
    if (wait) {
      if (requestTools.some(tool => tool.name === wait.name)) throw new GatewayError('The Wait name conflicts with a local tool.');
      requestTools.push(wait);
    }
    const asyncTools = dialect ? new ClientAsyncTools(dialect, latestMessages.current, asyncModel, hostedSelection?.id) : undefined;
    return { model, route: apiProgram ? { mode: 'gateway', endpoint: '/api/chat' } : runRoute, tools: enabledTools, context, catalog: runCatalog, skills: chatSkills.local,
      agentChecks: !hostedRoute && !realtimeProtocol ? readAgentChecks(chatAgent?.evaluations) : undefined,
      skillDiscovery: enabledTools.some(tool => tool.definition.name === searchSkillsName)
        ? createSkillDiscovery([...localSkills.read(), ...pluginSkills], skillsOnline ? remoteSkills : undefined,
          searchAgentFor(skillDiscoveryRoleId, skillDiscovery?.model ?? model), skillDiscovery?.allowed_tools?.read_only === true) : undefined,
      hostedSkills,
      hostedPlugins: selectedPlugins,
      pluginMcpHeaders: new Map([...pluginMcpDescriptors].map(([label, { record, descriptorHeaders }]) => [label, { endpoint: record.endpoint, descriptorHeaders }])),
      agentMcpCredentials: Object.fromEntries(hostedDeclarations.flatMap(({ endpoint, server }) => endpoint
        ? [[endpoint, agentMcp.requiresVault(endpoint) || server.authorization != null || (typeof server.headers === 'object' && server.headers !== null && Object.keys(server.headers).length > 0)]] : [])),
      hostedMcp,
      extractAttachments: extraction?.enabled || fileRead?.enabled ? extractionTurn(extraction, gateway.extract, fileRead) : undefined,
      toolPolicy, toolChoice: hostedRoute ? undefined : toolPolicy.toolChoice, toolProgress: { seen, completed: 0 }, resolved: new Set(),
      requestTools, toolSearchAgent,
      resourceSearchAgent: deferredResources ? searchAgentFor(resourceSearchRoleId, resourceSearch?.model) : undefined,
      resourceServers: new Map(resourceServers.map(({ record }) => [record.id, record.endpoint])),
      resourceReplay: { ids: replayResourceServers.map(({ record }) => record.id), names: !hostedRoute && replayResourceServers.length > 0
        ? [
          ...(!clientResourcesAllowed || requestTools.some(tool => tool.name === resourceReadName)
            ? [clientReadResourceName, ...(!(hasHostedServers && hostedResourcesAllowed) ? [readResourceTool.name] : [])] : []),
          ...(!clientResourcesAllowed && searchable && resourceSearch?.enabled && resourceSearch.execution === 'client' ? [clientResourceSearchName] : []),
        ] : [] },
      hosted: hostedRoute && hostedSelection ? { endpoint: hostedRoute.endpoint, selection: hostedSelection, key: agentChat.option?.key } : undefined,
      providerSettings, apiProgram, asyncTools, asyncModel,
      reasoning: !hostedRoute && !voiceProtocol && preferences.reasoning !== 'none' ? preferences.reasoning : undefined,
      structure: !hostedRoute && !realtimeProtocol
        ? readStructureFormat(chatAgent?.responseFormat) ?? structures.read().find(item => item.id === preferences.structureId)?.format : undefined,
      skillArchives: chatSkills.archives.length ? { skills: chatSkills.archives, bundles: new Map() } : undefined };
  }

  function beginTurn(model: string | undefined, prepared = false) {
    setToolNotice('');
    if (agentSelectionDecision && !prepared) {
      setPendingModel(undefined);
      setTurn(undefined);
      return { agentSelection: { ...agentSelectionDecision, prepare(key, signal) {
        return new Promise<object>((resolve, reject) => {
          signal?.throwIfAborted();
          const preparation: AgentSelectionPreparation = { key, complete(body) {
            signal?.removeEventListener('abort', abort);
            if (body instanceof Error) reject(body);
            else resolve(body);
          } };
          const abort = () => {
            setAgentSelectionPreparation(current => current === preparation ? undefined : current);
            reject(signal?.reason);
          };
          signal?.addEventListener('abort', abort, { once: true });
          setWinnerKey(key);
          setAgentSelectionPreparation(preparation);
        });
      } } satisfies AgentSelectionDecision };
    }
    if (!model) throw new GatewayError('No compatible model is available for this agent on the selected route.');
    setPendingModel(decision ? undefined : model);
    const next = createTurn(model);
    setTurn(next);
    const routeDecision = preferences.routeDecision && preferences.decisionExecution === 'client' && !next.hosted && !next.apiProgram && !next.asyncTools &&
      next.route.mode === 'gateway' && !voiceProtocol && !agentTransportEndpoint(chatAgent?.transport)
      ? appDecisionRouter(agents, next.catalog, decisions.selected, selectRouteRoleId) : undefined;
    return { ...requestBody(next), ...(hostedModelSelection ? { hostedModelSelection } : decision && { decision }),
      ...(routeDecision && { routeDecision }) };
  }

  function stopTurn() {
    if (registry.stopClaim(conversation.id)) return;
    if (worldRun.current) { void worldRun.current.stop(); return; }
    if (!turn?.hosted && turn?.route.mode === 'gateway' && turn.model === 'scispace/agent' && (status === 'submitted' || status === 'streaming')) {
      if (cancelPending) return;
      if (queue.length) setQueuePaused(true);
      const target = activeSteeringTarget(true);
      if (!target) { setQueueNotice('Wait for SciSpace to start the task before stopping it.'); return; }
      setCancelPending(true);
      void gateway.steerManagedAgent(target.endpoint, target.model, target.reference, crypto.randomUUID(), undefined, AbortSignal.timeout(20_000))
        .then(confirmed => { if (!confirmed) setQueueNotice('SciSpace did not confirm cancellation.'); })
        .catch(() => setQueueNotice('The agent may still be running.'))
        .finally(() => setCancelPending(false));
      return;
    }
    if (!voiceRun.current && !chatVoiceRun.current) {
      if (queue.length) setQueuePaused(true);
      const target = retryWait === undefined && (status === 'streaming' || toolParts.length > 0) ? activeSteeringTarget() : undefined;
      if (target && !cancelPending) {
        setCancelPending(true);
        const cancel = async () => {
          await steering.current?.done;
          const canceled = await gateway.steerManagedAgent(target.endpoint, target.model, target.reference, crypto.randomUUID(),
            undefined, AbortSignal.timeout(10_000));
          if (!canceled) return; // It was already idle.
        };
        void cancel().catch(() => setQueueNotice('The agent may still be running.')).finally(() => setCancelPending(false));
      }
    }
    if ((status === 'submitted' || status === 'streaming') && turn?.nativeApprovalSubmitting) setToolNotice(mcpOutcomeUnknown);
    operation.current?.abort();
    turn?.asyncTools?.controller.abort();
    operation.current = null;
    setToolBusy(false);
    setTurn(undefined);
    void stop();
    closeChatVoice();
    const run = voiceRun.current;
    if (!run) return;
    if (run.session) { setVoicePhase('closing'); run.session.stop(); }
    else run.controller.abort();
  }

  function pendingReview(): ToolReview | undefined {
    if (!turn || !pending || status !== 'ready') return;
    const { tool, part, editor } = pending;
    if (part.state !== 'approval-requested' || isProviderInputCall(part)) return;
    const name = tool?.source === 'mcp' ? tool.tool.title || tool.tool.remoteName : invocationName(part);
    const details = { id: part.toolCallId, name, input: part.input, disabled: toolBusy || !connection.ready };
    if (isResponsesTurn(turn) && isNativeMcpApproval(part)) return { ...details, kind: 'execution' };
    if (!isApiChatTurn(turn)) return;
    if (isHostedMcpApproval(part)) return { ...details, kind: 'execution' };
    if (isConvertedMcpReview(part)) {
      const reviewed = mcpReviewOutput(part);
      if (reviewed) return { ...details, kind: 'result', ...reviewed };
    }
    if (tool || editor || isSearch(part) || name === turn.asyncTools?.waitName) return { ...details, kind: 'execution' };
  }
  const review = pendingReview();
  const busy = status === 'submitted' || status === 'streaming' || registry.claiming(conversation.id);
  const contextTurn = busy || toolParts.length > 0 ? turn : undefined;
  // Ready can also mean waiting for approval or about to submit a tool continuation.
  const latestReplySettled = status === 'ready' && !toolBusy && !toolParts.length && !turn?.asyncTools?.pending && !voiceRun.current;
  const progress = busy ? retryWait === 429 ? t('Rate limited. Retrying shortly…') : retryWait === 503 ? t('Service busy. Retrying shortly…')
    : deciding === 'agent' ? t('Choosing an agent…') : deciding === 'route' ? t('Choosing a route…')
    : deciding === 'model' ? t('Choosing a model…') : t('Assistant is responding…')
    : toolBusy && turn ? t('Running tool…') : undefined;
  const agentModels = route.mode === 'direct' ? gatewayModels.result : result;
  const skillModels = route.mode === 'direct' ? gatewayModels : models;
  const mediaModels = hasGateway ? agentModels : undefined;
  const microphone = typeof globalThis.navigator?.mediaDevices?.getUserMedia === 'function';
  const capture = { socket: typeof WebSocket !== 'undefined' && typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined',
    peer: typeof RTCPeerConnection !== 'undefined' };
  const dictationTarget = dictateView && transcriptionModelIds.length > 0 && mediaModels && !mediaModels.error && microphone &&
    selectDictationTarget(mediaModels.catalog, transcriptionModelIds, { ...capture, recorder: !!dictationFormat() });
  const voiceTranscriber = !realtimeProtocol && view === 'chat' && !locationIssue && microphone && mediaModels && !mediaModels.error
    ? chatVoiceTranscription(mediaModels.catalog, capture, chatAgent, agentMode ? undefined : transcriptionAgent) : undefined;
  const dictation: ComposerDictation = dictateView ? dictationTarget ? { ...dictationTarget, gateway, scope } : null : undefined;
  const mediaRouter = (view === 'images' || view === 'speech') && mediaModels ? modelDecisionRouter(agents, mediaModels.catalog, decisions.selected) : undefined;
  const vaultUnlock = connection.vaultUnlock;
  const providerKeyRequired = !connection.ready && connection.providerKeyRequired && !!connection.apiKeySettings;
  const notReadyMessage = vaultUnlock || providerKeyRequired ? undefined : connection.emptyMessage;
  const mediaReady = hasGateway && connection.ready;
  const mediaStatus = !hasGateway ? t('No gateway is configured.') : !connection.ready ? notReadyMessage
    : !mediaModels ? t('Loading models…') : mediaModels.error;
  const mediaBlocked = !mediaReady || !!mediaStatus;
  const speechModels = mediaModels?.catalog.filter(isSpeechCatalogModel) ?? [];
  const providerMenu = ((): ProviderMenuOptions | undefined => {
    if (!connection.ready) return;
    if (view === 'chat') return {
      language: { ids: compatible.filter(model => !realtimeProtocolForModel(model)).map(model => model.provider), loading: !result },
      realtime: { ids: compatible.filter(realtimeProtocolForModel).map(model => model.provider), loading: !result },
      agents: connection.agentBackend || agentChat.providers.length ? { ids: agentChat.providers, loading: agentChat.directoryStatus === 'loading' } : undefined,
      skills: remoteSkills,
    };
    if (!mediaView) return;
    const type = view === 'images' ? 'image' : view === 'videos' ? 'video' : view === 'transcriptions' ? 'transcription' : 'speech';
    const mediaCatalog = mediaModels?.catalog ?? [];
    const models = type === 'speech' ? speechModels : type === 'transcription' ? transcriptionPickerModels(mediaCatalog, transcriptions.selected)
      : mediaCatalog.filter(model => model.type === type);
    return { type, models: { ids: models.map(model => model.provider), loading: hasGateway && !mediaModels } };
  })();
  const { models: speechPickerModels, selected: selectedSpeech, setSelectedIds: setSpeechSelection } = useModelPickerSelection(
    view === 'speech' ? speechModels : [], !!mediaRouter, preferences.showVoiceModels, speechModelIds, view === 'speech' ? launch : undefined);
  useEffect(() => { if (view !== 'speech') setSpeechSelection(undefined); }, [view]);
  const speechOverride = speech.selected;
  const inferredSpeechRoute = resolveSpeechRoute(speechOverride, selectedSpeech[0]);
  // A mixed Decisions selection has no effective default until a model wins.
  const menuSpeechRoute = selectedSpeech.every(model => resolveSpeechRoute(speechOverride, model) === inferredSpeechRoute) ? inferredSpeechRoute : undefined;
  const speechModel = view === 'chat' && !locationIssue && speechModelIds.length && mediaModels && !mediaModels.error
    ? resolveModelSelection(speechModels, undefined, false, speechModelIds).selected[0]
    : undefined;
  const agentModelStatus = !connection.ready ? t('Connect to the gateway to browse models. You can still edit this agent.')
    : !agentModels ? t('Loading gateway models…') : agentModels.error;
  const compatibleById = new Map((route.mode === 'direct' ? compatible : textCatalog).map(model => [model.id, model]));
  const toolSearchAgent = searchAgentFor(toolSearchRoleId, localToolSearch ? toolSearch.model : undefined);
  const runResult = fallbackSource ? fallbackModels.result : result;
  const runCatalog = runResult?.catalog ?? [];
  const runCompatible = runRoute.mode === 'direct' ? runCatalog.filter(item => direct?.supports(item.provider, runRoute.endpoint))
    : pickChatCatalogModels(runCatalog);
  const preferred = selected.find(model => !realtimeProtocolForModel(model));
  const gatewayAgent = agentMode && agentRoute?.mode === 'gateway'
    ? browserGatewayAgentModels(chatAgent, runCatalog, runCompatible, preferred) : undefined;
  const browserModel = gatewayAgent ? gatewayAgent.answers[0]?.model
    : agentMode && !hostedRoute ? browserAgentModel(chatAgent, runCompatible, preferred) : undefined;
  const agentModelOptions = gatewayAgent ? gatewayAgent.answers[0]?.configuration
    : browserModel && configuredAgentModels(chatAgent).find(({ id }) => id === browserModel.id);
  const defaultModels = configuredAgentModels(defaultChatAgent);
  const savedProviderSettings = scopedChatPreferences(preferences.providerSettings, selected, runRoute.endpoint);
  const modelProviderSettings = (ids: readonly string[]) => ({ ...appAgentProviderDefaults(defaultModels, ids),
    ...scopedChatPreferences(preferences.providerSettings, selected.filter(model => ids.includes(model.id)), runRoute.endpoint) });
  const baseAgent = agentMode ? chatAgent : undefined;
  const savedArchives = hostedRoute ? agentPluginArchives(baseAgent?.tools, true, 'hosted') : embeddedPlugins;
  const chatConfiguration: ChatConfiguration = {
    baseAgent, tools: baseAgent ? baseAgent.tools : agentToolList(chatAgent?.tools).filter(tool =>
      !tool || typeof tool !== 'object' || !('type' in tool) || tool.type !== 'extraction' && tool.type !== 'file_read'),
    models: baseAgent ? configuredAgentModels(baseAgent) : selected.map(({ id, type, provider }) => {
      const metadata = type === undefined || type === 'language' ? appAgentProviderDefaults(defaultModels, [id])[provider] : undefined;
      const model = { id, ...(type !== undefined && { type }) };
      return metadata ? withAgentProviderOptions(model, metadata) : model;
    }),
    providerSettings: agentMode ? undefined : savedProviderSettings,
    instructions: chatAgent?.instructions?.trim() ? chatAgent.instructions : 'You are a helpful assistant.',
    description: 'Saved chat configuration.',
    transport: hostedRoute ? undefined : agentTransportEndpoint(runRoute.endpoint)?.slice(1),
    localSkills: hostedRoute ? [] : localSkills.skills,
    remoteSkillIds: hostedRoute ? [] : preferences.remoteSkillIds,
    skillCatalog: providerSkills, gateway: hasGateway ? gateway : undefined,
    skillExecution: hostedRoute ? undefined : preferences.skillExecution,
    modelContext: hostedRoute ? undefined : preferences.modelContext,
    defaultMcpElicitation: preferences.mcp.formElicitation,
    mcpRecords: hostedRoute ? [] : mcpSelection.selectedRecords,
    hostedTools: hostedRoute ? [] : [...hostedSearch, ...hostedDateTime, ...hostedDiscovery,
      ...(fileRead?.enabled ? [agentFileRead(fileRead)] : []),
      ...(extraction?.enabled ? [agentExtraction(extraction)] : [])],
    plugins: activeAgentPlugins,
    pluginArchives: [...savedArchives.client, ...savedArchives.hosted],
    hasHostedPluginArchives: savedArchives.hosted.length > 0,
    pluginExecution,
  };
  const canSaveChatConfiguration = (!agentMode || !!baseAgent) &&
    (hostedRoute || localSkills.ready && agentPlugins.ready) && hasChatConfiguration(chatConfiguration);
  async function saveChatConfiguration(kind: ChatSaveKind, name: string): Promise<ChatSaveResult> {
    if (!canSaveChatConfiguration) throw new Error('There is no chat configuration to save.');
    if (attachmentIssue) throw new Error(t(attachmentIssue));
    if (kind === 'agent' && extraction?.enabled && !Object.keys(extraction.fields ?? {}).length)
      throw new Error(t('Choose a compatible Structure for Extraction.'));
    if (kind === 'plugin' && agentPlugins.items.some(item => item.manifest.name === name)) {
      throw new Error('A plugin with this name is already installed.');
    }
    if (kind === 'agent') {
      if (!agents) throw new Error('The agent library is not available.');
      if (agents.local.read().some(({ definition }) => definition.name.trim().toLowerCase() === name.toLowerCase())) {
        throw new Error('An agent with this name already exists.');
      }
    }
    if (kind === 'plugin') {
      const { plugin, omitted } = await pluginFromChat(name, chatConfiguration);
      await agentPlugins.save(plugin);
      return { omitted, sessionOnly: !scope };
    }
    const definition = await agentFromChat(name, chatConfiguration);
    agents!.local.create(definition);
    return { sessionOnly: !scope || !!agents!.notice };
  }
  const workflowRequest = activeWorkflow && !agentChat.loadingDefinition
    ? hostedWorkflowSelection(activeWorkflow, agentChat.selection, workflowLead, agentSelectionModel, preferred) : undefined;
  const hostedSelection = activeWorkflow ? workflowRequest?.selection
    : hostedRoute && agentChat.option ? hostedAgentSelection(agentChat.option, preferred) : undefined;
  const modelId = agentMode ? hostedSelection?.id ?? browserModel?.id : selected[0]?.id;
  const socketVoice = voiceProtocol === 'orbitali' || voiceProtocol === 'fourhz' || voiceProtocol === 'google' || voiceProtocol === 'spacexsi' || voiceProtocol === 'opperai' || voiceProtocol === 'palabraai' || voiceProtocol === 'soniox' ||
    voiceProtocol === 'phonic' || voiceProtocol === 'cartesia' || voiceProtocol === 'smallestai' || voiceProtocol === 'suissespeech' || voiceProtocol === 'superagentslabs';
  const geminiThinking = voiceProtocol === 'google-interactions' || (voiceProtocol === 'google' && modelId === gemini4Live);
  const builtInVoiceSettings = voiceProtocol === 'orbitali' || voiceProtocol === 'phonic' || voiceProtocol === 'fourhz' || voiceProtocol === 'live' || voiceProtocol === 'realtime' || voiceProtocol === 'google' || voiceProtocol === 'google-interactions' || voiceProtocol === 'spacexsi' || voiceProtocol === 'suissespeech' || voiceProtocol === 'voicelab' ? voiceProtocol : undefined;
  const canUseVoice = voiceProtocol === 'google' ? globalThis.isSecureContext === true && typeof WebSocket !== 'undefined'
    && (modelId === roboticsModel || typeof AudioContext !== 'undefined') : microphone && (socketVoice ? capture.socket : capture.peer);
  const voiceAgents = (agents?.entries ?? []).filter(({ definition }) => !!browserAgentModel(definition, textCatalog));
  const totalCost = useMemo(() => conversationCost(messages), [messages]);
  const contextUsage = preferences.showContextSize ? latestContextUsage(messages, agentMode ? browserModel ? [browserModel] : [] : selected) : undefined;
  const welcomeAgent = assignedAgent(agents, welcomeRoleId);
  const welcomeModels = configuredAgentModels(welcomeAgent).filter(({ type }) => type !== 'decision');
  const welcomeModel = welcomeModels.find(({ id }) => compatibleById.has(id));
  const welcomeInstructions = welcomeAgent?.instructions;
  const apiChatAgent = isApiChat(route);
  const schemaAgent = assignedAgent(agents, structureRoleId);
  const schemaModel = configuredAgentModels(schemaAgent).find(({ id, type }) => type !== 'decision' && compatibleById.has(id));
  const structureAgent = preferences.plugins.includes(structurePluginId) && schemaAgent && schemaModel && appAgentTransport && connection.ready
    ? createStructureAgent({ model: schemaModel.id, instructions: schemaAgent.instructions, transport: appAgentTransport,
      context: appAgentContext, provider: apiChatAgent || schemaModel.id.startsWith('anthropic/') ? agentProviderRequest(schemaModel) : undefined }) : undefined;
  const welcomeRequest = useMemo(() => !agentMode && welcomeModel && welcomeInstructions && appAgentTransport
    ? { model: welcomeModel.id, instructions: welcomeInstructions, transport: appAgentTransport, context: appAgentContext,
      provider: apiChatAgent || welcomeModel.id.startsWith('anthropic/') ? agentProviderRequest(welcomeModel) : undefined }
    : undefined, [agentMode, welcomeModel, welcomeInstructions, appAgentTransport, appAgentContext, apiChatAgent]);

  function prepareName() {
    const agent = assignedAgent(agents, conversationNameRoleId);
    const model = configuredAgentModels(agent).find(({ id, type }) => type !== 'decision' && compatibleById.has(id));
    if (agent && model && appAgentTransport) {
      nameRequest.current = { model: model.id, instructions: agent.instructions, transport: appAgentTransport, context: appAgentContext,
        provider: apiChatAgent || model.id.startsWith('anthropic/') ? agentProviderRequest(model) : undefined };
    }
  }
  useEffect(() => {
    // Persist the submitted user turn and the terminal (including manually stopped) transcript.
    // Do not write on every text delta, or save an empty new chat.
    if (messages === saved.current) return;
    // A fast stream can publish the first delta before React observes submitted.
    // Make the user turn reachable from history without committing partial output.
    const submitted = status === 'streaming' ? messages.findLastIndex(message => message.role === 'user') : -1;
    if (status === 'streaming' && (submitted < 0 || saved.current?.[submitted]?.id === messages[submitted].id)) return;
    const storable = (message: ChatMessage) => (message.parts.length || hasRealtimeUsage(message)) && !message.metadata?.omnioProvisional;
    const committed = (submitted < 0 ? messages : messages.slice(0, submitted + 1)).filter(storable);
    const previous = saved.current?.filter(storable) ?? [];
    if (committed.length === previous.length && previous.every((message, i) => message === committed[i])) return;
    saved.current = submitted < 0 ? messages : committed;
    onPersist({ ...conversation, messages: committed,
      metadata: { ...conversation.metadata, model: pendingModel ?? modelId, updatedAt: new Date().toISOString() } }, nameRequest.current);
  }, [messages, status, conversation, pendingModel, modelId, onPersist]);
  const agentRouter = gatewayAgent && gatewayAgent.answers.length > 1 ? gatewayAgent.router : undefined;
  const hasDecisions = view === 'chat' && agentMode ? !!agentSelectionModel || !!agentRouter : agents?.config.roles?.some(({ id }) => id === selectModelRoleId);
  const agentSelectionDecision = agentMode && agentRoute?.mode !== 'direct' && !activeWorkflow && canDecideAgent && selectorAgent && agentSelectionModel && decisions.selected !== 'off' && agentChat.selection.length > 1
    ? { choice: { endpoint: decisions.selected, model: agentSelectionModel, instructions: selectorAgent.instructions,
      choices: agentChat.selection.map(({ key: value, name, definition, description }) => ({ value,
        description: JSON.stringify({ name, description: definition?.description ?? description, tags: definition?.tags,
          models: configuredAgentModels(definition).map(({ id }) => id) }) })) },
    names: new Map(agentChat.selection.map(({ key, name }) => [key, name])) } : undefined;
  const agentChoice = gatewayAgent && agentRouter && decisions.selected !== 'off'
    ? chatModelDecision({ endpoint: decisions.selected, model: agentRouter.id, instructions: agentModelDecisionInstructions },
      gatewayAgent.answers.map(({ model }) => model)) : undefined;
  const modelChoice = realtimeProtocol ? undefined : chatModelDecision(router, selected);
  const decision: TurnDecision | undefined = agentChoice && gatewayAgent && chatAgent ? { choice: agentChoice, agent: { context: chatAgent,
    settings: new Map(gatewayAgent.answers.map(({ model, configuration }) => [model.id, agentChatProviderSettings(configuration)])) } }
    : modelChoice && { choice: modelChoice, settings: new Map(modelChoice.choices.map(({ value }) => [value, modelProviderSettings([value])])) };
  // The hosted contract routes catalog models, not agents with per-candidate settings or managed sessions.
  // A model listed for both Decisions and chat can be the selector and an answer candidate.
  const hostedModelSelection: HostedModelSelection | undefined = preferences.decisionExecution === 'hosted' && modelChoice &&
    runRoute.mode === 'gateway' && (runRoute.endpoint === '/api/chat' || runRoute.endpoint === '/v1/responses') &&
    selected.every(({ id }) => !managedAgentProvider(id))
    ? { model: modelChoice.model, models: modelChoice.choices.map(({ value }) => value) } : undefined;
  const routesLocked = busy || !!voicePhase || !!worldPhase || toolBusy || cancelPending || turn?.asyncTools?.pending === true || (status === 'ready' && toolParts.length > 0);
  const awaitingInput = !!inputDialog || !!review || (status === 'ready' && !!pending && isProviderInputCall(pending.part));
  const continuing = status === 'ready' && turn && !turn.voiceMessage && (openAIProgramContinuation(
    parts.slice(parts.findLastIndex(part => part.type === 'step-start') + 1), turn.model) || !!evaluatedReply);
  const phase = awaitingInput ? 'input' : routesLocked || continuing || steered.length || queue.length && !queuePaused && status !== 'error'
    ? 'running' : undefined;
  // Publish after the persistence effect, so the final transcript is committed
  // before the registry drops a detached controller.
  useEffect(() => { registry.update(runtime, route, preferences, phase); }, [registry, runtime, route, preferences, phase, status, messages]);
  const toolCapabilities = hostedRoute ? { namespaces: false, options: false } : chatToolCapabilities(runRoute, modelId);
  const providerModels = agentMode ? [] : selected.filter(model => !realtimeProtocolForModel(model));
  const providerFallbacks = Object.assign({}, ...Array.from(activeChatProviders(providerModels).values(), models =>
    appAgentProviderDefaults(defaultModels, models.map(({ id }) => id)))) as ProviderChatSettings;
  const effectiveProviderSettings = { ...providerFallbacks, ...savedProviderSettings };
  // Badges describe tools the request transport actually forwards, not form availability.
  const providerToolModels = providerModels.filter(model => isApiChat(route) || route.endpoint === '/v1/responses' && (model.provider === 'openai' || model.provider === 'openrouter') ||
    route.endpoint === '/v1/messages' && model.provider === 'anthropic' || supportsScopedChatOptions(model.provider, route.mode === 'direct' ? route.endpoint : undefined));
  const providerTools = voiceProtocol ? [] : chatProviderTools(effectiveProviderSettings, providerToolModels,
    !!toolSearchAgent || hostedMcp.some(tool => tool.type === 'tool_search'));
  // A plugin and its bundled skills and servers do not count toward saving as a Plugin.
  const standaloneMcp = new Set([...connectedMcp.map(({ record }) => record.endpoint), ...agentHostedServers.map(server => server.server_url),
    ...preferenceMcp.map(server => server.server_url)]);
  const standaloneSkillCount = standaloneSkills.local.filter(skill => skill.enabled).length + standaloneSkills.archives.length +
    (selectedHostedSkills()?.preview.length ?? 0);
  const saveConnectionCount = standaloneMcp.size + standaloneSkillCount;
  const activeSettingsCounts = {
    modelContext: standaloneMcp.size + attachedPluginMcp.length,
    plugins: browserPlugins.length + (selectedPlugins?.preview.length ?? 0),
  };
  const wait = preferences.wait;
  const resourceReadPreference = resourceReadSettings;
  const badges: ComposerBadge[] = [
    ...(hostedRoute ? [] : attachedMcp)
      .map(({ record }) => ({ key: `mcp:${record.id}`, label: record.title, icon: 'mcp' as const,
      artwork: <CatalogMark name={record.title} icons={mcpArtworkUrls(composerMcpRegistry.get(record.endpoint), mcpArtworkScheme)}
        compact fallback={<ChatIcon name="mcp" />} />,
      remove: () => mcpSelection.set(record, false) })),
    ...attachedPluginMcp.map(({ record, pluginId, name }) => ({ key: `mcp:${record.id}`, label: record.title, icon: 'mcp' as const,
      artwork: <CatalogMark name={record.title} icons={mcpArtworkUrls(composerMcpRegistry.get(record.endpoint), mcpArtworkScheme)}
        compact fallback={<ChatIcon name="mcp" />} />,
      disabled: routesLocked, remove: () => removePluginItem(pluginId, 'mcp', name) })),
    ...(!agentMode && view === 'chat' && !voiceProtocol && fileRead?.enabled ? [{ key: 'hosted:file_read', label: t('File read'), icon: 'tool' as const,
      disabled: routesLocked, remove: () => onPreferences({ ...preferences, fileRead: { ...fileRead, enabled: false } }) }] : []),
    ...(!agentMode && view === 'chat' && !voiceProtocol && extraction?.enabled ? [{ key: 'hosted:extraction', label: t('Extraction'), icon: 'tool' as const,
      disabled: routesLocked, remove: () => onPreferences({ ...preferences, extraction: { ...extraction, enabled: false } }) }] : []),
    ...(!agentMode && view === 'chat' && !voiceProtocol && wait?.enabled ? [{ key: 'tool:wait', label: t('Wait'), icon: 'tool' as const,
      disabled: routesLocked, remove: () => onPreferences({ ...preferences, wait: { ...wait, enabled: false } }) }] : []),
    ...(!agentMode && view === 'chat' && !voiceProtocol && resourceReadPreference?.enabled ? [{ key: 'tool:resource-read', label: t('Read resources'),
      icon: 'tool' as const, disabled: routesLocked,
      remove: () => onPreferences({ ...preferences, resourceRead: { ...resourceReadPreference, enabled: false } }) }] : []),
    ...localPlugins.flatMap<ComposerBadge>(plugin => {
      const badge = { key: `tool:${plugin.id}`, label: t(plugin.label), icon: 'tool' as const };
      if (plugin.id === localDateTimePluginId) {
        return !agentMode && view === 'chat' && !voiceProtocol && dateTime?.enabled ? [{ ...badge, disabled: routesLocked,
          remove: () => onPreferences({ ...preferences, dateTime: { ...dateTime, enabled: false } }) }] : [];
      }
      const kind = chatSearchKinds.find(kind => chatSearchPlugins[kind] === plugin.id);
      if (kind) {
        const settings = searchSettings[kind];
        return searchAvailable[kind] && settings?.enabled ? [{ ...badge, disabled: routesLocked,
          remove: () => onPreferences({ ...preferences, search: { ...preferences.search, [kind]: { ...settings, enabled: false } } }) }] : [];
      }
      return enabledTools.some(tool => tool.source === 'local' && tool.plugin === plugin) ? [{ ...badge,
        remove: () => onPreferences({ ...preferences, plugins: preferences.plugins.filter(id => id !== plugin.id) }) }] : [];
    }),
    ...(gatewayRoute ? localSkills.skills.filter(skill => skill.enabled).map(skill => ({ key: `skill:${skill.id}`,
      label: defaultSkillVersion(skill).metadata.name, icon: 'docs' as const,
      remove: () => localSkills.update(items => items.map(item => item.id === skill.id ? { ...item, enabled: false } : item)),
    })) : []),
    ...chatSkills.preferenceSkills.map(skill => ({ key: `remote-skill:${skill.id}`, label: skill.name, icon: 'docs' as const,
      remove: () => onPreferences({ ...preferences, remoteSkillIds: preferences.remoteSkillIds.filter(id => id !== skill.id) }),
    })),
    ...pluginSkillItems.map(({ pluginId, pluginName, skill, name }) => ({ key: `skill:${skill.id}`, label: `${pluginName} · ${name}`, icon: 'docs' as const,
      disabled: routesLocked, remove: () => removePluginItem(pluginId, 'skill', name) })),
    ...[...browserPluginSelection.flatMap(({ source, selection }) => selection.state !== 'off' ? [source] : []),
      ...(pluginExecution === 'hosted' ? activeAgentPlugins : [])].map(plugin => ({ key: `plugin:${plugin.id}`, label: pluginTitle(plugin.manifest), icon: 'plugins' as const,
      disabled: routesLocked, remove: () => setAgentPlugin(plugin.id, false) })),
    ...providerTools.map(tool => {
      const provider = chatProviderLabel(tool.provider) ?? tool.provider;
      const name = tool.label ? t(tool.label) : t('Tool');
      const prefixed = name.toLowerCase().startsWith(`${provider.toLowerCase()} `);
      const shortName = prefixed ? name.slice(provider.length + 1).trimStart() : '';
      return { key: `provider-tool:${tool.provider}:${tool.index}`, icon: 'tool' as const,
        label: shortName ? t(shortName[0].toUpperCase() + shortName.slice(1)) : name,
        removeName: prefixed ? provider + name.slice(provider.length) : `${provider} ${name}`, disabled: routesLocked,
        artwork: <CatalogMark provider={tool.provider} name={provider} compact fallback={<ChatIcon name="tool" />} />,
        remove: () => onPreferences({ ...preferences, providerSettings: { ...preferences.providerSettings,
          [tool.provider]: removeNativeTool(effectiveProviderSettings, tool)[tool.provider] ?? {} } }) };
    }),
  ];
  const requiredMcpMissing = missingMcp.some(({ server }) => server.required === true);
  const configReady = !!modelId && !restoringSkills && !connectingMcp && !invalidHostedMcp && !requiredMcpMissing && !attachmentIssue;
  const chatReady = connection.ready && (!!agentSelectionDecision || configReady) &&
    (!agentMode || (!!agentRoute && !agentChat.checking && !agentChat.loadingDefinition)) &&
    (!voiceProtocol || canUseVoice);
  const canSend = chatReady && !routesLocked && !resolvingLaunch && !cancelling;
  const canSchedule = !!contentStorage && !messages.length && !realtimeProtocol && !voicePhase && !worldPhase;
  const draftSchedule = canSchedule ? schedule : undefined;
  const rule = draftSchedule && encodeSchedule(draftSchedule);
  const scheduled = rule ? occurrence(rule) : scheduling.next;
  const invalidTime = !!rule && (!scheduled || scheduled.first <= Date.now());

  async function cancelSchedule() {
    const record = scheduling.record;
    if (!record) { setSchedule(undefined); return; }
    setCancelling(true);
    try { await scheduling.change({ ...record, metadata: { ...record.metadata, schedule: undefined,
      scheduleLast: undefined, scheduleRoute: undefined } }, record); }
    catch { /* The storage notice owns the error. */ }
    finally { setCancelling(false); }
  }

  useEffect(() => {
    const { record, next } = scheduling;
    if (!scheduling.due || !record || !next || !canSend || !modelId || realtimeProtocol || queue.length ||
        steered.length || operation.current || registry.snapshot().has(record.id)) return;
    const opening = record.messages.find(item => item.role === 'user');
    const agent = record.metadata?.scheduleRoute?.agent;
    if (!opening || (agent ? !agentMode || agentChat.option?.key !== agent : agentMode || modelId !== record.metadata?.model)) return;
    const repeat = next.frequency !== 'Once';
    const claimed = { ...record, metadata: { ...record.metadata, schedule: repeat ? record.metadata?.schedule : undefined,
      scheduleRoute: repeat ? record.metadata?.scheduleRoute : undefined, scheduleLast: repeat ? next.at : undefined } };
    void registry.startScheduled(runtime, route, preferences, () => scheduling.change(claimed, record), () => {
      // The SDK submits its existing last user message when no message is supplied.
      const reuse = record.metadata?.scheduleLast === undefined && messages.at(-1)?.id === opening.id;
      void sendMessage(reuse ? undefined : { role: 'user', parts: opening.parts,
        metadata: { timestamp: new Date().toISOString() } }, { body: beginTurn(modelId) })
        .catch(() => { /* The transcript owns transport errors. */ });
    }).catch(() => { /* The storage notice owns claim failures. */ });
  });
  const textChatActive = connection.ready && !realtimeProtocol && !voicePhase && !worldPhase && !cancelPending && view === 'chat' && !locationIssue;
  const canSendWhileBusy = textChatActive && routesLocked && !registry.claiming(conversation.id);
  const worldAvailable = typeof RTCPeerConnection !== 'undefined' && globalThis.isSecureContext === true;
  const worldReady = attached && worldProtocol && worldAvailable && connection.ready && view === 'chat' && !locationIssue;
  useEffect(() => { if (!worldReady) void worldRun.current?.stop('interrupted'); }, [worldReady, gateway]);

  function submitWorld(text: string): string | undefined {
    const prompt = text.trim();
    if (!validWorldText(prompt)) return 'Enter a world prompt of up to 16 KiB.';
    if (!worldReady || !modelId) return 'The realtime world is unavailable.';
    const user: ChatMessage = { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: prompt }],
      metadata: { timestamp: new Date().toISOString() } };
    if (worldRun.current) {
      if (!worldRun.current.steer(prompt)) return 'Wait for the world to start or for the last steering message to take effect.';
      setMessages(current => [...current, user]);
      return;
    }
    if (routesLocked) return 'Wait for the current response to finish.';
    setPendingModel(modelId);
    const id = crypto.randomUUID();
    const activity = (output: WorldOutput): ChatMessage => ({ id, role: 'assistant', metadata: user.metadata && { ...user.metadata, model: modelId },
      parts: [{ type: 'dynamic-tool', toolCallId: id, toolName: worldTool, state: 'output-available', input: { prompt }, output }] });
    const update = (output: WorldOutput, metadata?: ChatMessage['metadata']) => setMessages(current => current.map(message => message.id === id
      ? { ...activity(output), metadata: { ...message.metadata, ...metadata } } : message));
    setMessages(current => [...current, user, activity(worldOutput('connecting'))]);
    setWorldPhase('connecting');
    setWorldDetail(undefined);
    worldRun.current = startWorldRun({ id, prompt, budget: remainingWorldInlineBytes(latestMessages.current),
      connect: signal => gateway.connectWorld(modelId, signal), update, phase: setWorldPhase,
      report: message => setWorldDetail({ id, message }),
      finish: (output, metadata) => { update(output, metadata); worldRun.current = undefined; setWorldPhase(undefined); } });
  }

  // Route-dependent hooks (including MCP discovery and skills) must observe the
  // winning definition before taking the same snapshot as a single-agent turn.
  useLayoutEffect(() => {
    if (!agentSelectionPreparation || agentChat.loadingDefinition || restoringSkills || connectingMcp || (!hostedRoute && !runResult && agentRoute)) return;
    const { key, complete } = agentSelectionPreparation;
    setAgentSelectionPreparation(undefined);
    if (!connection.ready || key !== agentChat.option?.key || !configReady || !modelId) {
      complete(new GatewayError(attachmentIssue ? t(attachmentIssue) : requiredMcpMissing || invalidHostedMcp
        ? 'The selected agent’s required MCP servers are unavailable.'
        : 'No compatible model is available for this agent on the selected route.'));
    } else complete(beginTurn(modelId, true));
  });

  function submitChat(parts: ChatMessage['parts'], id?: string) {
    if ((!modelId && !agentSelectionDecision) || realtimeProtocol) return;
    // Spoken replies already belong to the foreground voice session.
    if (!chatVoiceRun.current && !registry.start(runtime, route, preferences)) return;
    if (!latestMessages.current.length && !agentMode) prepareName();
    return sendMessage({ id, role: 'user', parts, metadata: { timestamp: new Date().toISOString() } }, { body: beginTurn(modelId) });
  }

  function activeSteeringTarget(cancelOnly = false) {
    if (!turn || turn.hosted || turn.route.mode !== 'gateway' || !(cancelOnly && turn.model === 'scispace/agent') &&
        !turn.catalog.some(model => model.id === turn.model && model.tags.includes('steering'))) return;
    const provider = managedAgentProvider(turn.model);
    if (!provider && !turn.model.startsWith('omnara/agent/')) return;
    // Kimi emits a receipt on every accepted turn. A historical receipt can
    // refer to an older run while the current request is still opening.
    const history = provider === 'moonshot' || provider === 'scispace' ? latestMessages.current.slice(-1) : latestMessages.current;
    const reference = managedSessionReference(history, turn.model, provider);
    if (reference) return { reference, endpoint: turn.route.endpoint, model: turn.model };
  }

  function sendQueued(message: ChatMessage, body: object) {
    dispatching.current = true;
    setQueue(items => items.filter(item => item.id !== message.id));
    void sendMessage({ id: message.id, role: 'user', parts: message.parts, metadata: message.metadata }, { body })
      .catch(() => { /* The transcript owns transport errors after submission. */ })
      .finally(() => { dispatching.current = false; wakeQueue(value => value + 1); });
  }

  useEffect(() => {
    if (status === 'error') setQueuePaused(true);
  }, [status]);

  useEffect(() => {
    if (voiceRun.current || chatVoiceRun.current || steering.current || dispatching.current && !busy) return;
    const idle = !busy && !toolBusy && !toolParts.length && !operation.current;
    if (idle && steered.length) {
      // Do not insert user rows while the SDK is updating its active assistant
      // message. These inputs already live in the provider session.
      setMessages(current => {
        const at = current.at(-1)?.role === 'assistant' ? current.length - 1 : current.length;
        return [...current.slice(0, at), ...steered, ...current.slice(at)];
      });
      setSteered([]);
      return;
    }
    const head = queue[0];
    if (!head || queuePaused || !textChatActive) return;
    if (idle && canSend && (modelId || agentSelectionDecision)) {
      sendQueued(head, beginTurn(modelId));
      return;
    }
    if (status !== 'streaming' || deciding || steeringRetry.current !== undefined || !head.parts.every(part => part.type === 'text')) return;
    const target = activeSteeringTarget();
    const text = head.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n\n');
    if (!target || !text.trim() || new TextEncoder().encode(text).length > 512 * 1024) return;
    const controller = new AbortController();
    const done = gateway.steerManagedAgent(target.endpoint, target.model, target.reference, head.id, text,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])).then(accepted => {
      if (!accepted) {
        // No provider input was sent. The run can still be starting or it can
        // have just ended. Recheck only while it is still streaming.
        steeringRetry.current = window.setTimeout(() => { steeringRetry.current = undefined; wakeQueue(value => value + 1); }, 600);
        return;
      }
      setQueue(items => items.filter(item => item.id !== head.id));
      setSteered(items => [...items, { ...head, metadata: { ...head.metadata, steeredModel: target.model } }]);
    }).catch(() => {
      if (controller.signal.aborted) return;
      // A lost response is not proof of failure; never resend it as a new turn.
      setQueue(items => items.filter(item => item.id !== head.id));
      setSteered(items => [...items, { ...head, metadata: { ...head.metadata, steeredModel: target.model } }]);
      setQueuePaused(true);
      setQueueNotice('The agent did not confirm delivery. The message was not resent.');
    }).finally(() => {
      if (steering.current?.controller === controller) steering.current = null;
      if (!controller.signal.aborted) wakeQueue(value => value + 1);
    });
    steering.current = { controller, done };
  });

  const linkedModelUnavailable = !!chatLaunch?.modelId && !pickerModels.some(model => model.id === chatLaunch.modelId);
  const launchBlocked = chatLaunch?.modelId && (agentMode || selected.length !== 1 || modelId !== chatLaunch.modelId) ? unavailableLinkedModel
    : voiceProtocol ? linkedPromptNeedsInput
    : worldProtocol ? 'The linked prompt is ready. Start Realtime to generate the world.'
    : !modelId ? noLinkedPromptModel
    : agentMode || messages.length || !chatReady ? 'The linked prompt was not sent automatically. Send it manually when ready.' : undefined;
  const launchNotice = useLaunchPrompt(chatLaunch,
    connection.ready && !!result && !result.error && !resolvingLaunch && !routesLocked && !restoringSkills && !connectingMcp,
    prompt => { void submitChat([{ type: 'text', text: prompt }]); }, launchBlocked, voiceProtocol && voiceProtocol !== 'google' ? undefined : setLinkedDraft);

  function closeChatVoice() {
    const run = chatVoiceRun.current;
    if (!run) return;
    chatVoiceRun.current = undefined;
    if (run.finish) { drainingVoice.current.add(run); run.finish.abort(); }
    else run.controller.abort();
    run.output?.close();
    setVoicePhase(undefined);
    setVoicePreview('');
  }

  function startChatVoice() {
    if (!voiceTranscriber || !canSend || chatVoiceRun.current || voiceRun.current) return;
    const speech = chatVoiceSpeech(speechModels, chatAgent, agentMode ? undefined : speechAgent);
    const run: ChatVoiceRun = { controller: new AbortController(), queue: [], hearing: false,
      output: speech && createChatVoiceOutput(gateway, speech, scope) };
    chatVoiceRun.current = run;
    const { signal } = run.controller;
    setVoiceNotice('');
    setVoiceMuted(false);
    setVoicePhase('connecting');
    // Providers with terminal usage may drain after Stop, but never submit the remaining draft.
    const finish = new AbortController();
    const saved = /^(reson8|fourhz|vatistech|duudlaga|voicelab)\//.test(voiceTranscriber.id) ? dictationLiveOptions(scope, voiceTranscriber.id)?.native : undefined;
    void runMicrophone(gateway, voiceTranscriber.id, transcriptionVoiceOptions(voiceTranscriber, saved), {
      signal, stop: finish.signal, ready: (setMuted, drainUsage) => {
        if (!signal.aborted) { if (drainUsage) run.finish = finish; run.setMuted = setMuted; setVoicePhase('active'); }
      }, update: () => {}, usage: metadata => {
        if (chatVoiceRun.current === run || drainingVoice.current.has(run)) publishVoice({ id: crypto.randomUUID(), role: 'assistant', parts: [], metadata }, voiceTranscriber.id);
      },
    }, {
      speechStarted: () => {
        run.hearing = true;
        run.output?.interrupt();
        if (run.reply) run.reply.silent = true;
      },
      preview: text => {
        run.hearing = !!text;
        if (text) {
          run.output?.interrupt();
          if (run.reply) run.reply.silent = true;
        }
        setVoicePreview(text);
      },
      turn: text => {
        run.output?.interrupt();
        if (run.reply) run.reply.silent = true;
        if (run.queue.length >= 8) { setVoiceNotice('Wait for the assistant before speaking again.'); return; }
        run.queue.push(text);
        updateVoiceQueue(count => count + 1);
      },
    }).catch(error => {
      if (signal.aborted || chatVoiceRun.current !== run) return;
      setVoiceNotice(errorMessage(error, 'The voice session ended.'));
      closeChatVoice();
    }).finally(() => {
      if (chatVoiceRun.current === run) closeChatVoice();
      drainingVoice.current.delete(run);
    });
  }

  // This uses the same pending tools/approval state as typed chat, including
  // continuations. Keep queued speech out of history until actually submitted.
  useEffect(() => {
    const run = chatVoiceRun.current;
    if (!attached || !run || voicePhase !== 'active' || view !== 'chat' || locationIssue || !connection.ready) return;
    const reply = run.reply;
    if (busy) {
      // Interrupt only when tools are explicitly disabled. A hosted/approved
      // operation might not be visible yet and must follow the normal flow.
      if (run.queue.length && reply && !reply.interrupted && turn?.toolChoice === 'none' && !turn.hosted && !turn.nativeApprovalSubmitting) {
        reply.interrupted = true;
        void stop();
      }
      return;
    }
    if (!chatReady || toolBusy || toolParts.length || operation.current) return;
    if (reply) {
      if (!reply.settled) return;
      run.reply = undefined;
      const user = messages.findIndex(message => message.id === reply.userId);
      if (status === 'ready' && user >= 0 && !reply.silent && !run.hearing && !run.queue.length && last?.role === 'assistant' && messages.indexOf(last) > user) {
        const text = last.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n\n').trim();
        if (text) void run.output?.speak(text).catch(error => {
          if (chatVoiceRun.current === run && !(error instanceof DOMException && error.name === 'AbortError')) {
            setVoiceNotice(errorMessage(error, 'Could not play this message.'));
          }
        });
      }
    }
    const text = run.queue.shift();
    if (!text) return;
    const next = { userId: crypto.randomUUID(), settled: false, silent: false };
    run.reply = next;
    void submitChat([{ type: 'text', text }], next.userId)?.catch(() => { /* Chat displays transport errors. */ }).finally(() => {
      next.settled = true;
      if (chatVoiceRun.current === run) updateVoiceQueue(count => count + 1);
    });
  });

  function publishVoice(message: ChatMessage, model: string) {
    const withMetadata = { ...message, metadata: { timestamp: new Date().toISOString(), ...(message.role === 'assistant' && { model }), ...message.metadata } };
    setMessages(current => {
      const previous = current.find(row => row.id === message.id);
      return (voiceProtocol === 'soniox' || voiceProtocol === 'phonic') && !message.parts.length ? current.filter(row => row.id !== message.id)
        : previous ? current.map(row => row.id === message.id ? { ...withMetadata,
          parts: !message.parts.length && hasRealtimeUsage(message) ? row.parts : message.parts,
          metadata: { ...previous.metadata, ...message.metadata } } : row) : [...current, withMetadata];
    });
  }

  function finishLiveClient(target: Turn, message: ChatMessage) {
    const client = target.liveClient;
    if (!client || client.finished) return;
    client.finished = true;
    const text = message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').trim();
    voiceRun.current?.session?.comment(client.id, text || 'The delegated request produced no text reply.');
    setTurn(undefined);
  }

  async function startVoice() {
    if (!modelId || !voiceProtocol || !canSend || voiceRun.current) return;
    setVoiceNotice(''); setToolNotice(''); setVoiceMuted(false);
    const preferencesVoice = preferences.realtimeSettings;
    const liveClient = voiceProtocol === 'live' && preferencesVoice?.live?.mode === 'client';
    const agent = voiceAgents.find(entry => entry.key === preferencesVoice?.live?.clientAgent)?.definition;
    const target = agent ? browserAgentModel(agent, textCatalog) : textCatalog.find(model => model.id === preferencesVoice?.live?.clientModel);
    if (liveClient && !target) { setVoiceNotice('Choose a Client model or agent in OpenAI settings.'); return; }
    const nativeTurn = createTurn(modelId);
    const functions = nativeTurn.toolChoice === 'none' ? [] : nativeTurn.requestTools.map(tool => ({
      type: 'function', name: tool.name, description: tool.description, parameters: tool.inputSchema,
    })).filter(tool => /^[\w-]{1,64}$/.test(tool.name));
    const history = voiceHistory(messages);
    const instructions = nativeTurn.context ? requestContextText(nativeTurn.context).join('\n\n') : undefined;
    if (!messages.some(message => message.parts.length)) prepareName();
    setPendingModel(modelId);
    const run: VoiceRun = { controller: new AbortController() };
    voiceRun.current = run;
    setVoicePhase('connecting');
    const current = () => voiceRun.current === run;
    let pendingVoiceTools: string | undefined;
    const cancelTools = (messageId: string) => {
      if (!current() || messageId !== pendingVoiceTools) return;
      operation.current?.abort(); operation.current = null;
      setToolBusy(false); setTurn(undefined);
      setMessages(current => current.map(message => message.id === messageId ? { ...message,
        parts: message.parts.map(part => part.type === 'dynamic-tool' && (part.state === 'input-available' || part.state === 'approval-requested' || part.state === 'approval-responded' && part.approval.approved)
          ? { ...part, state: 'output-error', errorText: 'The voice session ended or interrupted this tool call.',
            approval: part.state === 'approval-responded' ? { ...part.approval, approved: true as const } : undefined } : part) } : message));
      pendingVoiceTools = undefined;
    };
    const closed = () => {
      if (!current()) return;
      if (pendingVoiceTools) cancelTools(pendingVoiceTools);
      voiceRun.current = undefined;
      operation.current?.abort(); operation.current = null;
      setVoicePhase(undefined); setTurn(undefined); setToolBusy(false); setVoicePreview('');
      void stop();
      setMessages(messages => messages.filter(message => message.parts.length || hasRealtimeUsage(message)));
    };
    try {
      const events: VoiceCallbacks = {
          publish: message => { if (current()) publishVoice(message, modelId); },
          tools: (message, calls) => {
            if (!current()) return;
            pendingVoiceTools = message.id;
            const review = voiceProtocol === 'phonic';
            setTurn({ ...nativeTurn, route: { mode: 'gateway', endpoint: review ? '/api/chat' : '/v1/responses' }, voiceMessage: message.id,
              resolved: new Set(), toolProgress: { seen: new Set(), completed: 0 } });
            publishVoice({ ...message, parts: [...message.parts, ...calls.map(({ id, name, input }): Invocation => ({
              type: 'dynamic-tool', toolName: name, toolCallId: id, input,
              ...(review ? { state: 'approval-requested' as const, approval: { id: crypto.randomUUID() } } : { state: 'input-available' as const }),
            }))] }, modelId);
          },
          cancelTools,
          delegate: id => {
            if (!current() || !target) return;
            const next = createTurn(target.id);
            next.route = { mode: 'gateway', endpoint: '/api/chat' };
            if (agent?.instructions) next.context = { ...next.context, chatInstructions: agent.instructions };
            const provider = chatProviderForModel(target.id);
            const model = configuredAgentModels(agent).find(item => item.id === target.id);
            const options = model && agentProviderOptions(model);
            next.providerSettings = provider && options ? { [provider]: options } : preferences.providerSettings;
            next.liveClient = { id, lastId: latestMessages.current.findLast(message => message.parts.length || !hasRealtimeUsage(message))?.id, finished: false };
            setTurn(next);
            void sendMessage(undefined, { body: requestBody(next) });
          },
          closed,
          failure: error => {
            if (!current()) return;
            setVoiceNotice(error.name === 'NotAllowedError' ? 'Microphone permission or playback was blocked.'
              : error.name === 'NotFoundError' ? 'No microphone was found.' : error instanceof GatewayError || !(error instanceof DOMException)
                ? error.message : 'The voice session ended.');
            closed();
          },
      };
      let voice: VoiceSession;
      if (voiceProtocol === 'phonic') {
        const { startPhonicVoice } = await import('./phonicVoice');
        const available = new Set(nativeTurn.tools.map(tool => tool.definition.name));
        const tools = functions.filter(tool => available.has(tool.name) && nativeTurn.requestTools.some(definition => definition.name === tool.name &&
          (!definition.allowed_callers || definition.allowed_callers.includes('direct'))));
        voice = await startPhonicVoice(gateway, modelId, run.controller.signal, events, {
          native: preferencesVoice?.phonic, instructions, tools, disableTools: nativeTurn.toolChoice === 'none',
          maxCalls: nativeTurn.toolPolicy.maxToolCalls, stopTools: nativeTurn.toolPolicy.stopTools,
          preview: text => { if (current()) setVoicePreview(text); }, notice: text => { if (current()) setVoiceNotice(text); },
        });
      } else if (voiceProtocol === 'soniox') {
        const { startOmnioVoice } = await import('./omnioVoice');
        const available = new Map(nativeTurn.tools.map(tool => [tool.definition.name, tool]));
        const automatic = nativeTurn.toolChoice === 'none' ? [] : nativeTurn.requestTools.filter(tool => available.has(tool.name) &&
          (!tool.allowed_callers || tool.allowed_callers.includes('direct')));
        const native = preferencesVoice?.soniox;
        voice = await startOmnioVoice(gateway, {
          native: nativeTurn.toolChoice === 'none' ? { ...native, tools: [] } : native, instructions, messages,
          tools: automatic.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema })),
          maxCalls: nativeTurn.toolPolicy.maxToolCalls, stopTools: nativeTurn.toolPolicy.stopTools,
          preview: text => { if (current()) setVoicePreview(text); },
          notice: text => { if (current()) setVoiceNotice(text); },
          async execute({ id, name, input }, signal) {
            const tool = available.get(name);
            if (!current() || !tool) throw new Error('The tool is not enabled.');
            signal.throwIfAborted();
            const part = { type: 'dynamic-tool', toolName: name, toolCallId: id, state: 'input-available', input } as const;
            const { output } = await executeTool(nativeTurn, part, tool, signal);
            const [filtered] = filterToolOutputContent([{ id, role: 'assistant', parts: [{ ...part, state: 'output-available', output }] }], preferences.toolOutput);
            const filteredPart = filtered.parts[0];
            return { output, wire: 'output' in filteredPart ? filteredPart.output : output };
          },
        }, run.controller.signal, events);
      } else if (voiceProtocol === 'fishaudio') {
        const { startFishAudioVoice } = await import('./fishAudioVoice');
        const available = new Map(nativeTurn.tools.map(tool => [tool.definition.name, tool]));
        const automatic = nativeTurn.toolChoice === 'none' ? [] : functions.filter(tool => available.has(tool.name) &&
          nativeTurn.requestTools.some(definition => definition.name === tool.name && (!definition.allowed_callers || definition.allowed_callers.includes('direct'))));
        const toolNames = new Set(automatic.map(tool => tool.name));
        voice = await startFishAudioVoice(gateway, modelId, run.controller.signal, events, toolNames, undefined, async ({ id, name, input }, signal) => {
          const tool = available.get(name);
          if (!current() || !tool || !toolNames.has(name)) throw new Error('The tool is not enabled.');
          signal.throwIfAborted();
          const part = { type: 'dynamic-tool', toolName: name, toolCallId: id, state: 'input-available', input } as const;
          const { output } = await executeTool(nativeTurn, part, tool, signal);
          const [filtered] = filterToolOutputContent([{ id, role: 'assistant', parts: [{ ...part, state: 'output-available', output }] }], preferences.toolOutput);
          const filteredPart = filtered.parts[0];
          return 'output' in filteredPart ? filteredPart.output : output;
        });
      } else if (voiceProtocol === 'suissespeech') {
        const { startSuisseSpeechVoice } = await import('./suisseSpeechVoice');
        const available = new Map(nativeTurn.tools.map(tool => [tool.definition.name, tool]));
        const automatic = nativeTurn.toolChoice === 'none' ? [] : functions.filter(tool => available.has(tool.name) &&
          nativeTurn.requestTools.some(definition => definition.name === tool.name && (!definition.allowed_callers || definition.allowed_callers.includes('direct'))));
        voice = await startSuisseSpeechVoice(gateway, modelId, {
          native: preferencesVoice?.suissespeech, instructions, tools: automatic,
          preview: text => { if (current()) setVoicePreview(text); },
          notice: text => { if (current()) setVoiceNotice(text); },
          async execute({ id, name, input }, signal) {
            const tool = available.get(name);
            if (!current() || !tool) throw new Error('The tool is not enabled.');
            signal.throwIfAborted();
            const part = { type: 'dynamic-tool', toolName: name, toolCallId: id, state: 'input-available', input } as const;
            const { output } = await executeTool(nativeTurn, part, tool, signal);
            const [filtered] = filterToolOutputContent([{ id, role: 'assistant', parts: [{ ...part, state: 'output-available', output }] }], preferences.toolOutput);
            const filteredPart = filtered.parts[0];
            return 'output' in filteredPart ? filteredPart.output : output;
          },
        }, run.controller.signal, events);
      } else if (voiceProtocol === 'fourhz') {
        const { startAmphion } = await import('./amphionVoice');
        const available = new Map(nativeTurn.tools.map(tool => [tool.definition.name, tool]));
        const selectedTools = functions.filter(f => available.has(f.name) && nativeTurn.requestTools.some(t => t.name === f.name &&
          (!t.allowed_callers || t.allowed_callers.includes('direct'))));
        voice = await startAmphion(gateway, modelId, run.controller.signal, events, { instructions, ...preferencesVoice?.fourhz },
          text => { if (current()) setVoicePreview(text); }, selectedTools, async (id, name, input, signal) => {
            const tool = available.get(name);
            if (!current() || !tool) throw new Error('Unavailable tool.');
            const part = { type: 'dynamic-tool', toolName: name, toolCallId: id, state: 'input-available', input } as const;
            const { output } = await executeTool(nativeTurn, part, tool, signal);
            const [filtered] = filterToolOutputContent([{ id, role: 'assistant', parts: [{ ...part, state: 'output-available', output }] }], preferences.toolOutput);
            const value = filtered.parts[0];
            return 'output' in value ? value.output : output;
          });
      } else if (voiceProtocol === 'voicelab') {
        const { startLison } = await import('./lisonVoice');
        voice = await startLison(gateway, modelId, run.controller.signal, events, preferencesVoice?.voicelab);
      } else if (voiceProtocol === 'db60') {
        const { startDb60Voice } = await import('./db60Voice');
        voice = await startDb60Voice(gateway, modelId, run.controller.signal, events, preferencesVoice?.db60);
      } else if (voiceProtocol === 'superagentslabs') {
        const { startSuperAgentsVoice } = await import('./superAgentsVoice');
        voice = await startSuperAgentsVoice(gateway, modelId, run.controller.signal, events);
      } else if (voiceProtocol === 'orbitali') {
        const { startOrbitaliVoice } = await import('./orbitaliVoice');
        voice = await startOrbitaliVoice(gateway, modelId, run.controller.signal, events, preferencesVoice?.orbitali);
      } else if (voiceProtocol === 'telenow') {
        const { startTelenowVoice } = await import('./telenowVoice');
        voice = await startTelenowVoice(gateway, modelId, run.controller.signal, events, text => { if (current()) setVoicePreview(text); });
      } else if (voiceProtocol === 'retellai') {
        const { startRetellVoice } = await import('./retellVoice');
        voice = await startRetellVoice(gateway, modelId, run.controller.signal, events);
      } else if (voiceProtocol === 'hamsa') {
        const { startHamsaVoice } = await import('./hamsaVoice');
        voice = await startHamsaVoice(gateway, modelId, run.controller.signal, events, text => { if (current()) setVoicePreview(text); });
      } else if (voiceProtocol === 'whissle') {
        const { startWhissleVoice } = await import('./whissleVoice');
        voice = await startWhissleVoice(gateway, modelId, run.controller.signal, events, text => { if (current()) setVoicePreview(text); });
      } else if (voiceProtocol === 'pyai') {
        const { startPyAIOmniVoice } = await import('./pyaiOmniVoice');
        voice = await startPyAIOmniVoice(gateway, modelId, instructions, run.controller.signal, events,
          text => { if (current()) setVoicePreview(text); });
      } else if (voiceProtocol === 'cartesia' || voiceProtocol === 'smallestai') {
        const { startAgentVoiceSocket } = await import('./agentVoiceSocket');
        const available = new Set(nativeTurn.tools.map(tool => tool.definition.name));
        const automatic = nativeTurn.toolChoice === 'none' ? [] : nativeTurn.requestTools.filter(tool => available.has(tool.name) &&
          (!tool.allowed_callers || tool.allowed_callers.includes('direct')));
        voice = await startAgentVoiceSocket(gateway, modelId, voiceProtocol, run.controller.signal, events, new Set(automatic.map(tool => tool.name)));
      } else if (voiceProtocol === 'opperai' || voiceProtocol === 'palabraai') {
        const { startProviderVoiceSocket } = await import('./providerVoiceSocket');
        const available = new Map(nativeTurn.tools.map(tool => [tool.definition.name, tool]));
        const automatic = functions.filter(tool => available.has(tool.name) && nativeTurn.requestTools.some(definition =>
          definition.name === tool.name && (!definition.allowed_callers || definition.allowed_callers.includes('direct')))).slice(0, 32);
        const toolNames = new Set(automatic.map(tool => tool.name));
        voice = await startProviderVoiceSocket(gateway, modelId, voiceProtocol === 'opperai'
          ? { provider: voiceProtocol, instructions, tools: automatic, async execute({ id, name, input }, signal) {
            const tool = available.get(name);
            if (!current() || !tool || !toolNames.has(name)) throw new Error('The tool is not enabled.');
            signal.throwIfAborted();
            const part = { type: 'dynamic-tool', toolName: name, toolCallId: id, state: 'input-available', input } as const;
            const { output } = await executeTool(nativeTurn, part, tool, signal);
            const [filtered] = filterToolOutputContent([{ id, role: 'assistant', parts: [{ ...part, state: 'output-available', output }] }], preferences.toolOutput);
            const filteredPart = filtered.parts[0];
            return 'output' in filteredPart ? filteredPart.output : output;
          } }
          : { provider: voiceProtocol, languages: { source: translationLanguages.source.trim(), target: translationLanguages.target.trim() } }, run.controller.signal, events);
      } else if (voiceProtocol === 'google-interactions') {
        const { startGeminiLiveVoice } = await import('./geminiLiveVoice');
        const available = new Map(nativeTurn.tools.map(tool => [tool.definition.name, tool]));
        const declared = functions.filter(tool => available.has(tool.name) && nativeTurn.requestTools.some(definition =>
          definition.name === tool.name && (!definition.allowed_callers || definition.allowed_callers.includes('direct'))));
        voice = await startGeminiLiveVoice(gateway, modelId, {
          history, instructions, tools: declared, reasoning: preferences.reasoning, speech: googleLiveSpeech(preferencesVoice?.google ?? {}),
          async execute({ id, name, input }, signal) {
            const tool = available.get(name);
            if (!current() || !tool) throw new Error('The tool is not enabled.');
            signal.throwIfAborted();
            const part = { type: 'dynamic-tool', toolCallId: id, toolName: name, state: 'input-available', input } as const;
            const { output } = await executeTool(nativeTurn, part, tool, signal);
            const [filtered] = filterToolOutputContent([{ id, role: 'assistant', parts: [{ ...part, state: 'output-available', output }] }], preferences.toolOutput);
            const filteredPart = filtered.parts[0];
            return { output, wire: 'output' in filteredPart ? filteredPart.output : output };
          },
        }, run.controller.signal, events);
      } else if (voiceProtocol === 'google' || voiceProtocol === 'spacexsi') {
        const setup = socketVoiceSetup(voiceProtocol, modelId, preferencesVoice, history, instructions, functions, nativeTurn.toolChoice !== 'none', preferences.reasoning);
        voice = await startSocketVoiceConversation(gateway, modelId, setup, run.controller.signal, events, catalogTokenRates(modelId, selected));
      } else {
        const session = voiceProtocol === 'live' ? liveSession(preferencesVoice?.live, history, instructions, functions, nativeTurn.toolChoice)
          : realtimeSession(preferencesVoice?.realtime, instructions, functions, nativeTurn.toolChoice);
        const vad = preferencesVoice?.realtime?.vad;
        voice = await startVoiceConversation({ gateway, model: modelId, protocol: voiceProtocol, session, history, liveClient,
          ttl: preferencesVoice?.realtime?.tokenTtl, signal: run.controller.signal,
          videoInput: selected[0]?.tags.includes('video'),
          manual: voiceProtocol === 'realtime' ? vad === null ? 'commit' : vad?.create_response === false ? 'respond' : undefined : undefined,
          transcription: preferencesVoice?.realtime?.transcription !== null, exposeInput: true,
          toolNames: new Set(functions.map(tool => tool.name)), events, rates: id => catalogTokenRates(id, [...selected, ...textCatalog]) });
      }
      if (current()) {
        run.session = voice;
        setVoiceMuted(!!voice.setMicrophone);
        setVoicePhase('active');
        if (microphone && capture.socket && voice.setMicrophone) setNativeMicrophone(run, true);
      }
    } catch (error) {
      if (current()) { setVoiceNotice(errorMessage(error, 'Could not start the voice session.')); closed(); }
    }
  }

  function setNativeMicrophone(run: VoiceRun, enabled: boolean) {
    setVoiceNotice('');
    void run.session?.setMicrophone?.(enabled, active => { if (voiceRun.current === run) setVoiceMuted(!active); })
      .catch(error => { if (voiceRun.current === run) setVoiceNotice(errorMessage(error, 'Microphone access is unavailable.')); });
  }

  useEffect(() => {
    if (!voicePhase || attached && view === 'chat' && !locationIssue && connection.ready) return;
    voiceRun.current?.controller.abort();
    if (chatVoiceRun.current) stopTurn();
  }, [voicePhase, attached, view, locationIssue, connection.ready]);

  useEffect(() => {
    if (status !== 'error' || !turn?.liveClient || turn.liveClient.finished) return;
    turn.liveClient.finished = true;
    voiceRun.current?.session?.comment(turn.liveClient.id, 'The delegated request failed.');
    setTurn(undefined);
  }, [status, turn]);
  const routeMenu = pageRouteMenu(view, {
    chat: connection.account ? { selected: route, gateway: hasGateway, direct: direct && directEndpoints &&
      (selected.some(realtimeProtocolForModel) ? [] : directModelRoutes(directEndpoints, selected, direct.supports)), disabled: routesLocked, onSelect: onRoute } : undefined,
    agents: agentMode ? { selected: agentRoute, agents: !!connection.agentExecution, hosted: agentChat.hosted, gateway: hasGateway, direct: direct && directEndpoints &&
      directAgentRoutes(directEndpoints, chatAgent, direct.supports, preferred),
      disabled: routesLocked, onSelect: next => { setWinnerKey(undefined); agentChat.setRoute(next); } } : undefined,
    decisions: connection.account && hasGateway && hasDecisions ? decisions : undefined,
    images: hasGateway ? images : undefined,
    transcriptions: hasGateway ? transcriptions : undefined,
    speech: hasGateway ? { ...speech, selected: menuSpeechRoute } : undefined,
  });
  const modelsLoading = connection.ready && !result;
  const showModelPickerSkeleton = !agentMode && !messages.length && modelsLoading;
  const modelStatus = !connection.ready ? notReadyMessage : showModelPickerSkeleton ? null : resolvingLaunch ? t('Loading models…') : agentMode
    ? agentChat.checking ? t('Connecting to the agent backend…')
      : !agentRoute ? t('No chat route is available for agents.')
      : !agentChat.options.length ? t('Create an agent in Agents to start chatting.')
      : !agentChat.option ? null
      : agentChat.loadingDefinition ? t('Loading agent…')
      : !hostedRoute && !chatAgent ? t('This hosted agent has no browser-readable definition.')
      : !hostedRoute && !runResult ? t('Loading models…')
      : !hostedRoute && runResult?.error ? runResult.error
      : workflowRequest?.issue ? t(workflowRequest.issue)
      : !modelId && !agentSelectionDecision && agentChat.option ? t('No compatible model is available for this agent on the selected route.') : null
    : !result ? t('Loading models…') :
    result.error ?? (linkedModelUnavailable && !launchNotice ? t(unavailableLinkedModel) : !pickerModels.length ? route.mode === 'direct' ? t('No models for this Direct route. Check your provider keys or choose another route.')
      : t('No compatible models are available. Check the gateway and its provider credentials.') : null);

  const displayedMessages = useMemo(() => [...messages, ...steered, ...queue], [messages, steered, queue]);
  const queuedIds = useMemo(() => new Set(queue.map(message => message.id)), [queue]);
  const modelFavorites = useMemo(() => new Set(preferences.favoriteModelKeys), [preferences.favoriteModelKeys]);
  const agentFavorites = useMemo(() => new Set(preferences.favoriteAgentKeys), [preferences.favoriteAgentKeys]);
  const skillFavorites = useMemo(() => new Set(preferences.favoriteSkillKeys), [preferences.favoriteSkillKeys]);
  const toggleModelFavorite = (key: string) => onPreferences({ ...preferences, favoriteModelKeys: toggleFavorite(preferences.favoriteModelKeys, key) });
  const toggleAgentFavorite = (key: string) => onPreferences({ ...preferences, favoriteAgentKeys: toggleFavorite(preferences.favoriteAgentKeys, key) });
  const toggleSkillFavorite = (key: string) => onPreferences({ ...preferences, favoriteSkillKeys: toggleFavorite(preferences.favoriteSkillKeys, key) });
  const canPickSkills = !worldProtocol && view === 'chat' && !hostedRoute;
  const skillChoices = useChatSkillChoices({ active: canPickSkills, open: skillsOpen && canPickSkills, gateway: gatewayRoute,
    scope: gateway.historyScope, local: localSkills, remote: remoteSkills, selected: preferences.remoteSkillIds, favorites: skillFavorites,
    onSelected: remoteSkillIds => onPreferences({ ...preferences, remoteSkillIds }),
    plugins: pluginSkillItems.map(({ pluginId, pluginName, skill, name }) => ({ skill, pluginName,
      remove: () => removePluginItem(pluginId, 'skill', name) })) });
  useEffect(() => { if (!canPickSkills) setSkillsOpen(false); }, [canPickSkills]);
  const modelFavoriteControls = { keys: modelFavorites, onToggle: toggleModelFavorite, container: menuContainer };
  const chatPicker = view === 'chat' && !locationIssue;
  const connectionAction = (view === 'chat' || mediaView || view === 'models' || view === 'mcp') && (vaultUnlock
    ? { label: t('Unlock vault'), icon: 'lock' as const, busy: vaultUnlock.busy, open: vaultUnlock.open }
    : providerKeyRequired ? { label: t('Add provider key'), icon: 'providers' as const, busy: false, open: () => onSettings('api-keys') }
    : undefined);
  if (!attached) return null;
  return <div ref={setMenuContainer} className="chat-shell" data-nav={nav ? 'expanded' : 'collapsed'} data-view={view}>
    <ChatNavigation appName={appName} expanded={nav} history={history} active={view === 'chat' && !locationIssue ? conversation.id : ''} runs={runs}
        searchHistory={searchHistory} account={connection.account} container={menuContainer} view={view} onView={onView}
        pinnedViews={preferences.pinnedViews} onToggleViewPin={(key) => onPreferences({ ...preferences,
          pinnedViews: preferences.pinnedViews.includes(key) ? preferences.pinnedViews.filter(view => view !== key) : [...preferences.pinnedViews, key] })}
        toggle={toggleNav} onNew={onNew} onOpen={onSwitch}
        onPin={onPin} onDelete={onDelete} transfer={transfer} onSettings={onSettings} routes={routeMenu} providers={providerMenu} />
      <header className="chat-toolbar" hidden={!connectionAction && view !== 'chat' && view !== 'agents' && view !== 'skills' && view !== 'plugins' && view !== 'structure' && view !== 'mcp' && view !== 'files' && !mediaView && !connection.signIn}>
        {(chatPicker || mediaView || connectionAction) && <div className="chat-toolbar-start">
          {chatPicker && <div className="chat-picker-bar">
            {agentModeEnabled && <ChatModeButtons agentMode={agentMode} disabled={routesLocked} onChange={setAgentMode} />}
            {agentMode ? <>
              <AgentChatPicker options={agentChat.pickerOptions} selected={agentChat.selection} multiple={agentChat.multiple} loading={agentChat.checking} favorites={agentFavorites}
                disabled={routesLocked} onChange={keys => { setWinnerKey(undefined); agentChat.select(keys); }} />
              <SelectionFavorites kind="agents" favorites={agentFavorites} onToggle={toggleAgentFavorite} container={menuContainer}
                items={agentChat.selection.map(({ key, name }) => ({ key, name, detail: key }))} />
            </> : showModelPickerSkeleton ? <>
              <span className="chat-model-picker-skeleton" role="status" aria-label={t('Loading models...')} />
              <ModelSelectionFavorites selected={selected} favorites={modelFavoriteControls} />
            </> : <ModelPicker providerType="chat" models={pickerModels} selected={selected} multiple={!!router} clearable favorites={modelFavoriteControls}
                loading={modelsLoading} disabled={routesLocked} onChange={ids => {
                  setVoiceNotice('');
                  const added = ids.find(id => !selected.some(model => model.id === id));
                  if (added && pickerModels.some(model => model.id === added && realtimeProtocolForModel(model))) setSelectedIds([added]);
                  else if (realtimeProtocol && added) setSelectedIds([added]);
                  else setSelectedIds(ids);
                }} />}
          </div>}
          {mediaView && <div className="chat-image-toolbar" ref={setMediaToolbar} />}
          {connectionAction && <Button className="chat-toolbar-connection-action" type="button" variant="subtle" aria-haspopup="dialog"
            aria-label={connectionAction.label} title={connectionAction.label} disabled={connectionAction.busy} onClick={connectionAction.open}>
            <ChatIcon name={connectionAction.icon} />
          </Button>}
        </div>}
        {connection.signIn && <div className="chat-account">{connection.signIn}</div>}
        {(view === 'agents' || view === 'skills' || view === 'plugins' || view === 'structure' || view === 'mcp' || view === 'files') && <div ref={setCatalogToolbar} />}
      </header>
      {locationIssue && <main className="catalog-main"><div className="catalog-content">
        <p role="status">{t(locationIssue)}</p>
        {storageIssue && <p role="status">{t(storageIssue)}</p>}
        {!connection.ready && notReadyMessage && <p>{notReadyMessage}</p>}
      </div>
      </main>}
      <main className="chat-main" data-empty={!messages.length} hidden={view !== 'chat' || !!locationIssue}>
        <ChatBackdrop />
        <WorldRunContext.Provider value={{ detail: worldDetail,
          live: worldRun.current && worldPhase ? { run: worldRun.current, phase: worldPhase } : undefined }}>
        {displayedMessages.length ? <Transcript messages={displayedMessages} queued={queuedIds} showMessageTokens={preferences.showMessageTokens}
          showProviderLogo={preferences.showProviderLogo} showMetrics={preferences.showMetrics} showDecisions={preferences.showDecisions}
          gateway={gateway} speechModel={chatVoiceRun.current ? undefined : speechModel} speechRoute={resolveSpeechRoute(speechOverride, speechModel)} scope={scope} menuContainer={menuContainer}
           latestReplySettled={latestReplySettled}
           pendingReply={(busy || toolBusy || pending || voicePhase && turn?.voiceMessage) && last?.role === 'assistant' ? last.id : undefined} /> : null}
        </WorldRunContext.Provider>
        <div className="chat-column chat-dock">
           {!messages.length && !locationIssue && <WelcomeHeading request={welcomeRequest} discovering={!agentMode && modelsLoading && welcomeModels.length > 0} />}
           {storageIssue && !locationIssue && <div className="chat-notice" role="status">{t(storageIssue)}</div>}
           {launchNotice && <p className="chat-notice" role="status">{t(launchNotice)}</p>}
           {modelStatus && !locationIssue && <div className="chat-notice">
            <span role="status">{modelStatus}</span>
            {connection.ready && (agentMode ? !hostedRoute && runResult : result) &&
              <Button onClick={agentMode && fallbackSource ? fallbackModels.reload : reload}>{t('Refresh models')}</Button>}
          </div>}
          {agentMode && agentChat.hostedUnavailable && agentRoute && <p className="chat-notice" role="status">{t('Agent backend unavailable. Using a browser route.')}</p>}
          {error && !realtimeProtocol && <div className="chat-notice chat-error" role="alert">
            {t(errorMessage(error, 'The reply was interrupted. You can retry or send another message.'))}
            <Button disabled={!canSend} onClick={() => { if (canSend && registry.start(runtime, route, preferences)) void regenerate({ body: beginTurn(modelId, true) }); }}>{t('Retry')}</Button>
          </div>}
          {toolNotice && <p className="chat-notice" role="status">{t(toolNotice)}</p>}
          {queueNotice && <p className="chat-notice" role="status">{t(queueNotice)}</p>}
          {queue.length > 0 && queuePaused && <div className="chat-notice" role="status">
            {t('Queue paused')} <Button type="button" disabled={cancelPending} onClick={() => { setQueueNotice(''); setQueuePaused(false); }}>{t('Resume')}</Button>
          </div>}
           {voiceNotice && <p className="chat-notice chat-error" role="alert">{t(voiceNotice)}</p>}
           {pluginMcp.issues.length > 0 && <PluginMcpNotices mcp={pluginMcp} locked={routesLocked} />}
          {worldProtocol && !worldAvailable && <p className="chat-notice" role="status">{t('Realtime worlds require WebRTC in a secure browser context.')}</p>}
          {voiceProtocol && !canUseVoice && <p className="chat-notice" role="status">{t(socketVoice
            ? 'Voice requires microphone access, WebSocket, and Web Audio.' : 'Voice requires microphone access and WebRTC.')}</p>}
          {voiceProtocol === 'palabraai' && <fieldset className="chat-provider-fields" disabled={!!voicePhase}>
            <legend>{t('Live speech translation')}</legend>
            <label>{t('Source language')} <input value={translationLanguages.source} maxLength={16} placeholder="en"
              onChange={event => setTranslationLanguages(current => ({ ...current, source: event.target.value }))} /></label>
            <label>{t('Target language')} <input value={translationLanguages.target} maxLength={16} placeholder="es"
              onChange={event => setTranslationLanguages(current => ({ ...current, target: event.target.value }))} /></label>
          </fieldset>}
          {!connectingMcp && connection.ready && mcpServers.available && manualMcp.length > 0 && <p className="chat-notice" role="status">
            {t('Configure credentials in Model Context for: {{servers}}', { servers: manualMcp.map(({ key }) => key).join(', ') })}
          </p>}
          {!connectingMcp && connection.ready && mcpServers.available && unavailableMcp.length > 0 && <div className="chat-notice">
            <span role="status">{t('Could not connect to the agent’s MCP servers: {{servers}}', { servers: unavailableMcp.map(({ key }) => key).join(', ') })}</span>{' '}
            <Button type="button" variant="subtle" disabled={routesLocked} onClick={agentMcp.retry}>{t('Retry connection')}</Button>
          </div>}
          {hostedDeclarations.length > 0 && !agentHostedMcpRoute && <p className="chat-notice" role="status">
            {t('This agent’s Hosted MCP servers are only available on Gateway API Chat or Responses.')}
          </p>}
          {invalidHostedMcp && <p className="chat-notice" role="status">{t('Enter a valid MCP URL for each new or changed server.')}</p>}
          {attachmentIssue && <p className="chat-notice" role="status">{t(attachmentIssue)}</p>}
           <div className="chat-progress" role="status">{(progress || restoringSkills || connectingMcp) && <><span className="chat-spinner" aria-hidden="true" />
             {progress || (restoringSkills ? t('Loading provider skills…') : t('Connecting to MCP servers…'))}</>}</div>
          <ChatComposer scheduling={!!rule} busy={busy || (status === 'ready' && toolParts.length > 0)} canSend={canSend && !invalidTime} canSendWhileBusy={canSendWhileBusy} onStop={stopTurn} linkedDraft={linkedDraft}
            menuContainer={menuContainer} active={view === 'chat' && !locationIssue}
            world={worldProtocol || worldPhase ? { phase: worldPhase, ready: worldReady && (!routesLocked || worldPhase === 'active'),
              submit: submitWorld, stop: stopTurn } : undefined}
            voice={voiceRun.current || (voiceProtocol && !chatVoiceRun.current) ? { phase: voicePhase, preview: voiceProtocol === 'phonic' || voiceProtocol === 'fourhz' || voiceProtocol === 'soniox' || voiceProtocol === 'hamsa' || voiceProtocol === 'suissespeech' ? voicePreview : undefined, start: () => { void startVoice(); }, stop: stopTurn,
              manualTurn: () => voiceRun.current?.session?.manualTurn(), sendText: voiceRun.current?.session?.sendText,
              muted: voiceMuted, microphoneAvailable: voiceRun.current?.session?.setMicrophone ? microphone && capture.socket : undefined,
              video: selected[0]?.tags.includes('video') ? voiceRun.current?.session?.sendVideo : undefined,
              attachVideo: selected[0]?.tags.includes('video') ? voiceRun.current?.session?.attachVideo : undefined,
              mute: voiceRun.current?.session?.setMicrophone ? () => {
                const run = voiceRun.current;
                if (run) setNativeMicrophone(run, voiceMuted);
              } : voiceRun.current?.session?.setMuted ? () => {
                voiceRun.current?.session?.setMuted?.(!voiceMuted); setVoiceMuted(!voiceMuted);
              } : undefined, interrupt: voiceRun.current?.session?.interrupt } : chatVoiceRun.current || (modelId && voiceTranscriber)
              ? { emptyOnly: true, phase: voicePhase, preview: voicePreview, start: startChatVoice, stop: stopTurn,
                muted: voiceMuted, mute: chatVoiceRun.current?.setMuted ? () => {
                  chatVoiceRun.current?.setMuted?.(!voiceMuted); setVoiceMuted(!voiceMuted);
                } : undefined } : undefined}
            convert={!!fileRead?.enabled && fileRead.execution === 'client'} attachmentPreferences={preferences.chatAttachments}
            badges={worldProtocol ? undefined : badges} usage={{ context: contextUsage, cost: totalCost,
              schedule: rule || scheduled ? { disabled: routesLocked || cancelling, cancel: cancelSchedule, zone: scheduled?.zone,
                label: invalidTime || !scheduled ? t('Choose a future time.') : `${t(scheduled.frequency)} · ${new Date(scheduled.at)
                  .toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short', timeZone: scheduled.zone })}` } : undefined }}
            dictation={!worldProtocol && dictateChat ? dictation : undefined}
             mcp={!worldProtocol && view === 'chat' && !hostedRoute && mcpServers.available ? {
               disabled: routesLocked, open: () => setModelContextOpen(true), servers: allBrowserMcp, connect: browserConnection,
               available: availableMcp.map(record => ({ id: record.id, title: record.title, enable: () => mcpSelection.set(record, true),
                 artwork: <CatalogMark name={record.title} icons={mcpArtworkUrls(composerMcpRegistry.get(record.endpoint), mcpArtworkScheme)}
                   compact fallback={<ChatIcon name="mcp" />} /> })),
               formElicitation: clientFormElicitation } : undefined}
            skills={canPickSkills ? { disabled: routesLocked, available: skillChoices.shortcuts, open: () => setSkillsOpen(true) } : undefined}
            plugins={{ disabled: routesLocked, available: [
              ...browserPluginSelection.filter(({ source, selection }) => selection.state === 'off' && embeddedBrowser.plugins.includes(source))
                .map(({ source }) => source),
              ...availableAgentPlugins.filter(plugin => !preferences.enabledAgentPluginIds.includes(plugin.id)),
            ].map(plugin => ({ id: plugin.id, title: pluginTitle(plugin.manifest), enable: () => setAgentPlugin(plugin.id, true) }))
              .sort((a, b) => a.title.localeCompare(b.title)) }}
            onChatSettings={() => chatSettings.current?.showModal()} onViewContext={() => setContextOpen(true)}
            reasoning={(!realtimeProtocol && !hostedRoute || geminiThinking) ? { value: preferences.reasoning,
              onChange: reasoning => onPreferences({ ...preferences, reasoning }) } : undefined}
            onSend={(parts) => {
              if (!textChatActive || (!canSend && !canSendWhileBusy)) return;
              if (rule) {
                if (!modelId || (occurrence(rule)?.first ?? 0) <= Date.now()) return Promise.reject(new Error('Choose a future time.'));
                const timestamp = new Date().toISOString();
                return scheduling.change({ ...conversation, messages: [{ id: crypto.randomUUID(), role: 'user', parts, metadata: { timestamp } }],
                  metadata: { ...conversation.metadata, schedule: rule, updatedAt: timestamp, model: modelId,
                    scheduleRoute: { ...route, agent: agentMode ? agentChat.option?.key : undefined } } })
                  .then(() => { if (mounted.current) onNew(); });
              }
              setVoiceNotice('');
              if (canSend && !queue.length && !steered.length && !steering.current && !dispatching.current) {
                setQueueNotice('');
                setQueuePaused(false);
                void submitChat(parts);
              } else {
                const message: ChatMessage = { id: crypto.randomUUID(), role: 'user', parts, metadata: { timestamp: new Date().toISOString() } };
                setQueue(items => [...items, message]);
              }
            }} />
        </div>
      </main>
      <ChatSettingsDialog dialog={chatSettings} value={preferences} onChange={onPreferences} hostedSkillsSupported={hostedSkillsSupported}
        schedule={draftSchedule} onSchedule={canSchedule ? setSchedule : undefined}
        toolDefaults={agentMode ? undefined : { ...toolDefaults, extraction: agentExtractionSettings }} providerDefaults={providerFallbacks}
        catalog={catalog} extractionChoices={extractionChoices}
        structures={!hostedRoute && !realtimeProtocol ? structures.items : undefined}
        activeCounts={activeSettingsCounts}
        saveConfiguration={saveConnectionCount > 0 || activeSettingsCounts.plugins > 0 || extraction?.enabled || fileRead?.enabled ? {
          allowPlugin: saveConnectionCount >= 2,
          onSave: canSaveChatConfiguration ? saveChatConfiguration : undefined,
        } : undefined}
        hostedPluginsSupported={gatewayPlugins}
        workflow={hostedRoute ? { value: workflow, onChange: value => { setWinnerKey(undefined); setWorkflow(value); },
          agents: agentChat.selection, lead: workflowLead, onLead: setWorkflowLead, issue: workflowRequest?.issue } : undefined}
        decisionModels={catalog.filter(model => model.type === 'decision')} searchAvailable={searchAvailable}
        modelContext={{ servers: contextMcp, registry: connection.mcp, route: mcpRoute, pluginRoute: pluginMcpRoute, installed: mcpServers.records.length > 0,
          hostedWait: !!hostedMcpWait, fixedClientEndpoints: new Set(declaredMcp.flatMap(({ endpoint }) => endpoint ? [endpoint] : [])) }}
        voice={builtInVoiceSettings ? { protocol: builtInVoiceSettings, model: modelId, models: textCatalog, agents: voiceAgents.map(({ key, definition }) => ({ id: key, name: definition.name })) } : undefined}
        browserToolsSupported={!hostedRoute} localToolsSupported={localToolsSupported}
        localPluginCapabilities={localPluginCapabilities}
        hasHistory={hasHistory} locked={routesLocked} localSkills={localSkills} remoteSkills={remoteSkills}
        providerModels={providerModels} providerRoute={route.endpoint} namespaceSupported={toolCapabilities.namespaces} toolOptionsSupported={toolCapabilities.options}
        toolUsageSupported={!modelId?.startsWith('google/')} hostedConfigTools={[...preferenceMcp, ...hostedPluginServers, ...hostedSearch, ...(agentMode ? [] : [...hostedDateTime, ...hostedDiscovery])]}
        hostedPluginMcpKeys={new Map([...pluginMcpDescriptors].map(([label, { record }]) => [label, chatMcpSettingsKey(record)]))}
        toolRows={configuredTools.map(({ tool, source, options, namespace }) => ({ key: toolPolicyKey(tool), configKey: toolConfigurationKey(tool),
          label: tool.source === 'mcp' ? tool.tool.remoteName : tool.definition.name, source,
          options, asyncSupported: asyncClientTool(tool), namespace: toolCapabilities.namespaces ? namespace?.name : undefined }))} />
      {contextOpen && <ViewContextDialog onClose={() => setContextOpen(false)}
        context={(contextTurn ?? (hostedContexts.length ? turn : undefined))?.context ?? context}
        hostedContexts={hostedContexts}
        showSystem={shareSystemContext} showUser={shareUserContext}
        tools={contextTurn?.tools ?? enabledTools} hostedMcp={[...contextTurn?.hostedMcp ?? hostedMcp,
          ...(fileRead?.enabled ? [{ type: 'file_read' as const }] : []),
          ...(extraction?.enabled ? [extractionDescriptor(extraction)] : [])]}
        clientWait={contextTurn ? contextTurn.requestTools.find(tool => tool.name === contextTurn.asyncTools?.waitName)
          : modelId ? planClientTools(modelId).wait : undefined}
        hostedSkills={(contextTurn ? contextTurn.hostedSkills : selectedHostedSkills())?.preview}
        hostedPlugins={(contextTurn ? contextTurn.hostedPlugins : selectedPlugins)?.preview} />}
      {chatPicker && (inputDialog ?? (review && <ToolApprovalDialog key={`${review.id}:${review.kind}`} review={review} onAnswer={answerTool} onStop={stopTurn} />))}
      {view === 'chat' && mcpServers.available && modelContextOpen && <ModelContextDialog store={mcpServers} options={connection.mcp}
        selection={mcpSelection} locked={routesLocked} onEdit={setMcpEditor} close={() => setModelContextOpen(false)} />}
      {canPickSkills && skillsOpen && <ChatSkillsPicker {...skillChoices} local={localSkills} locked={routesLocked}
        favorites={skillFavorites} onFavorite={toggleSkillFavorite} close={() => setSkillsOpen(false)} />}
      {mcpServers.available && mcpEditor && <McpServerEditor key={mcpServers.vault?.state} target={mcpEditor} options={connection.mcp} store={mcpServers} close={() => setMcpEditor(undefined)} />}
      <footer className="chat-disclaimer" hidden={view !== 'chat' || !!locationIssue}>
        <span>{t('{{appName}} can make mistakes. Check important information.', { appName })}</span>
        {buildStamp && <span className="chat-build-stamp">{buildStamp}</span>}
      </footer>
      {view === 'usage' ? <Suspense fallback={<main className="catalog-main"><p role="status">{t('Loading usage…')}</p></main>}>
        <UsageView key={`${scope}:${storageMode}`} storage={contentStorage} />
      </Suspense> : view === 'images' ? <Suspense fallback={<main className="catalog-main"><p role="status">{t('Loading images…')}</p></main>}>
        <ImagesView gateway={gateway} scope={scope} library={contentStorage?.images} route={images.selected} toolbar={mediaToolbar} menuContainer={menuContainer} catalog={mediaModels?.catalog}
          loading={mediaReady && !mediaModels} router={mediaRouter} status={mediaStatus} blocked={mediaBlocked} dictation={dictation} launch={launch}
          showVoiceModels={preferences.showVoiceModels} favorites={modelFavoriteControls} />
      </Suspense> : view === 'videos' ? <Suspense fallback={<main className="catalog-main"><p role="status">{t('Loading videos…')}</p></main>}>
        <VideosView gateway={gateway} scope={scope} library={videos} toolbar={mediaToolbar} menuContainer={menuContainer} catalog={mediaModels?.catalog}
          loading={mediaReady && !mediaModels} ready={mediaReady} status={mediaStatus} dictation={dictation} launch={launch}
          showVoiceModels={preferences.showVoiceModels} favorites={modelFavoriteControls} />
      </Suspense> : view === 'speech' ? <Suspense fallback={<main className="catalog-main"><p role="status">{t('Loading speech…')}</p></main>}>
        <SpeechView key={scope} gateway={gateway} scope={scope} library={contentStorage?.speech} routeOverride={speechOverride} toolbar={mediaToolbar} menuContainer={menuContainer}
          models={speechPickerModels} selected={selectedSpeech} onSelect={setSpeechSelection} favorites={modelFavoriteControls} showProviderLogo={preferences.showProviderLogo}
          loading={mediaReady && !mediaModels} router={mediaRouter} status={mediaStatus} blocked={mediaBlocked} dictation={dictation} launch={launch} />
      </Suspense> : view === 'transcriptions' ? <Suspense fallback={<main className="catalog-main"><p role="status">{t('Loading transcriptions…')}</p></main>}>
        <TranscriptionsView gateway={gateway} scope={scope} library={contentStorage?.transcriptions} storageMode={storageMode} route={transcriptions.selected} toolbar={mediaToolbar} catalog={mediaModels?.catalog}
          menuContainer={menuContainer} loading={mediaReady && !mediaModels} status={mediaStatus} blocked={mediaBlocked} splitting={preferences.transcriptionSplit} launch={launch}
          showVoiceModels={preferences.showVoiceModels} showProviderLogo={preferences.showProviderLogo} favorites={modelFavoriteControls} />
       </Suspense> : view === 'files' ? <FilesView key={scope} scope={scope} toolbar={catalogToolbar} historyIssue={storageIssue} /> : view === 'agents'
        ? <AgentsView key={scope} catalog={agentModels?.catalog ?? []} catalogStatus={agentModelStatus} mcpOptions={connection.mcp} installedPlugins={agentPlugins.items} structures={structures.items} {...{ mcpServers, localSkills, remoteSkills, gateway }}
          toolbar={catalogToolbar} menuContainer={menuContainer} favorites={agentFavorites} onToggleFavorite={toggleAgentFavorite}
          central={agentChat.directory} centralStatus={agentChat.directoryStatus} management={agentChat.management}
          centralBackend={connection.ready ? connection.agentBackend : undefined} /> : view !== 'chat' && <main className="catalog-main">
        {view === 'mcp' ? <McpServersView store={mcpServers} options={connection.mcp} locked={routesLocked} onEdit={setMcpEditor} toolbar={catalogToolbar}
           onVaultSettings={mcpServers.vault ? () => onSettings('api-keys') : undefined}
           hideAccessNotice={!!vaultUnlock} />
          : view === 'models' ? <ModelsView models={result?.error ? undefined : result?.catalog}
          favorites={modelFavorites} onToggleFavorite={toggleModelFavorite}
           speechGateway={mediaReady ? gateway : undefined} scope={scope} speechPreviewText={preferences.speechPreviewText}
           status={!connection.ready ? notReadyMessage : !result ? t('Loading models…') : result.error}
           supportsDirect={route.mode === 'direct' ? model => !!direct?.supports(model.provider, route.endpoint) : undefined}
           refresh={connection.ready && result ? reload : undefined} /> : view === 'skills'
          ? <SkillsView store={localSkills} gateway={gateway} remote={remoteSkills} providerKeyIds={connection.skillUploadProviderIds}
            models={skillModels} toolbar={catalogToolbar} menuContainer={menuContainer} favorites={skillFavorites} onToggleFavorite={toggleSkillFavorite} />
          : view === 'structure' ? <StructureView store={structures} toolbar={catalogToolbar} menuContainer={menuContainer} agent={structureAgent} />
          : view === 'plugins' ? <PluginsView store={agentPlugins} skills={localSkills.skills} installedMcp={mcpServers.records}
            toolbar={catalogToolbar} menuContainer={menuContainer} onChanged={id => setAgentPlugin(id, false)} />
          : <ProvidersView models={catalog} status={connection.ready && (route.mode === 'direct' ? !!direct : hasGateway)
            ? result ? result.error : t('Loading models…') : undefined} />}
      </main>}
  </div>;
}

export { relayMcpOAuthCallback } from './mcpOAuth.ts';
