import { DefaultChatTransport } from 'ai';
import { asRecord } from './directMetrics.ts';
import { prepareVideoAttachments, videoReadMode } from './videoRead.ts';
export { clientVideoCall, localVideoSource, videoCallName, videoReadMode } from './videoRead.ts';
import { retryAfterMs, sendGatewayChat, type ChatRetryOptions, type ChatRetryProgress } from './chatRetry.ts';
import type { JSONValue, UIMessage } from 'ai';
import { readGatewayError, sanitizeChatErrors } from './errorDetails.ts';
import { nativeChatTransport } from './nativeChat.ts';
import { compatibilityAnthropicStream, isResumable, maxAnthropicResumptions, withAnthropicResumptionBeta } from './anthropicResumption.ts';
export { maxAnthropicResumptions } from './anthropicResumption.ts';
import { apiChatResponsesHistory } from './openAIResponsesHistory.ts';
export { isOpenAICompaction, openAIProgramContinuation } from './openAIResponsesHistory.ts';
export { anthropicSandboxContinuation } from './anthropicProgramHistory.ts';
import { hostedActivityHeader } from './hostedActivity.ts';
import { mcpContextHeader } from './mcpContextStream.ts';
import { apiChatModelSelectionTool, modelSelection, modelSelectionProviders, qualifiedModelProvider, readApiChatModelSelection } from './hostedModelSelection.ts';
export type { HostedModelSelection } from './hostedModelSelection.ts';
import { apiChatHostedSkillProviders, apiChatHostedSkills, hostedSkillProviders } from './hostedSkills.ts';
import type { HostedSkill } from './hostedSkills.ts';
export type { HostedSkill, HostedSkillReference, HostedInlineSkill } from './hostedSkills.ts';
import { apiChatHostedPlugins } from './hostedPlugins.ts';
import type { HostedPlugin } from './hostedPlugins.ts';
export type { HostedPlugin } from './hostedPlugins.ts';
import { apiChatExtractionModel, apiChatHasHostedSkillDiscovery, apiChatHostedMcp, apiChatHostedSearchProviders, hostedSearchProviders } from './hostedMcp.ts';
import type { HostedMcpTool } from './hostedMcp.ts';
export type { HostedMcpTool, HostedExtraction } from './hostedMcp.ts';
import { anthropicChatProtocolHeaders, withScopedChatOptions } from './nativeToolOptions.ts';
import { decisionChoiceBody, gatewayDecisionEndpoints, readDecisionChoice } from './decisionChoice.ts';
import type { Experimental_ExtractionField } from 'ai';
export type { Experimental_ExtractionField as ExtractionField } from 'ai';
import { decisionSearchBody, readDecisionSearch } from './decisionSearch.ts';
import type { DecisionChoice, DecisionChoiceResult, GatewayDecisionEndpoint } from './decisionChoice.ts';
import { imageRequestBody, isImageEndpoint, readImageResponse } from './images.ts';
import type { GatewayImageEndpoint, ImageRequest, ImageResponse } from './images.ts';
import { readVideoOperation, readVideoStatus, videoOperationParts, videoRequestBody } from './videos.ts';
import type { VideoRequest, VideoStatus } from './videos.ts';
import { isSpeechEndpoint, readSpeech, speechRequestBody } from './speech.ts';
import type { GatewaySpeechEndpoint, SpeechChunk, SpeechRequest } from './speech.ts';
import { isRealtimeOnlySpeechModel, realtimeSpeechProvider, streamRealtimeSpeech } from './realtimeSpeech.ts';
import type { SpeechPcm } from './realtimeSpeech.ts';
import { addisRequestId } from './addis.ts';
export { connectAddisScribe } from './addis.ts';
import { googleLiveTranscriptionSetup, isTranscriptionEndpoint, liveTranscriptionProvider, openAITranscriptionSession, readLiveTranscriptionCredential, readNativeTranscript, readTranscript, readTranscriptStream, speechmaticsRegion, transcriptionBody } from './transcriptions.ts';
import type { GatewayTranscriptionEndpoint, LiveTranscriptionOptions, TranscriptionOptions } from './transcriptions.ts';
export { deepgramTranscriptionSwitches, deepLTargetLanguage, gatewayTranscriptionEndpoints, googleLiveTranscriptionSetup, isLiveTranscriptionModel, isTranscriptionEndpoint, liveTranscriptionProvider, morphTranscriptionAudio, openAITranscriptionFormats, openAITranscriptionSocket, supportsFileTranscription, transcriptionFileAccept, transcriptionMediaType, transcriptionUploadLimit, usesTranscriptionWebSocket } from './transcriptions.ts';
export type { BinaryNativeTranscriptionCredential, BreadTranscriptionCredential, GatewayTranscriptionEndpoint, GoogleLiveTranscriptionConfig, LiveTranscriptionOptions, NativeSocketTranscriptionCredential, TogetherTranscriptionCredential, Transcript, TranscriptSegment, TranscriptionConfig, TranscriptionOptions } from './transcriptions.ts';
export { giggyProtocols, giggyUuid } from './giggy.ts';
export { transcriptionDetails, transcriptionResult } from './transcriptions.ts';
export { transcriptionTimestampGranularities } from './transcriptions.ts';
export type { TranscriptionTimestampGranularity } from './transcriptions.ts';
export { isMediaHeader } from './mediaResponse.ts';
import { readTokenPricing } from './tokenPricing.ts';
import { providerVoiceForModel, readProviderVoiceCredential } from './providerVoice.ts';
import type { ProviderVoice } from './providerVoice.ts';
export type { ProviderVoice } from './providerVoice.ts';
const palabraBrowserSession = { connection_type: 'ws', expires_in_seconds: 90, single_use: true } as const;
import type { TokenRates } from './tokenPricing.ts';
export { createDirectChat } from './directChat.ts';
export type { DirectChat } from './directChat.ts';
export { providerLanguageEndpoints } from './providerEndpoints.ts';
export type { ProviderEndpointMetadata } from './providerEndpoints.ts';
export { createAgentBackend } from './agentBackend.ts';
export type { AgentBackend, AgentBackendCredentials, AgentWorkflowType, HostedAgent, HostedAgentSelection, HostedAgentWorkflow } from './agentBackend.ts';
export { gatewayDecisionEndpoints } from './decisionChoice.ts';
export type { DecisionChoice, DecisionChoiceResult, GatewayDecisionEndpoint } from './decisionChoice.ts';
export { gatewayImageEndpoints, imageBatchSizes, imageSource, isImageEndpoint, maxImageCount, maxNativeImageCount } from './images.ts';
export type { GatewayImageEndpoint, ImageFileInput, ImageInput, ImageJsonObject, ImageOptions, ImageProviderOptions, ImageRequest, ImageResponse } from './images.ts';
export type { VideoAsset, VideoFileInput, VideoFrameType, VideoJsonObject, VideoOptions, VideoProviderOptions, VideoRequest, VideoStatus } from './videos.ts';
export { completeSpeechResult, gatewaySpeechEndpoints, isSpeechEndpoint, restoreSpeechAudio, speechFormats } from './speech.ts';
export type { GatewaySpeechEndpoint, SpeechChunk, SpeechOptions, SpeechProviderConfig, SpeechRequest, SpeechResponse } from './speech.ts';
export { isRealtimeOnlySpeechModel, isSpeechCatalogModel, supportsRealtimeSpeech } from './realtimeSpeech.ts';
export type { TokenRates } from './tokenPricing.ts';

export const nativeChatEndpoints = ['/v1/responses', '/v1/messages', '/v1/chat/completions'] as const;
export const gatewayChatEndpoints = ['/api/chat', ...nativeChatEndpoints] as const;
export type NativeChatEndpoint = typeof nativeChatEndpoints[number];
export type GatewayChatEndpoint = typeof gatewayChatEndpoints[number];
export type ChatRoute = { mode: 'gateway'; endpoint: GatewayChatEndpoint } | { mode: 'direct'; endpoint: NativeChatEndpoint };

export type ChatMessageMetadata = {
  model?: string;
  steeredModel?: string;
  timestamp?: string;
  usage?: { promptTokens?: number | null; completionTokens?: number | null; totalTokens?: number | null; durationInSeconds?: number };
  providerMetadata?: { gateway?: GatewayMetrics; [provider: string]: unknown };
  gateway?: GatewayMetrics;
  [key: string]: unknown;
};
type GatewayMetrics = {
  ttft?: number | string; tps?: number | string; cost?: number | string;
  source?: 'direct';
};
export type ChatMessage = UIMessage<ChatMessageMetadata>;
export { googleInteractionUsage, mergeRealtimeUsage, realtimeUsageMetadata, sumRealtimeUsage, usageCount, usageSnapshot } from './realtimeUsage.ts';
export { asyncDialect, asyncWaitName, asyncWaitSeconds, nativeAsyncKey, nativeAsyncReplayKey, waitInputSchema, withAsyncTaskHandle } from './nativeAsyncTools.ts';
export type { AsyncDialect, NativeAsyncReplay, NativeAsyncTurn } from './nativeAsyncTools.ts';
export type ChatReasoning = 'low' | 'medium' | 'high';
export type ChatToolChoice = 'none' | 'required';

export function chatReasoning(value: unknown): ChatReasoning | undefined {
  return value === 'low' || value === 'medium' || value === 'high' ? value : undefined;
}

export function chatToolChoice(value: unknown): ChatToolChoice | undefined {
  return value === 'none' || value === 'required' ? value : undefined;
}
import { qualifiedSkill, readSkillZip, requireSkillVersion, skillListPath, skillUploadBody, skillVersionPath, validSkillProvider } from './skills.ts';
import { connectGoogleWorld, genieWorldModel, readWorldCredential } from './world.ts';
import type { DeletedSkill, DeletedSkillVersion, RemoteSkill, RemoteSkillVersion, SkillPage, SkillPageOptions, SkillUploadAuth } from './skills.ts';
export type { DeletedSkill, DeletedSkillVersion, RemoteSkill, RemoteSkillVersion, SkillPage, SkillPageOptions, SkillUploadAuth } from './skills.ts';
export { maxSkillZipBytes } from './skills.ts';

export type CredentialRequest = { kind: 'models'; resource?: 'skills' } | { kind: 'chat' | 'decision' | 'image' | 'video' | 'skill' | 'transcription' | 'speech' | 'realtime'; provider: string };
export type Credentials = (request: CredentialRequest) => HeadersInit | Promise<HeadersInit>;
/** `created` is the model creation time in Unix seconds, when the provider supplies it. */
export type ChatModel = { id: string; name: string; provider: string; created?: number; tags?: readonly string[] };
export type CatalogModel = ChatModel & {
  type?: string;
  tags: readonly string[];
  description?: string;
  pricing?: TokenRates;
  contextWindow?: number;
  maxTokens?: number;
};

export class GatewayError extends Error {
  readonly httpStatus?: number;
  readonly hasDiagnostic: boolean;
  constructor(message?: string, httpStatus?: number, hasDiagnostic = false) {
    super(message);
    this.httpStatus = httpStatus;
    this.hasDiagnostic = hasDiagnostic;
  }
}

export class GatewayChatTransport extends DefaultChatTransport<ChatMessage> {
  protected override processResponseStream(stream: ReadableStream<Uint8Array>) {
    return sanitizeChatErrors(super.processResponseStream(stream));
  }
}

export function normalizeGatewayBase(value: string, appUrl: string): URL {
  const url = new URL(value, appUrl);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash) {
    throw new GatewayError('Use an HTTPS gateway URL (HTTP is allowed only on loopback), without credentials, query, or fragment.');
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/`;
  return url;
}

export function isTextModel(provider: string, nativeId: string, type: string | undefined) {
  // Infer text support for direct provider catalogs and legacy gateway listings.
  if (provider === 'openai' && nativeId === 'chat-latest') return type === 'language';
  if (provider === 'openai' && /(?:^|[-_.])(audio|realtime|tts|transcribe|transcription|image|video|vision|search|embedding|chat|moderation)(?:[-_.]|$)/i.test(nativeId)) return false;
  if (provider === 'google' && (!/^gemini-/i.test(nativeId) || /(?:^|[-_.])(embedding|tts|audio|image)(?:[-_.]|$)/i.test(nativeId))) return false;
  if (provider === 'spacexsi' && (!/^grok-/i.test(nativeId) || /(?:^|[-_.])(voice|image|video|imagine|tts|stt|audio)(?:[-_.]|$)/i.test(nativeId))) return false;
  // The gateway passes through OpenAI's untyped listing and Anthropic's
  // `type: "model"` records on older deployments.
  if (type != null && type !== 'model') return type === 'language';
  if (provider === 'anthropic') return /^claude-/i.test(nativeId);
  return provider === 'openai' && /^(gpt-(4\.1|4o|[56](?:\.\d+)?)|o[134])(?:$|-)/i.test(nativeId);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function tokenLimit(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function modelCreationTime(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : undefined;
  // Direct Anthropic listings use ISO 8601 in created_at instead of Unix seconds.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return;
  const milliseconds = Date.parse(value);
  if (Number.isFinite(milliseconds)) return milliseconds / 1000;
}

// The picker normalizes and merges records. Keep originals scoped to that load,
// without attaching provider payloads to models used in chat or persistence.
const sourceRows = new WeakMap<readonly CatalogModel[], readonly object[]>();
export function modelCatalogRows(catalog: readonly CatalogModel[]): readonly object[] {
  return sourceRows.get(catalog) ?? catalog;
}

export function readModelCatalog(payload: unknown, originals?: readonly object[]): CatalogModel[] {
  if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data)) {
    throw new GatewayError('The gateway returned an invalid model list.');
  }
  const result = new Map<string, CatalogModel>();
  for (const item of payload.data) {
    const id = text(item?.id);
    const slash = id?.indexOf('/') ?? -1;
    if (!id || id !== item.id || slash < 1 || !id.slice(slash + 1).trim()) continue;
    const provider = id.slice(0, slash);
    const name = text(item.name);
    let type = text(item.type)?.toLowerCase();
    const tags = new Set<string>();
    for (const raw of Array.isArray(item.tags) ? item.tags : []) {
      const tag = text(raw)?.toLowerCase();
      if (tag) tags.add(tag === 'real-time' ? 'realtime' : tag);
    }
    if (type === 'realtime' || type === 'real-time') {
      type = 'audio';
      tags.add('realtime');
    }
    const key = JSON.stringify([id, type]);
    const previous = result.get(key);
    const pricing = readTokenPricing(item.pricing) ?? previous?.pricing;
    const created = modelCreationTime(item.created) ?? modelCreationTime(item.created_at) ?? previous?.created;
    result.set(key, { id, provider, name: name && name !== id ? name : previous?.name ?? id.slice(slash + 1), type,
      tags: [...new Set([...(previous?.tags ?? []), ...tags])], description: text(item.description) ?? previous?.description,
      ...(created !== undefined && { created }),
      ...(pricing && { pricing }),
      contextWindow: tokenLimit(item.context_window) ?? previous?.contextWindow, maxTokens: tokenLimit(item.max_tokens) ?? previous?.maxTokens });
  }
  const catalog = [...result.values()].sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  sourceRows.set(catalog, originals ?? payload.data.filter(item => text(item?.id)));
  return catalog;
}

export const roboticsModel = 'google/gemini-robotics-er-2-streaming-preview';
export const omnioModel = 'soniox/omnio-v1';

export function pickChatCatalogModels(models: readonly CatalogModel[]): CatalogModel[] {
  const result = new Map<string, CatalogModel>();
  for (const model of models) {
    const { id, tags, type } = model;
    const provider = qualifiedModelProvider(id);
    if (!provider) continue;
    // Trust explicit gateway classifications. Only infer text support for legacy records.
    const legacyText = (type == null || type === 'model') && !tags.includes('realtime') &&
      isTextModel(provider, id.slice(provider.length + 1), type);
    const audioGeneration = provider === 'audome' && (type === 'music' || type === 'sfx');
    if ((type === 'language' || legacyText || audioGeneration) && id !== genieWorldModel && id !== roboticsModel) result.set(id, model);
  }
  return [...result.values()];
}

export function pickChatModels(models: readonly CatalogModel[]): ChatModel[] {
  return pickChatCatalogModels(models).map(({ id, name, provider, created }) => ({ id, name, provider,
    ...(created !== undefined && { created }) }));
}

// The Gateway catalog owns the list of available aliases; here we only parse the public ID.
export function openAiVoiceAlias(id: string) {
  const match = /^openai\/([a-z0-9.-]+)\/([a-z]+)$/.exec(id);
  return match && { model: match[1], voice: match[2] };
}

export function openAiVoiceProtocol(id: string): 'live' | 'realtime' | undefined {
  const alias = openAiVoiceAlias(id);
  if (alias) id = `openai/${alias.model}`;
  if (!/^openai\/[a-z0-9.-]+$/i.test(id) || /(?:^|[-./])(transcribe|transcription|whisper|stt|asr|tts)(?:[-.]|$)/i.test(id)) return;
  if (/^openai\/gpt-live(?:-|$)/i.test(id)) return 'live';
  if (/^openai\/gpt-(?:4o-)?realtime(?:-|$)/i.test(id)) return 'realtime';
}

export type SocketVoiceProvider = 'google' | 'spacexsi';
export const geminiLiveDuplex = 'google/gemini-live-duplex-1';
export const isGeminiLiveInteraction = (id: string) => id === 'google/gemini-live-1' || id === geminiLiveDuplex;

export function socketVoiceProvider(id: string): SocketVoiceProvider | undefined {
  if (isGeminiLiveInteraction(id)) return;
  if (id === 'spacexsi/grok-voice-latest') return 'spacexsi';
  if (id === roboticsModel) return 'google';
  if (/^google\/gemini-[a-z0-9.-]+$/.test(id) && /-(?:live|native-audio)(?:-|$)/.test(id) &&
    !/-(?:transcribe|transcription|tts|stt|asr)(?:-|$)/.test(id)) return 'google';
}

export type VoiceProtocol = NonNullable<ReturnType<typeof openAiVoiceProtocol>> | SocketVoiceProvider | ProviderVoice | 'soniox' | 'google-interactions';
export const voiceProtocolForModel = (id: string): VoiceProtocol | undefined => isGeminiLiveInteraction(id) ? 'google-interactions'
  : id === omnioModel ? 'soniox' : openAiVoiceProtocol(id) ?? socketVoiceProvider(id) ?? providerVoiceForModel(id);

export function isVoiceCatalogModel(model: CatalogModel) {
  return model.type === 'audio' && model.tags.includes('realtime') && !!voiceProtocolForModel(model.id);
}

export function realtimeProtocolForModel(model: CatalogModel): VoiceProtocol | 'world' | undefined {
  if (!model.tags.includes('realtime')) return;
  if (model.id === genieWorldModel && model.type === 'language') return 'world';
  if (model.id === roboticsModel && model.type === 'language') return 'google';
  if (model.type === 'audio') return voiceProtocolForModel(model.id);
}

export function readOmnioCredential(payload: unknown) {
  const { url, token, expiresAt } = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const id = typeof url === 'string' && /^wss:\/\/interactions-rt\.soniox\.com\/v1\/interactions-websocket\?interaction_id=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(url);
  if (!id || typeof token !== 'string' || token === 'soniox-api-key' || !/^[!#$%&'*+.^_`|~\w-]{1,4096}$/.test(token) ||
    typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() / 1000)
    throw new GatewayError('The gateway returned an invalid or expired Omnio credential.');
  return { url: id[0], interactionId: id[1].toLowerCase(), protocols: ['soniox-api-key', token] };
}

function voiceSocketCredential(provider: SocketVoiceProvider, payload: unknown, model: string) {
  const { url, token, expiresAt } = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const invalid = () => new GatewayError('The gateway returned an invalid or expired voice credential.');
  if (typeof url !== 'string' || typeof token !== 'string' || !token || token.length > 4096 ||
    (expiresAt != null && (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= Date.now() / 1000))) throw invalid();
  let destination: URL;
  try { destination = new URL(url); } catch { throw invalid(); }
  if (destination.protocol !== 'wss:' || destination.port || destination.username || destination.password || destination.hash) throw invalid();
  if (provider === 'google') {
    if (destination.hostname !== 'generativelanguage.googleapis.com' || destination.search ||
      !/^\/ws\/google\.ai\.generativelanguage\.v1(?:alpha|beta)\.GenerativeService\.BidiGenerateContentConstrained$/.test(destination.pathname) ||
      !/^auth_tokens\/[A-Za-z0-9._~+=-]+$/.test(token)) throw invalid();
    destination.searchParams.set('access_token', token);
    return { url: destination.href };
  }
  if (destination.hostname !== 'api.x.ai' || destination.pathname !== '/v1/realtime' ||
    destination.search !== `?model=${model.slice(provider.length + 1)}` || !/^[A-Za-z0-9._~-]+$/.test(token)) throw invalid();
  return { url: destination.href, protocols: [token.startsWith('xai-client-secret.') ? token : `xai-client-secret.${token}`] };
}

export function readChatModels(payload: unknown): ChatModel[] {
  return pickChatModels(readModelCatalog(payload));
}

type HttpTarget = 'gateway' | 'provider' | 'agent backend';

function statusMessage(status: number, target: HttpTarget): string {
  if (status === 401) return 'Authentication failed. Check your provider key or sign in again.';
  if (status === 403) return `The ${target} denied access. Check your permissions.`;
  if (status === 404) return `The ${target} route or model was not found.`;
  if (status === 429) return `The ${target} is rate-limited. Wait briefly and retry.`;
  return `The ${target} could not complete the request (HTTP ${status}).`;
}

export async function requestHttp(destination: string, credentials: HeadersInit, init: RequestInit, fetcher: typeof fetch,
  target: HttpTarget = 'gateway', chatRetry?: ChatRetryOptions) {
  // Retain only content negotiation from the caller; credentials are selected by
  // the host for this destination, never by the SDK or message body.
  const headers = new Headers(credentials);
  const supplied = new Headers(init.headers);
  for (const name of ['content-type', 'accept']) {
    const value = supplied.get(name);
    if (value) headers.set(name, value);
  }
  init.signal?.throwIfAborted();
  const send = async (outbound: Headers) => {
    try {
      return await fetcher(destination, { ...init, headers: outbound, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' });
    } catch {
      init.signal?.throwIfAborted();
      throw new GatewayError(`Could not reach the configured ${target}. Check its address and that it is running.`);
    }
  };
  const response = chatRetry && target === 'gateway' && init.method === 'POST' && typeof init.body === 'string'
    ? await sendGatewayChat(send, headers, chatRetry, init.signal) : await send(headers);
  if (!response.ok) {
    let diagnostic: string | undefined;
    if (target !== 'provider') diagnostic = await readGatewayError(response, new Headers(credentials), init.signal);
    else await response.body?.cancel().catch(() => {});
    init.signal?.throwIfAborted();
    throw new GatewayError(diagnostic ?? statusMessage(response.status, target), response.status, diagnostic !== undefined);
  }
  return response;
}

export async function expectEventStream(response: Response) {
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
    await response.body?.cancel();
    throw new GatewayError('Expected a streaming response from the selected route.');
  }
  return response;
}

import { managedAgentProvider, managedAgentRequestOptions } from './managedAgentHistory.ts';
export { managedAgentProvider, managedSessionReference, scopeManagedHistory } from './managedAgentHistory.ts';

export function createGateway(baseUrl: URL | undefined, credentials: Credentials, fetcher: typeof fetch = globalThis.fetch,
  providerFields: (provider: string) => readonly string[] = () => []) {
  // Copy the deployment-supplied URL; never take the destination from UI inputs,
  // returned model data, redirects, or SDK-provided URLs.
  const root = baseUrl?.href;
  const modelsUrl = root && new URL('v1/models', root).href;
  const chatUrl = root && new URL('api/chat', root).href;
  const videosUrl = root && new URL('api/videos', root).href;

  async function request(destination: string | undefined, auth: CredentialRequest, init: RequestInit = {}, protocolHeaders?: HeadersInit,
    skillProviders: readonly string[] = [], searchProviders: readonly string[] = [], candidateProviders: readonly string[] = [], discoverSkills = false,
    chatRetry?: ChatRetryOptions) {
    if (!destination) throw new GatewayError('No gateway is configured. Choose Route → Direct to chat with a provider.');
    init.signal?.throwIfAborted();
    const selected = new Headers(await credentials(auth));
    function mergeProvider(provider: string, source: Headers) {
      const prefix = `X-${provider}-`;
      const key = source.get(prefix + 'Key');
      if (key === null || selected.has(prefix + 'Key')) return;
      selected.set(prefix + 'Key', key);
      for (const field of providerFields(provider)) {
        const name = prefix + field;
        const value = source.get(name);
        if (value !== null) selected.set(name, value);
      }
    }
    for (const provider of candidateProviders) {
      const name = `X-${provider}-Key`;
      if (selected.has(name) || (auth.kind === 'decision' || auth.kind === 'chat') && auth.provider === provider) continue;
      init.signal?.throwIfAborted();
      // The request's bearer belongs to the selector. Only forward each candidate's named key.
      mergeProvider(provider, new Headers(await credentials({ kind: 'chat', provider })));
    }
    // Add only the scoped skill key. A skill credential must never replace inference authorization.
    for (const provider of skillProviders) {
      const name = `X-${provider}-Key`;
      if (selected.has(name)) continue;
      init.signal?.throwIfAborted();
      mergeProvider(provider, new Headers(await credentials({ kind: 'skill', provider })));
    }
    for (const provider of searchProviders) {
      const name = `X-${provider}-Key`;
      if (selected.has(name) || (auth.kind === 'chat' || auth.kind === 'decision') && auth.provider === provider) continue;
      init.signal?.throwIfAborted();
      mergeProvider(provider, new Headers(await credentials({ kind: 'decision', provider })));
    }
    if (discoverSkills) {
      init.signal?.throwIfAborted();
      const source = new Headers(await credentials({ kind: 'models', resource: 'skills' }));
      source.forEach((_key, name) => {
        const provider = /^x-([a-z0-9_-]+)-key$/u.exec(name)?.[1];
        if (provider) mergeProvider(provider, source);
      });
    }
    if (protocolHeaders) new Headers(protocolHeaders).forEach((value, name) => {
      if (!selected.has(name) || (auth.kind === 'chat' && auth.provider === 'anthropic'
        && (name === 'anthropic-version' || name === 'anthropic-beta'))) selected.set(name, value);
    });
    return requestHttp(destination, selected, init, fetcher, 'gateway', chatRetry);
  }

  async function listModelCatalog(signal?: AbortSignal): Promise<CatalogModel[]> {
    const response = await request(modelsUrl, { kind: 'models' }, { signal });
    let data: unknown;
    try { data = await response.json(); } catch {
      signal?.throwIfAborted();
      throw new GatewayError('The gateway returned an unreadable model list.');
    }
    return readModelCatalog(data);
  }

  async function decideChoiceResult(endpoint: GatewayDecisionEndpoint, choice: DecisionChoice, signal?: AbortSignal): Promise<DecisionChoiceResult> {
    if (!gatewayDecisionEndpoints.includes(endpoint)) throw new GatewayError('The selected Decisions route is unavailable.');
    const slash = choice.model.indexOf('/');
    const provider = choice.model.slice(0, slash);
    if (slash < 1 || !/^[a-z0-9-]+$/.test(provider) || !choice.model.slice(slash + 1).trim()) {
      throw new GatewayError('Choose a valid Decisions model.');
    }
    const response = await request(root && new URL(endpoint.slice(1), root).href, { kind: 'decision', provider }, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(decisionChoiceBody(endpoint, choice)), signal,
    });
    let data: unknown;
    try { data = await response.json(); } catch {
      signal?.throwIfAborted();
      throw new GatewayError('The gateway returned an unreadable Decisions response.');
    }
    signal?.throwIfAborted();
    const result = readDecisionChoice(endpoint, data, choice.choices);
    if (!result) throw new GatewayError('Decisions did not return one of the selected models.');
    return result;
  }

  async function skillRequest(path: string, auth: CredentialRequest, init: RequestInit = {}) {
    return request(root && new URL(path, root).href, auth, init);
  }

  async function skillItemRequest(id: string, init?: RequestInit, version?: string) {
    const { provider, itemPath } = qualifiedSkill(id);
    return skillRequest(version === undefined ? itemPath : skillVersionPath(itemPath, version), { kind: 'skill', provider }, init);
  }

  async function videoRequest(path: string | undefined, provider: string, init: RequestInit) {
    if (!path) throw new GatewayError('No gateway is configured.');
    const response = await request(path, { kind: 'video', provider }, init);
    const retry = retryAfterMs(response.headers);
    const pollAfterMs = retry === undefined ? undefined : Math.max(1000, Math.min(2_147_483_647, retry));
    try { return { payload: await response.json() as unknown, pollAfterMs }; } catch {
      init.signal?.throwIfAborted();
      throw new GatewayError('The gateway returned an unreadable video response.');
    }
  }

  return {
    historyScope: chatUrl ?? 'direct',
    baseUrl: root,
    hasEndpoint: !!root,
    listModelCatalog,
    async listSkills(options?: SkillPageOptions, signal?: AbortSignal): Promise<SkillPage<RemoteSkill>> {
      return (await skillRequest(skillListPath('v1/skills', options), { kind: 'models', resource: 'skills' }, { signal })).json();
    },
    async listSkillVersions(id: string, options?: SkillPageOptions, signal?: AbortSignal): Promise<SkillPage<RemoteSkillVersion>> {
      const { provider, path } = qualifiedSkill(id);
      return (await skillRequest(skillListPath(`${path}/versions`, options), { kind: 'skill', provider }, { signal })).json();
    },
    async getSkill(id: string, signal?: AbortSignal): Promise<RemoteSkill> {
      return (await skillItemRequest(id, { signal })).json();
    },
    async getSkillVersion(id: string, version: string, signal?: AbortSignal): Promise<RemoteSkillVersion> {
      return (await skillItemRequest(id, { signal }, version)).json();
    },
    async updateSkillDefaultVersion(id: string, version: string, signal?: AbortSignal): Promise<RemoteSkill> {
      return (await skillItemRequest(id, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ default_version: requireSkillVersion(version) }), signal })).json();
    },
    async createSkillVersion(id: string, archive: Blob, makeDefault: boolean, signal?: AbortSignal): Promise<RemoteSkillVersion> {
      const { provider, itemPath } = qualifiedSkill(id);
      return (await skillRequest(`${itemPath}/versions`, { kind: 'skill', provider },
        { method: 'POST', body: skillUploadBody(archive, makeDefault), signal })).json();
    },
    async deleteSkill(id: string, signal?: AbortSignal): Promise<DeletedSkill> {
      const result = await (await skillItemRequest(id, { method: 'DELETE', signal })).json() as DeletedSkill;
      if (result?.deleted !== true || result.id !== id) throw new GatewayError('The provider did not confirm the skill deletion.');
      return result;
    },
    async deleteSkillVersion(id: string, version: string, signal?: AbortSignal): Promise<DeletedSkillVersion> {
      const result = await (await skillItemRequest(id, { method: 'DELETE', signal }, version)).json() as DeletedSkillVersion;
      if (result?.deleted !== true || result.version !== version) throw new GatewayError('The provider did not confirm the version deletion.');
      return result;
    },
    async downloadSkill(id: string, version?: string, signal?: AbortSignal): Promise<Blob> {
      const { provider, path } = qualifiedSkill(id);
      const base = version === undefined ? path : skillVersionPath(path, version);
      return readSkillZip(await skillRequest(`${base}/content`, { kind: 'skill', provider }, { headers: { accept: 'application/zip' }, signal }));
    },
    async uploadSkill(provider: string, archive: Blob, auth: SkillUploadAuth, signal?: AbortSignal): Promise<RemoteSkill> {
      if (!validSkillProvider(provider)) throw new GatewayError('Choose an available skill destination.');
      const body = skillUploadBody(archive);
      if (!root) throw new GatewayError('No gateway is configured.');
      const headers = new Headers(await credentials({ kind: 'skill', provider }));
      if (auth === 'provider-header' || provider === 'echo' && !headers.has('X-Echo-Key')) headers.set('X-Streaik-Provider', provider);
      const response = await requestHttp(new URL('v1/skills', root).href, headers, { method: 'POST', body, signal }, fetcher);
      return response.json();
    },
    async listModels(signal?: AbortSignal): Promise<ChatModel[]> {
      return pickChatModels(await listModelCatalog(signal));
    },
    async generateImages(endpoint: GatewayImageEndpoint, image: ImageRequest, signal?: AbortSignal): Promise<ImageResponse> {
      if (!isImageEndpoint(endpoint)) throw new GatewayError('The selected image route is unavailable.');
      if (!root) throw new GatewayError('No gateway is configured.');
      const match = /^([a-z0-9-]+)\/(\S.*)$/.exec(image.model);
      if (!match) throw new GatewayError('Choose a valid image model.');
      signal?.throwIfAborted();
      const init = await imageRequestBody(endpoint, image);
      const response = await request(new URL(endpoint.slice(1), root).href, { kind: 'image', provider: match[1] }, { ...init, method: 'POST', signal });
      let data: unknown;
      try { data = await response.json(); } catch {
        signal?.throwIfAborted();
        throw new GatewayError('The gateway returned an unreadable image response.');
      }
      return readImageResponse(endpoint, data, image.model);
    },
    async generateSpeech(endpoint: GatewaySpeechEndpoint, speech: SpeechRequest, signal?: AbortSignal, onChunk?: SpeechChunk) {
      if (!isSpeechEndpoint(endpoint)) throw new GatewayError('The selected speech route is unavailable.');
      if (!root) throw new GatewayError('No gateway is configured.');
      const match = /^([a-z0-9-]+)\/(\S+)$/.exec(speech.model);
      if (!match) throw new GatewayError('Choose a valid speech model.');
      if (isRealtimeOnlySpeechModel(speech.model)) throw new GatewayError('This speech model requires WebSocket. Switch routes or choose an HTTP speech model.');
      if (!speech.text.trim()) throw new GatewayError('Enter text to generate speech.');
      const body = speechRequestBody(endpoint, speech, match[1]);
      const accept = endpoint === '/api/speech' ? 'application/json' : endpoint === '/api/speech/stream' || speech.streamFormat === 'sse'
        ? 'text/event-stream, audio/*, application/octet-stream' : 'audio/*, application/octet-stream, application/zip';
      const response = await request(new URL(endpoint.slice(1), root).href, { kind: 'speech', provider: match[1] }, {
        method: 'POST', headers: { 'content-type': 'application/json', accept }, body: JSON.stringify(body), signal,
      });
      return readSpeech(endpoint, response, speech, signal, onChunk);
    },
    async generateRealtimeSpeech(speech: SpeechRequest, signal: AbortSignal, onPcm?: SpeechPcm) {
      const provider = realtimeSpeechProvider(speech.model);
      if (!provider) throw new GatewayError('This speech model does not support WebSocket. Choose an HTTP speech route or a compatible model.');
      if (!root) throw new GatewayError('No gateway is configured.');
      const path = speech.model.split('/').map(encodeURIComponent).join('/');
      let billableSpeechAttempt = false;
      try { return await streamRealtimeSpeech(speech, async (credentialSignal, session, tokenOptions) => {
        const endpoint = session ? 'v1/realtime/client_secrets' : `api/realtime/token/${path}`;
        // Avoid retrying providers that may charge before the client receives any audio.
        billableSpeechAttempt = provider === 'voicelab' || provider === 'evomlabs' || provider === 'hasabai' || provider === 'giggy';
        const response = await request(new URL(endpoint, root).href, { kind: 'realtime', provider }, {
          method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: session ? JSON.stringify({ session, expires_after: { anchor: 'created_at', seconds: 60 } })
            : tokenOptions || provider === 'palabraai'
              ? JSON.stringify({ sessionConfig: { providerOptions: { [provider]: tokenOptions ?? palabraBrowserSession } } }) : '{}',
          cache: 'no-store', signal: credentialSignal,
        });
        try { return await response.json(); } catch {
          credentialSignal.throwIfAborted();
          throw new GatewayError('The gateway returned an unreadable speech credential.');
        }
      }, signal, onPcm, provider === 'addisai' ? async (clip, requestId, recoverySignal) => {
        const replay: SpeechRequest = { model: speech.model, text: speech.text, outputFormat: 'mp3',
          providerOptions: { addisai: { clip_id: clip, client_request_id: requestId } } };
        const response = await request(new URL('api/speech', root).href, { kind: 'speech', provider }, {
          method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify(speechRequestBody('/api/speech', replay, provider)), cache: 'no-store', signal: recoverySignal,
        });
        return readSpeech('/api/speech', response, replay, recoverySignal);
      } : undefined); } catch (error) {
        if (billableSpeechAttempt && error instanceof Error) Object.assign(error, { billableSpeechAttempt: true });
        throw error;
      }
    },
    async startVideo(video: VideoRequest, signal?: AbortSignal, onPollDelay?: (ms: number) => void): Promise<string> {
      const match = /^([a-z0-9-]+)\/(\S.*)$/.exec(video.model);
      if (!match) throw new GatewayError('Choose a valid video model.');
      const { payload, pollAfterMs } = await videoRequest(videosUrl, match[1], {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(videoRequestBody(video)), signal,
      });
      const operation = readVideoOperation(payload, match[1]);
      if (pollAfterMs !== undefined) onPollDelay?.(pollAfterMs);
      return operation;
    },
    async getVideoStatus(operation: string, signal?: AbortSignal): Promise<VideoStatus> {
      const { provider, token } = videoOperationParts(operation);
      const { payload, pollAfterMs } = await videoRequest(videosUrl && `${videosUrl}/${provider}/${token}`, provider, { signal });
      const result = readVideoStatus(payload);
      if (result.status === 'pending' && !result.waitingForAction && pollAfterMs !== undefined)
        result.pollAfterMs = Math.max(result.pollAfterMs ?? 0, pollAfterMs);
      return result;
    },
    async transcribe(endpoint: GatewayTranscriptionEndpoint, model: string, file: File, options: TranscriptionOptions, signal: AbortSignal,
      preview: (text: string) => void = () => {}) {
      const match = /^([a-z0-9-]+)\/(\S+)$/.exec(model);
      if (!isTranscriptionEndpoint(endpoint) || !match) throw new GatewayError('Choose a model that supports this transcription route.');
      if (!root) throw new GatewayError('No gateway is configured.');
      signal.throwIfAborted();
      const init = await transcriptionBody(endpoint, model, file, options);
      const response = await request(new URL(endpoint.slice(1), root).href, { kind: 'transcription', provider: match[1] }, { ...init, method: 'POST', signal });
      if (endpoint === '/api/transcriptions/stream' || match[1] === 'kittenml' && response.headers.get('content-type')?.startsWith('text/event-stream'))
        return readTranscriptStream(response, preview, signal, model);
      const format = init.body instanceof FormData ? init.body.get('response_format') : undefined;
      if (format === 'text' || format === 'srt' || format === 'vtt') return readNativeTranscript(await response.text(), format, model);
      let payload: unknown;
      try { payload = await response.json(); } catch {
        signal.throwIfAborted();
        throw new GatewayError('The gateway returned an unreadable transcript.');
      }
      return readTranscript(payload, endpoint === '/v1/audio/transcriptions', model);
    },
    async completedTranscription(model: string, transcriptId: string, signal: AbortSignal) {
      const provider = qualifiedModelProvider(model);
      if (!provider) throw new GatewayError('Choose a transcription model.');
      const response = await request(root && new URL('api/transcriptions', root).href, { kind: 'transcription', provider }, {
        method: 'POST', signal, cache: 'no-store', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, audio: '', providerOptions: { [provider]: { transcript_id: transcriptId } } }),
      });
      return readTranscript(await response.json(), false, model);
    },
    async negotiateVoice(model: string, session: object, sdp: string, ttl: number | undefined, signal: AbortSignal): Promise<string> {
      const protocol = openAiVoiceProtocol(model);
      if (!protocol || !sdp) throw new GatewayError('Choose a supported OpenAI voice model.');
      const alias = openAiVoiceAlias(model);
      if (alias) {
        const audio = asRecord(asRecord(session)?.audio);
        session = { ...session, audio: { ...audio, output: { ...asRecord(audio?.output), voice: alias.voice } } };
      }
      async function post(path: string, body: object) {
        const response = await request(root && new URL(path, root).href, { kind: 'realtime', provider: 'openai' }, {
          method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
        });
        try { return await response.json(); } catch {
          signal.throwIfAborted();
          throw new GatewayError('The gateway returned an unreadable voice session.');
        }
      }
      if (protocol === 'live') {
        const result = await post('v1/live/sessions', { session: { ...session, model, store: false }, transport: { type: 'webrtc', sdp } });
        if (result?.transport?.type === 'webrtc' && typeof result.transport.sdp === 'string' && result.transport.sdp.trim()) return result.transport.sdp;
      } else if (ttl === undefined) {
        const path = model.split('/').map(encodeURIComponent).join('/');
        const result = await post(`api/realtime/session/${path}`, { sdp, sessionConfig: { providerOptions: { openai: session } } });
        if (typeof result?.sdp === 'string' && result.sdp.trim()) return result.sdp;
      } else {
        if (!Number.isInteger(ttl) || ttl < 1 || ttl > 7200) throw new GatewayError('Invalid OpenAI client-secret lifetime.');
        const result = await post('v1/realtime/client_secrets', { session: { ...session, model }, expires_after: { anchor: 'created_at', seconds: ttl } });
        const secret = result?.value;
        if (typeof secret !== 'string' || !secret || typeof result.expires_at !== 'number' || result.expires_at <= Date.now() / 1000)
          throw new GatewayError('The gateway returned an invalid or expired OpenAI client secret.');
        // Only the short-lived secret goes to this fixed provider URL, never Gateway credentials.
        const response = await requestHttp('https://api.openai.com/v1/realtime/calls', new Headers({ Authorization: `Bearer ${secret}` }),
          { method: 'POST', body: sdp, headers: { 'content-type': 'application/sdp' }, cache: 'no-store', signal }, fetcher);
        const answer = await response.text();
        if (answer.trim()) return answer;
      }
      throw new GatewayError('The gateway did not return a voice session SDP answer.');
    },
    async connectWorld(model: string, signal: AbortSignal) {
      if (model !== genieWorldModel) throw new GatewayError('Choose a compatible world model.');
      const path = 'api/realtime/token/google/genie-4';
      const response = await request(root && new URL(path, root).href, { kind: 'realtime', provider: 'google' }, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: '{}', cache: 'no-store', signal,
      });
      const credential = readWorldCredential(await response.json().catch(() => undefined));
      signal.throwIfAborted();
      if (!credential) throw new GatewayError('The gateway returned an invalid world credential.');
      return connectGoogleWorld(credential, signal);
    },
    async geminiLiveTransport(model: string, setup: object, mediaStream: MediaStream, audioElement: HTMLAudioElement, signal: AbortSignal) {
      if (!isGeminiLiveInteraction(model)) throw new GatewayError('Choose a Gemini Live Interactions model.');
      const path = `api/realtime/token/google/${model.slice(7)}`;
      const response = await request(root && new URL(path, root).href, { kind: 'realtime', provider: 'google' }, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, cache: 'no-store', signal,
        body: JSON.stringify({ sessionConfig: { providerOptions: { google: setup } } }),
      });
      const payload: unknown = await response.json().catch(() => undefined);
      signal.throwIfAborted();
      const credential = readWorldCredential(payload);
      const expiresAt = (payload as { expiresAt?: unknown } | undefined)?.expiresAt;
      if (!credential || !/^auth_tokens\/[0-9a-f]{64}$/i.test(credential.token) || typeof expiresAt !== 'number')
        throw new GatewayError('The gateway returned an invalid Gemini Live credential.');
      const { GoogleGenAI, InteractionWebRTCTransport } = await import('@google/genai');
      signal.throwIfAborted();
      const ai = new GoogleGenAI({ apiKey: credential.token, apiVersion: 'v1beta' });
      return async () => {
        signal.throwIfAborted();
        if (expiresAt <= Date.now() / 1000) throw new GatewayError('The Gemini Live credential expired. Start a new voice session.');
        const transport = new InteractionWebRTCTransport({ mediaStream, audioElement });
        const abort = () => transport.close();
        signal.addEventListener('abort', abort, { once: true });
        try {
          const session = await ai.interactions.connect(credential.interaction, { transport, api_version: 'v1beta' }, { timeout_ms: 20_000 });
          signal.throwIfAborted();
          return session;
        } catch (error) {
          transport.close();
          if (signal.aborted) signal.throwIfAborted();
          throw new GatewayError('Could not connect to Gemini Live.');
        } finally { signal.removeEventListener('abort', abort); }
      };
    },
    async realtimeVoiceCredential(model: string, tokenOptions: object, signal: AbortSignal) {
      const provider = socketVoiceProvider(model);
      if (!provider) throw new GatewayError('Choose a compatible realtime voice model.');
      const path = `api/realtime/token/${provider}/${encodeURIComponent(model.slice(provider.length + 1))}`;
      const response = await request(root && new URL(path, root).href, { kind: 'realtime', provider }, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ sessionConfig: { providerOptions: { [provider]: tokenOptions } } }),
      });
      let payload: unknown;
      try { payload = await response.json(); } catch {
        signal.throwIfAborted();
        throw new GatewayError('The gateway returned an unreadable voice credential.');
      }
      signal.throwIfAborted();
      return voiceSocketCredential(provider, payload, model);
    },
    async omnioCredential(options: object, signal: AbortSignal) {
      const response = await request(root && new URL(`api/realtime/token/${omnioModel}`, root).href, { kind: 'realtime', provider: 'soniox' }, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ sessionConfig: { providerOptions: { soniox: options } } }),
      });
      const result: unknown = await response.json().catch(() => undefined);
      signal.throwIfAborted();
      return readOmnioCredential(result);
    },
    async agentVoiceSession(model: string, sdp: string, signal: AbortSignal, options?: { language?: string; diarization_ms?: number }) {
      const sado = model === 'voicelab/sado-v2-live';
      const provider = sado ? 'voicelab' : providerVoiceForModel(model);
      if (!root || !provider || (!sado && provider !== 'db60')) throw new GatewayError('Choose a compatible gateway voice model.');
      const response = await request(new URL(`api/realtime/session/${model}`, root).href, { kind: 'realtime', provider }, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, cache: 'no-store', signal,
        body: JSON.stringify({ sdp, ...(sado && { sessionConfig: { providerOptions: { voicelab: options ?? {} } } }) }),
      });
      const answer = await response.json();
      signal.throwIfAborted();
      if (typeof answer?.sdp !== 'string' || !answer.sdp.startsWith('v=0')) throw new GatewayError('Invalid voice session answer.');
      return answer.sdp as string;
    },
    async providerVoiceCredential(model: string, options: object, signal: AbortSignal) {
      const provider = providerVoiceForModel(model);
      if (!root || !provider) throw new GatewayError('Choose a compatible gateway voice model.');
      const broker = provider === 'orbitali' || provider === 'phonic' || provider === 'fourhz' || provider === 'voicelab' || provider === 'superagentslabs' || provider === 'db60' || provider === 'retellai' || provider === 'telenow' || provider === 'hamsa' || provider === 'pyai' || provider === 'suissespeech';
      const path = broker ? `api/realtime/token/${provider === 'phonic' ? model.split('/').map(encodeURIComponent).join('/') : model}` : 'v1/realtime/client_secrets';
      const providerOptions = { [provider]: provider === 'palabraai' ? palabraBrowserSession : options };
      const response = await request(new URL(path, root).href, { kind: 'realtime', provider }, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, cache: 'no-store', signal,
        body: JSON.stringify(broker ? { sessionConfig: { providerOptions } } : { session: { model }, providerOptions }),
      });
      const result: unknown = await response.json().catch(() => undefined);
      signal.throwIfAborted();
      return readProviderVoiceCredential(provider, result, model);
    },
    async liveTranscriptionCredential(model: string, options: LiveTranscriptionOptions | string | undefined, signal: AbortSignal) {
      const { language, google, speechmatics, chatTurns, native, catalogRealtime } = typeof options === 'string' ? { language: options } : options ?? {};
      const knownProvider = liveTranscriptionProvider(model);
      if (!knownProvider && /^(aquavoice|reson8|returnzero|fourhz|sm|shihab|superagentslabs|vatistech|meetwave|plotweaver)\//.test(model)) throw new GatewayError('Unsupported microphone transcription model.');
      const provider = knownProvider ?? (catalogRealtime ? /^([a-z0-9-]+)\/.+$/u.exec(model)?.[1] : undefined);
      if (!provider) throw new GatewayError('Choose a compatible microphone transcription model.');
      const addis = provider === 'addisai' ? { ...native, request_id: addisRequestId(native?.request_id) } : undefined;
      const nativeSecret = provider === 'openai' || provider === 'morph';
      const path = nativeSecret || provider === 'together' ? 'v1/realtime/client_secrets' : `api/realtime/token/${model.split('/').map(encodeURIComponent).join('/')}`;
      const body = provider === 'speechall' ? { sessionConfig: { providerOptions: { speechall: { language: language?.trim() || 'en' } } } }
        : provider === 'aquavoice' ? { sessionConfig: { providerOptions: { aquavoice: { 'Aqua-User': native?.['Aqua-User'] } } } }
        : !knownProvider ? { sessionConfig: { inputAudioTranscription: language && language !== 'auto' ? { language } : undefined,
        providerOptions: { [provider]: native ?? {} } } }
        : nativeSecret ? { session: openAITranscriptionSession(model, language, native),
        ...(provider === 'morph' ? { expires_after: { anchor: 'created_at', seconds: 60 } } : {}) }
        : provider === 'together' ? { session: { model } }
        : addis ? { sessionConfig: { providerOptions: { addisai: addis } } }
        : provider === 'google' ? { sessionConfig: { providerOptions: { google: {
          uses: 1, bidiGenerateContentSetup: { ...native, ...googleLiveTranscriptionSetup(model, google ?? language) },
        } } } }
          : provider === 'gladia' ? { sessionConfig: { providerOptions: { gladia: {
            ...(language && language !== 'auto' ? { language_config: { languages: [language] } } : {}), ...native,
            encoding: 'wav/pcm', sample_rate: 16000, channels: 1, bit_depth: 16,
            messages_config: { receive_partial_transcripts: true, receive_final_transcripts: true, receive_lifecycle_events: true },
            ...(chatTurns ? { end_of_turn: true, finals: 'end_of_turn' } : {}),
          } } } } : provider === 'soniox' ? { sessionConfig: { providerOptions: { soniox: { expires_in_seconds: 60 } } } }
            : provider === 'mistral' ? { sessionConfig: { providerOptions: { mistral: { ttl_seconds: 60 } } } }
              : provider === 'palabraai' ? { sessionConfig: { providerOptions: { palabraai: palabraBrowserSession } } }
                : provider === 'speechmatics' ? { sessionConfig: { providerOptions: { speechmatics: { ttl: 60, region: speechmaticsRegion(speechmatics?.region) } } } }
                  : provider === 'smallestai' ? { sessionConfig: { providerOptions: { smallestai: { ttl_seconds: 60 } } } }
                    : provider === 'cartesia' ? { sessionConfig: { providerOptions: { cartesia: { expires_in: 60 } } } } : {};
      const response = await request(root && new URL(path, root).href, { kind: 'realtime', provider }, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal,
      });
      let payload: unknown;
      try { payload = await response.json(); } catch {
        signal.throwIfAborted();
        throw new GatewayError('The gateway returned an unreadable microphone session credential.');
      }
      return readLiveTranscriptionCredential(model, payload, language, speechmatics?.region, provider === 'fourhz' ? native : addis, catalogRealtime);
    },
    decideChoiceResult,
    async extract(model: string, fields: Record<string, Experimental_ExtractionField>,
      state: readonly ({ type: 'text'; text: string } | { type: 'file'; filename: string; mediaType: string; data: { type: 'data'; data: string } })[],
      referenceDate?: string, signal?: AbortSignal,
      options?: Pick<import('./hostedMcp.ts').HostedExtraction, 'reasoning' | 'maxOutputTokens'>): Promise<unknown> {
      const provider = qualifiedModelProvider(model);
      if (!provider) throw new GatewayError('Choose a valid language model.');
      const response = await request(root && new URL('api/extractions', root).href, { kind: 'chat', provider }, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ model, fields, state, referenceDate, reasoning: options?.reasoning, maxOutputTokens: options?.maxOutputTokens }), signal,
      });
      return response.json();
    },
    async decideSearch(endpoint: GatewayDecisionEndpoint, model: string, input: JSONValue, predicates: readonly string[], signal: AbortSignal) {
      const provider = /^([a-z0-9-]+)\/.+$/u.exec(model)?.[1];
      if (!provider || !gatewayDecisionEndpoints.includes(endpoint) || !predicates.length || predicates.length > 32)
        throw new GatewayError('Invalid Decisions search request.');
      const response = await request(root && new URL(endpoint.slice(1), root).href, { kind: 'decision', provider }, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(decisionSearchBody(endpoint, model, input, predicates)), signal,
      });
      const scores = readDecisionSearch(endpoint, await response.json(), predicates.length);
      signal.throwIfAborted();
      if (!scores) throw new GatewayError('Invalid Decisions search response.');
      return scores;
    },
    async decideChoice(endpoint: GatewayDecisionEndpoint, choice: DecisionChoice, signal?: AbortSignal) {
      return (await decideChoiceResult(endpoint, choice, signal)).choice;
    },
    async steerManagedAgent(endpoint: GatewayChatEndpoint, model: string, sessionReference: string, submissionId: string,
      text: string | undefined, signal: AbortSignal) {
      const provider = model.startsWith('omnara/agent/') ? 'omnara' : managedAgentProvider(model) ?? (qualifiedModelProvider(model) === 'openai' ? 'openai' : undefined);
      if (!provider || !gatewayChatEndpoints.includes(endpoint))
        throw new GatewayError('Choose a managed agent supported by this gateway route.');
      const url = root && new URL(endpoint.slice(1), root).href;
      const options = { session_reference: sessionReference, session_input: { submission_id: submissionId,
        ...(text === undefined ? { cancel: true } : { text }) } };
      const response = await request(url, { kind: 'chat', provider }, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, signal,
        body: JSON.stringify({ model, ...(endpoint === '/v1/responses' ? { input: [] } : { messages: [] }),
          ...managedAgentRequestOptions(provider, options, endpoint === '/api/chat'),
        }),
      });
      const result = await response.json() as { accepted?: unknown } | null;
      if (typeof result?.accepted !== 'boolean') throw new GatewayError('The gateway did not acknowledge the message.');
      return result.accepted;
    },
    chatTransport(endpoint: GatewayChatEndpoint = '/api/chat', onWait?: ChatRetryProgress) {
      const retry = (model: unknown): ChatRetryOptions => ({ checkpoint: typeof model === 'string' && model.startsWith('moonshot/agent/'), onWait });
      // Extraction uses a language model. As for selection candidates, merge only its named provider key.
      const chatProviders = (selection: ReturnType<typeof modelSelection>, extraction: unknown) => {
        const provider = qualifiedModelProvider(extraction);
        return [...new Set([...(selection ? modelSelectionProviders(selection) : []), ...(provider ? [provider] : [])])];
      };
      if (endpoint !== '/api/chat') return nativeChatTransport(endpoint, (model, skills, hostedMcp, selection, metadata, chatId) => {
        const provider = qualifiedModelProvider(model);
        if (!provider) throw new GatewayError('Choose a valid chat model.');
        if (!root) throw new GatewayError('No gateway is configured. Choose Route → Direct to chat with a provider.');
        const url = new URL(endpoint.slice(1), root).href;
        return { url, model, gateway: true, fetch: async (_input, init) => {
          const headers = new Headers(init?.headers);
          const beta = endpoint === '/v1/responses' && provider === 'openai' && headers.get('openai-beta');
          const protocol = provider === 'anthropic' ? anthropicChatProtocolHeaders(headers) : new Headers();
          if (chatId && /^[\x20-\x7e]{1,256}$/.test(chatId)) protocol.set('X-Streaik-Conversation-Id', chatId);
          if (beta) protocol.set('OpenAI-Beta', beta);
          if ((endpoint === '/v1/responses' || endpoint === '/v1/messages') && headers.get(hostedActivityHeader) === '1') protocol.set(hostedActivityHeader, '1');
          if (headers.get(mcpContextHeader) === '1') protocol.set(mcpContextHeader, '1');
          const auth: CredentialRequest = selection ? { kind: 'decision', provider: qualifiedModelProvider(selection.model)! } : { kind: 'chat', provider };
          // Thaura's saved language form configures its Chat Completions-backed routes only.
          const outgoing = selection || !init || provider === 'thaura' && endpoint === '/v1/messages'
            ? init : withScopedChatOptions(init, provider, metadata);
          const continuation = endpoint === '/v1/messages' && provider === 'anthropic' && typeof init?.body === 'string'
            && typeof asRecord(asRecord(JSON.parse(init.body))?.resumption)?.token === 'string';
          return expectEventStream(await request(url, auth, outgoing, protocol, hostedSkillProviders(skills), hostedSearchProviders(hostedMcp),
            chatProviders(selection, hostedMcp.find(tool => tool.type === 'extraction')?.model),
            hostedMcp.some(tool => tool.type === 'skill_discovery'), selection || continuation ? undefined : retry(model)));
        } };
      });
      return new GatewayChatTransport({
        api: chatUrl,
        prepareSendMessagesRequest: async ({ id, messages, body, headers }) => {
          const hostedMcp = Array.isArray(body?.hostedMcp) ? body.hostedMcp as HostedMcpTool[] : [];
          const skills = Array.isArray(body?.hostedSkills) ? body.hostedSkills as HostedSkill[] : [];
          const plugins = Array.isArray(body?.hostedPlugins) ? body.hostedPlugins as HostedPlugin[] : [];
          const selection = modelSelection(body?.hostedModelSelection);
          const tools = [...(Array.isArray(body?.tools) ? body.tools : []), ...hostedMcp.map(apiChatHostedMcp),
            ...(skills.length ? [apiChatHostedSkills(skills)] : []), ...(plugins.length ? [apiChatHostedPlugins(plugins)] : []),
            ...(selection ? [apiChatModelSelectionTool(selection)] : [])];
          const model = selection ? undefined : body?.model;
          const video = await prepareVideoAttachments(messages, !hostedMcp.some(tool => tool.type === 'extraction') && typeof model === 'string' && model.startsWith('openai/')
            ? videoReadMode(asRecord(body?.providerMetadata)?.openai) : undefined, false);
          const history = apiChatResponsesHistory(video.messages, model, body?.providerMetadata);
          const outgoing = new Headers(headers);
          if (body?.mcpContext === true) outgoing.set(mcpContextHeader, '1');
          return { headers: outgoing, body: {
            model: selection?.model ?? body?.model, messages: history, id, ...(tools.length ? { tools } : {}),
            ...(body?.providerMetadata && { providerMetadata: body.providerMetadata }),
            ...(body?.anthropicMaxResumptions !== undefined && { anthropicMaxResumptions: body.anthropicMaxResumptions }),
            ...(body?.structure && { response_format: body.structure }),
            reasoning: chatReasoning(body?.reasoning),
            toolChoice: chatToolChoice(body?.toolChoice),
          } };
        },
        fetch: async (input, init) => {
          if (input !== (chatUrl ?? '/api/chat') || init?.method !== 'POST' || typeof init.body !== 'string') {
            throw new GatewayError('Unexpected chat request.');
          }
          const { anthropicMaxResumptions, ...wire } = JSON.parse(init.body);
          const { model, tools } = wire as { model?: unknown; tools?: unknown };
          const selection = readApiChatModelSelection(model, tools);
          const provider = qualifiedModelProvider(selection?.model ?? model);
          if (!provider) throw new GatewayError('Choose a valid chat model.');
          // An explicit protocol opt-in passes through this transport, never arbitrary SDK or body headers.
          const headers = new Headers(init.headers);
          const beta = headers.get('openai-beta');
          const protocol = provider === 'anthropic' || selection ? anthropicChatProtocolHeaders(headers) : new Headers();
          if (beta && (provider !== 'anthropic' || selection)) protocol.set('OpenAI-Beta', beta);
          if (headers.get(mcpContextHeader) === '1') protocol.set(mcpContextHeader, '1');
          const resume = !selection && provider === 'anthropic' && isResumable(asRecord(wire.providerMetadata)?.anthropic);
          if (resume) withAnthropicResumptionBeta(protocol);
          const send = async (body: string, retryInitial: boolean) => expectEventStream(await request(chatUrl,
            { kind: selection ? 'decision' : 'chat', provider }, { ...init, body }, protocol,
            apiChatHostedSkillProviders(tools), apiChatHostedSearchProviders(tools), chatProviders(selection, apiChatExtractionModel(tools)),
            apiChatHasHostedSkillDiscovery(tools), !selection && retryInitial ? retry(model) : undefined));
          const body = anthropicMaxResumptions === undefined ? init.body : JSON.stringify(wire);
          if (!resume) return send(body, true);
          let initial = true;
          return compatibilityAnthropicStream(next => { const first = initial; initial = false; return send(next, first); },
            body, maxAnthropicResumptions(anthropicMaxResumptions), init.signal ?? undefined);
        },
      });
    },
  };
}

export type Gateway = ReturnType<typeof createGateway>;
export { supportsScopedChatOptions } from './nativeToolOptions.ts';
export { clientToolSearchName } from './toolSearch.ts';
export { anthropicEditor, anthropicMemory, anthropicMemoryName, applyPatchName, hasApplyPatch, isAnthropicEditorName } from './nativeEditors.ts';
export { lyriaChatHistory, lyriaChatModel } from './lyriaChat.ts';
