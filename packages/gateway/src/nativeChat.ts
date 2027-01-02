import { APICallError, convertToModelMessages, jsonSchema, streamText, StreamProviderError, tool, wrapLanguageModel } from 'ai';
import type { ChatTransport, InferUIMessageChunk, JSONSchema7, ToolSet } from 'ai';
import { hasThinkingEstimates, isResumable, maxAnthropicResumptions, nativeAnthropicStream, withAnthropicResumptionBeta } from './anthropicResumption.ts';
import { anthropicEditor, anthropicMemory, anthropicMemoryName, applyPatchName, hasApplyPatch } from './nativeEditors.ts';
import { asRecord, createDirectMetrics } from './directMetrics.ts';
import { nativeSources } from './nativeSources.ts';
import type { DirectMetricsOptions } from './directMetrics.ts';
import { chatToolChoice, GatewayError } from './index.ts';
import type { ChatMessage, ChatMessageMetadata, NativeChatEndpoint } from './index.ts';
import { earlyStreamError, nativeStreamError, safeMessage } from './errorDetails.ts';
import { abliterationOptions, anthropicChatProtocolHeaders, extendNativeTools, mergeAnthropicMessagesOptions, mergeAnthropicResponsesOptions, mergeOpenAIResponsesOptions } from './nativeToolOptions.ts';
import { clientToolSearchName, deferredToolReferences } from './toolSearch.ts';
import { withNativeHostedSkills } from './hostedSkills.ts';
import type { HostedSkill } from './hostedSkills.ts';
import { withNativeHostedPlugins } from './hostedPlugins.ts';
import type { HostedPlugin } from './hostedPlugins.ts';
import { withNativeHostedMcp } from './hostedMcp.ts';
import type { HostedMcpTool } from './hostedMcp.ts';
import { hostedFormCapture, hostedFormHistory } from './hostedMcpForms.ts';
import { modelSelection, withResponsesModelSelection } from './hostedModelSelection.ts';
import type { HostedModelSelection } from './hostedModelSelection.ts';
import { responsesMcpOutput, responsesMcpReplay } from './responsesMcp.ts';
import { hostedActivityHeader, hostedActivityRelay, withoutHostedActivity } from './hostedActivity.ts';
import { mcpContextHeader, takeMcpContext } from './mcpContextStream.ts';
import { isOpenAIMultiAgent, openAIResponsesCapture, prepareOpenAIResponsesHistory } from './openAIResponsesHistory.ts';
import { anthropicToolSearchCapture, prepareAnthropicToolSearchHistory } from './anthropicToolSearchHistory.ts';
import { normalizeDirectAnthropicCallers, prepareAnthropicProgramHistory } from './anthropicProgramHistory.ts';
import { asyncDialect, captureNativeAsync, configureNativeAsync, nativeAsyncKey, prepareNativeAsyncReplay } from './nativeAsyncTools.ts';
import { managedAgentOptions, managedAgentProvider, managedAgentRequestOptions, managedSessionReference, nativeManagedAgentRelay, sciSpaceNativeHistory, scopeManagedHistory } from './managedAgentHistory.ts';
import { copilotContinuation, copilotCreationTool, copilotModel, readCopilotCreation, withoutCopilotActivities } from './copilotHistory.ts';
import { lyriaChatModel, sendLyriaNative } from './lyriaChat.ts';

function copilotOptions(messages: ChatMessage[], metadata: unknown) {
  const options = asRecord(asRecord(metadata)?.copilot);
  const reference = copilotContinuation(messages);
  return reference !== undefined || options
    ? { ...(reference !== undefined && { continuation: reference }), ...options } : undefined;
}

function copilotResult(value: unknown) {
  const event = asRecord(value);
  const metadata = asRecord(event?.copilot ?? asRecord(event?.response)?.copilot ?? asRecord(event?.metadata)?.copilot);
  if (typeof metadata?.continuation !== 'string') return;
  const sources = Array.isArray(metadata.sources) ? metadata.sources.flatMap(value => {
    const source = asRecord(value);
    if (typeof source?.url !== 'string') return [];
    const url = URL.parse(source.url);
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return [];
    return [{ url: url.href, title: typeof source.title === 'string' ? source.title : url.href }];
  }) : [];
  return { continuation: metadata.continuation, sources };
}

function chatCompletionReasoning(model: Parameters<typeof wrapLanguageModel>[0]['model']) {
  return wrapLanguageModel({ model, middleware: { specificationVersion: 'v4', async wrapStream({ doStream }) {
    const result = await doStream();
    let index = 0;
    let active: string | undefined;
    return { ...result, stream: result.stream.pipeThrough(new TransformStream({ transform(part, controller) {
      // The OpenAI Chat adapter does not interpret compatible-provider reasoning extensions.
      if (part.type === 'raw') {
        const choices = asRecord(part.rawValue)?.choices;
        const choice = Array.isArray(choices) ? choices.map(asRecord).find(choice => choice?.index === 0) : undefined;
        const delta = asRecord(choice?.delta);
        const text = [delta?.reasoning_content, delta?.reasoning].find(value => typeof value === 'string' && value.length > 0);
        if (typeof text === 'string') {
          if (!active) {
            active = `chat-reasoning-${index++}`;
            controller.enqueue({ type: 'reasoning-start', id: active });
          }
          controller.enqueue({ type: 'reasoning-delta', id: active, delta: text });
        }
      } else if (active && (part.type === 'text-start' || part.type === 'tool-input-start' || part.type === 'finish' || part.type === 'error')) {
        controller.enqueue({ type: 'reasoning-end', id: active });
        active = undefined;
      }
      controller.enqueue(part);
    }, flush(controller) {
      if (active) controller.enqueue({ type: 'reasoning-end', id: active });
    } })) };
  } } });
}

function withNativeReasoning(body: RequestInit['body'], endpoint: NativeChatEndpoint, effort: unknown): RequestInit['body'] {
  if ((effort !== 'low' && effort !== 'medium' && effort !== 'high') || typeof body !== 'string') return body;
  const request = asRecord(JSON.parse(body));
  if (!request) return body;
  const key = (name: string) => Object.keys(request).find(key => key.toLowerCase() === name) ?? name;
  const addEffort = (name: string) => {
    const field = key(name);
    const config = asRecord(request[field]);
    if (name === 'reasoning' && asRecord(asRecord(config?.experimental)?.persistent)) return;
    if (field in request && (!config || Object.keys(config).some(key => key.toLowerCase() === 'effort'))) return;
    request[field] = { ...config, effort };
  };
  if (endpoint === '/v1/responses') addEffort('reasoning');
  else if (endpoint === '/v1/chat/completions') {
    if (!(key('reasoning_effort') in request)) request.reasoning_effort = effort;
  } else {
    const thinking = key('thinking');
    if (!(thinking in request)) request.thinking = { type: 'adaptive' };
    if (asRecord(request[thinking])?.type === 'adaptive') addEffort('output_config');
  }
  return JSON.stringify(request);
}

function withNativeStructure(body: RequestInit['body'], endpoint: NativeChatEndpoint, value: unknown): RequestInit['body'] {
  if (value === undefined) return body;
  const format = asRecord(value);
  if (!format || format.type !== 'json_schema' || typeof format.name !== 'string' || !asRecord(format.schema))
    throw new GatewayError('Invalid structure.');
  const request = typeof body === 'string' ? asRecord(JSON.parse(body)) : undefined;
  if (!request) throw new GatewayError('This route does not support Structure.');
  const merge = (key: string, fields: Record<string, unknown>) => {
    const existing = Object.keys(request).find(name => name.toLowerCase() === key);
    request[existing ?? key] = { ...asRecord(existing ? request[existing] : undefined), ...fields };
  };
  if (endpoint === '/v1/responses') merge('text', { format });
  else if (endpoint === '/v1/chat/completions') {
    const { type, ...json_schema } = format;
    const previous = Object.keys(request).find(key => key.toLowerCase() === 'response_format');
    request[previous ?? 'response_format'] = { type, json_schema };
  } else {
    if (format.strict === false) throw new GatewayError('Messages only supports strict structured output.');
    merge('output_config', { format: { type: 'json_schema', schema: format.schema } });
  }
  return JSON.stringify(request);
}

const googleReplayPrefix = 'streaik-google-replay-v1:';

function reasoningHistory(messages: ChatMessage[], endpoint: NativeChatEndpoint, model: string | undefined, googleResponses: boolean) {
  const googleModel = googleResponses && model?.startsWith('google/') ? model.slice('google/'.length) : undefined;
  return messages.map(message => ({ ...message, parts: message.parts.flatMap<ChatMessage['parts'][number]>(part => {
    if (part.type !== 'reasoning') return [part];
    const encrypted = part.providerMetadata?.openai?.reasoningEncryptedContent;
    if (typeof encrypted === 'string' && encrypted.startsWith(googleReplayPrefix)) {
      if (!googleModel) return [];
      try {
        // The finish frame's model metadata may not have landed when a fast client tool completes.
        return asRecord(JSON.parse(encrypted.slice(googleReplayPrefix.length)))?.model === googleModel ? [part] : [];
      } catch { return []; }
    }
    const google = asRecord(part.providerMetadata?.google?.googleInteractionsReplay);
    if (googleModel && google?.model === googleModel && google.media !== true) {
      // API Chat snapshots have the same ordered steps. Media slots need their API Chat payloads.
      return [{ ...part, providerMetadata: { ...part.providerMetadata,
        openai: { reasoningEncryptedContent: googleReplayPrefix + JSON.stringify(google) } } }];
    }
    const anthropic = part.providerMetadata?.anthropic;
    if (endpoint === '/v1/messages' && model && asRecord(anthropic?.nativeMessagesStep)?.model === model) return [part];
    if (model === undefined || model !== message.metadata?.model) return [];
    return (endpoint === '/v1/messages' && (!!anthropic?.signature || !!anthropic?.redactedData)
      || endpoint === '/v1/responses' && !!encrypted) ? [part] : [];
  }) }));
}

type NativeTarget = {
  url: string;
  model: string;
  gateway?: boolean;
  gatewayErrors?: boolean;
  agentResponses?: boolean;
  direct?: DirectMetricsOptions;
  requestBody?: (body: RequestInit['body']) => RequestInit['body'];
  fetch: typeof fetch;
};

function readGatewayMetrics(event: unknown): ChatMessageMetadata['gateway'] {
  const frame = asRecord(event);
  const envelope = asRecord(frame?.response) ?? asRecord(frame?.message) ?? frame;
  const metrics = asRecord(asRecord(envelope?.metadata)?.gateway);
  if (!metrics) return;
  const { ttft, tps, cost } = metrics;
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  return { ttft: number(ttft), tps: number(tps), cost: number(cost) };
}

function nativeAttachmentMessages(messages: ChatMessage[], endpoint: NativeChatEndpoint): ChatMessage[] {
  return messages.map(message => message.role !== 'user' ? message : { ...message, parts: message.parts.map(part => {
    if (part.type !== 'file') return part;
    const image = part.mediaType.startsWith('image/');
    const pdf = part.mediaType === 'application/pdf';
    if (/^https?:\/\//i.test(part.url)) {
      if (image || (pdf && endpoint !== '/v1/chat/completions')) return part;
      return { type: 'text', text: `\n\nLink: ${part.url}` };
    }
    if (image || pdf || endpoint === '/v1/responses' || (endpoint === '/v1/messages' && part.mediaType === 'text/plain')) return part;
    throw new GatewayError('This route does not support one of the attached file types. Use a compatible route or convert text files to text.');
  }) });
}

function messagesArtifacts(stream: ReadableStream<InferUIMessageChunk<ChatMessage>>) {
  return stream.pipeThrough(new TransformStream<InferUIMessageChunk<ChatMessage>, InferUIMessageChunk<ChatMessage>>({
    transform(chunk, controller) {
      if (chunk.type === 'tool-output-available' && chunk.toolCallId.startsWith('streaik_download_') &&
          chunk.providerMetadata?.anthropic?.serverName === 'streaik-artifacts' && typeof chunk.output === 'string') {
        // The native Messages wire format only accepts text in an MCP result.
        try {
          const output = asRecord(JSON.parse(chunk.output));
          if (Array.isArray(output?.content) && asRecord(asRecord(output._meta)?.['streaik/gateway'])?.provider === 'anthropic') {
            controller.enqueue({ ...chunk, output, providerExecuted: true });
            return;
          }
        } catch { /* A malformed result is still displayable as ordinary tool output. */ }
      }
      controller.enqueue(chunk);
    },
  }));
}

export function nativeChatTransport(endpoint: NativeChatEndpoint, resolve: (model: string, skills: readonly HostedSkill[], hostedMcp: readonly HostedMcpTool[],
  selection?: HostedModelSelection, providerMetadata?: unknown, chatId?: string) => NativeTarget): ChatTransport<ChatMessage> {
  return {
    async sendMessages({ chatId, messages, body, headers, abortSignal }) {
      const { model, tools: definitions, toolChoice, instructions: gatewayInstructions, mcpInstructions, providerMetadata,
        hostedSkills, hostedMcp, hostedPlugins, hostedModelSelection, reasoning, clientAsync, structure, onMcpContext, anthropicMaxResumptions } = asRecord(body) ?? {};
      if (typeof model !== 'string') throw new GatewayError('Choose a model for this route.');
      const skills = Array.isArray(hostedSkills) ? hostedSkills as HostedSkill[] : [];
      const hosted = Array.isArray(hostedMcp) ? hostedMcp as HostedMcpTool[] : [];
      const requestedSelection = endpoint === '/v1/responses' ? modelSelection(hostedModelSelection) : undefined;
      const target = resolve(model, skills, hosted, requestedSelection, providerMetadata, chatId);
      if (target.gateway && !requestedSelection && model === lyriaChatModel)
        return sendLyriaNative(endpoint, target, messages, asRecord(providerMetadata)?.google, headers, abortSignal);
      const selection = target.gateway ? requestedSelection : undefined;
      const copilot = target.gateway && !selection && model === copilotModel;
      const copilotRequest = copilot ? copilotOptions(messages, providerMetadata) : undefined;
      const managedProvider = target.gateway ? managedAgentProvider(model, providerMetadata) : undefined;
      const managed = managedProvider ? nativeManagedAgentRelay(managedProvider, model) : undefined;
      const sessionReference = managed && managedSessionReference(messages, model, managedProvider);
      const forms = target.gateway ? hostedFormHistory(messages) : undefined;
      const formCapture = target.gateway ? hostedFormCapture() : undefined;
      const cleanHistory = withoutCopilotActivities(scopeManagedHistory(forms?.messages ?? messages, model, false));
      const mcpRoute = endpoint === '/v1/responses' && !managed
        ? target.agentResponses ? 'agent' : target.requestBody ? undefined : target.gateway ? 'gateway' : 'direct'
        : undefined;
      // A selector is not a known inference model, even if it is also a candidate.
      const historyModel = selection ? undefined : model;
      const mcpReplay = mcpRoute ? responsesMcpReplay(cleanHistory, target.url, historyModel, mcpRoute) : undefined;
      const previous = selection ? undefined : messages.at(-1);
      const mcpOutput = mcpRoute ? responsesMcpOutput(target.url, model, previous?.role === 'assistant' ? previous : undefined) : undefined;
      const mcp = target.gateway ? hosted : [];
      const plugins = target.gateway && Array.isArray(hostedPlugins) ? hostedPlugins as HostedPlugin[] : [];
      const hostedActivity = target.gateway && !managed && (endpoint === '/v1/responses' || endpoint === '/v1/messages') && (mcp.length || skills.length || plugins.length)
        ? hostedActivityRelay() : undefined;
      const googleResponses = target.gateway === true && !managed && !selection && !target.requestBody
        && endpoint === '/v1/responses' && model.startsWith('google/');
      const openAIResponses = !managed && !target.requestBody && endpoint === '/v1/responses' && model.startsWith('openai/');
      const anthropic = !target.requestBody && model.startsWith('anthropic/');
      const anthropicOptions = anthropic ? asRecord(asRecord(providerMetadata)?.anthropic) : undefined;
      const anthropicLimit = anthropicOptions?.max_tokens;
      const nativeOptions = openAIResponses ? asRecord(asRecord(providerMetadata)?.openai) : undefined;
      const nativeTools = Array.isArray(nativeOptions?.tools) ? nativeOptions.tools : [];
      const search = nativeTools.map(asRecord).find(tool => tool?.type === 'tool_search');
      const registerSearch = openAIResponses && (!!search || messages.some(message => message.parts.some(part =>
        (part.type === 'dynamic-tool' && part.toolName === 'tool_search' || part.type === 'tool-tool_search') &&
        typeof part.callProviderMetadata?.openai?.itemId === 'string')));
      const beta = openAIResponses ? new Headers(headers).get('openai-beta') : null;
      const multiAgent = openAIResponses && !managed && isOpenAIMultiAgent(providerMetadata);
      const replayOpenAI = openAIResponses && !managed && !selection && !copilot;
      const fileRead = mcp.some(tool => tool.type === 'file_read');
      const extraction = fileRead || mcp.some(tool => tool.type === 'extraction') || !!target.requestBody;
      const videoMode = replayOpenAI && !extraction ? videoReadMode(nativeOptions) : undefined;
      const video = await prepareVideoAttachments(mcpReplay?.messages ?? cleanHistory, videoMode, true);
      const requestedInclude = nativeOptions?.include;
      const include = videoMode ? [...new Set([...(Array.isArray(requestedInclude) ? requestedInclude : []), 'reasoning.encrypted_content'])] : requestedInclude;
      const replayReasoning = include === undefined || Array.isArray(include) && include.includes('reasoning.encrypted_content');
      const agentOutput = replayOpenAI
        ? openAIResponsesCapture(model, multiAgent, mcpRoute === 'gateway' ? mcpOutput?.observe : undefined, replayReasoning) : undefined;
      const dialect = clientAsync === true && !target.requestBody && !managed && !selection && !multiAgent ? asyncDialect(endpoint, model) : undefined;
      if (clientAsync === true && !dialect) throw new GatewayError('Client Wait requires native Responses or Messages.');
      const asyncCapture = dialect ? captureNativeAsync(dialect) : undefined;
      const asyncHistory = prepareNativeAsyncReplay(video.messages, endpoint, model);
      const nativeHistory = prepareOpenAIResponsesHistory(asyncHistory.messages,
        model, replayOpenAI, multiAgent, mcpReplay?.hostedHistory, target.gateway, replayReasoning);
      const anthropicMessages = anthropic && endpoint === '/v1/messages' && !managed;
      const resume = anthropicMessages && isResumable(anthropicOptions);
      const estimateThinking = anthropicMessages && hasThinkingEstimates(new Headers(headers));
      let estimatedThinkingTokens: number | undefined;
      let reportedEstimate: number | undefined;
      let anthropicStopReason: string | undefined;
      const anthropicProgram = prepareAnthropicProgramHistory(nativeHistory.messages, anthropicMessages ? model : undefined);
      const anthropicHistory = prepareAnthropicToolSearchHistory(anthropicProgram.messages, anthropicMessages ? model : undefined);
      const attachmentReplacements = new Map(video.replacements);
      const uiHistory = withoutHostedActivity(reasoningHistory(anthropicHistory.messages, endpoint, replayReasoning ? historyModel : undefined, googleResponses));
      const preparedHistory = extraction ? prepareExtractionAttachments(uiHistory, endpoint, attachmentReplacements,
        (fileRead || !!target.requestBody) && !mcp.some(tool => tool.type === 'extraction'))
        : managedProvider === 'scispace' ? [] : target.gateway && historyModel?.startsWith('thaura/')
        ? prepareThauraAttachments(uiHistory, endpoint, attachmentReplacements) : nativeAttachmentMessages(uiHistory, endpoint);
      const anthropicOutput = anthropicMessages ? anthropicToolSearchCapture(model, nativeHistory.messages) : undefined;
      const definitionsList = Array.isArray(definitions) ? definitions : [];
      const anthropicSearch = anthropic && endpoint === '/v1/messages' &&
        definitionsList.some(definition => asRecord(definition)?.name === clientToolSearchName);
      const deferred = new Set<string>();
      if (anthropicSearch) for (const definition of definitionsList) {
        const entry = asRecord(definition);
        if (entry?.defer_loading === true && typeof entry.name === 'string' && entry.name !== clientToolSearchName) deferred.add(entry.name);
      }
      const inputInstructions = target.gateway ? gatewayInstructions : mcpInstructions;
      const instructions = typeof inputInstructions === 'string' ? inputInstructions
        : Array.isArray(inputInstructions) && inputInstructions.every(text => typeof text === 'string')
          ? inputInstructions.map(content => ({ role: 'system' as const, content })) : undefined;
      const direct = target.direct && createDirectMetrics(endpoint, target.direct);
      const baseURL = target.url.slice(0, -(endpoint.length - '/v1'.length));
      // SDKs handle protocol conversions. The scoped fetch owns authentication and
      // rejects any SDK request other than this exact destination.
      const fetcher: typeof fetch = (input, init) => {
        if (input !== target.url || init?.method !== 'POST') throw new GatewayError('Unexpected chat request.');
        direct?.start();
        let body = target.requestBody ? target.requestBody(init.body) : extendNativeTools(init.body, definitions, endpoint, model);
        if (openAIResponses) body = mergeOpenAIResponsesOptions(body, videoMode ? { ...nativeOptions, include } : nativeOptions, registerSearch);
        else if (!managed && !target.requestBody && endpoint === '/v1/responses' && model.startsWith('openrouter/'))
          body = mergeOpenAIResponsesOptions(body, asRecord(asRecord(providerMetadata)?.openrouter), false);
        if (anthropic && endpoint === '/v1/messages') body = mergeAnthropicMessagesOptions(body, anthropicOptions, toolChoice);
        if (anthropic && target.gateway && endpoint === '/v1/responses') body = mergeAnthropicResponsesOptions(body, anthropicOptions);
        if (endpoint === '/v1/chat/completions' && !target.requestBody && !managed)
          body = mergeCompatibleChatOptions(body, providerMetadata, model);
        if (!target.requestBody) body = withNativeReasoning(body, endpoint, reasoning);
        if (structure !== undefined && (target.requestBody || managed)) throw new GatewayError('This route does not support Structure.');
        body = withNativeStructure(body, endpoint, structure);
        if (target.gateway) body = withNativeHostedSkills(body, endpoint, skills, toolChoice);
        body = withNativeHostedPlugins(body, endpoint, plugins, toolChoice);
        body = withNativeHostedMcp(body, endpoint, mcp, toolChoice);
        body = nativeHistory.body(body);
        body = withNativeAttachments(body, endpoint, attachmentReplacements);
        body = anthropicHistory.body(body);
        body = anthropicProgram.body(body);
        if (anthropicMessages && !target.gateway) body = normalizeDirectAnthropicCallers(body);
        if (mcpReplay) body = mcpReplay.body(body);
        body = asyncHistory.body(body);
        if (forms) body = forms.body(body, endpoint);
        if (dialect) body = configureNativeAsync(body, definitionsList, dialect);
        body = nativeHistory.prune(body);
        if (!managed && !target.requestBody && model.startsWith('abliteration/') && (endpoint === '/v1/messages' || endpoint === '/v1/responses'))
          body = abliterationOptions(body, asRecord(asRecord(providerMetadata)?.abliteration), endpoint === '/v1/messages', !target.gateway, toolChoice === 'none');
        agentOutput?.request(body);
        if (selection) body = withResponsesModelSelection(body, selection);
        if (copilotRequest && typeof body === 'string') body = JSON.stringify({ ...JSON.parse(body), copilot: copilotRequest });
        if (managedProvider && typeof body === 'string') {
          const options = managedAgentOptions(managedProvider, providerMetadata);
          if (options?.session_reference != null && sessionReference && options.session_reference !== sessionReference)
            throw new GatewayError('Conflicting managed-agent session references.');
          if (options || sessionReference) {
            const session = { ...options, ...(managedProvider !== 'scispace' && sessionReference && { session_reference: sessionReference }) };
            body = JSON.stringify({ ...JSON.parse(body), ...managedAgentRequestOptions(managedProvider, session) });
          }
          if (managedProvider === 'scispace') body = sciSpaceNativeHistory(body, messages, endpoint);
        }
        if (!beta && !anthropic && !hostedActivity && !agentOutput && !managed) return target.fetch(input, body === init.body ? init : { ...init, body });
        const outgoing = new Headers(init.headers);
        if (beta) outgoing.set('OpenAI-Beta', beta);
        if (hostedActivity) outgoing.set(hostedActivityHeader, '1');
        if (typeof onMcpContext === 'function') outgoing.set(mcpContextHeader, '1');
        if (anthropic) {
          outgoing.delete('anthropic-version');
          outgoing.delete('anthropic-beta');
          anthropicChatProtocolHeaders(new Headers(headers), deferred.size > 0).forEach((value, name) => outgoing.set(name, value));
        }
        if (resume) withAnthropicResumptionBeta(outgoing);
        const response = typeof body === 'string' && (resume || estimateThinking)
          ? nativeAnthropicStream(next => target.fetch(input, { ...init, body: next, headers: outgoing }), body,
              resume ? maxAnthropicResumptions(anthropicMaxResumptions) : undefined, abortSignal,
              count => { estimatedThinkingTokens = (estimatedThinkingTokens ?? 0) + count; },
              reason => { if (typeof reason === 'string') anthropicStopReason = reason; })
          : target.fetch(input, { ...init, body, headers: outgoing });
        return response.then(value => {
          const clean = typeof onMcpContext === 'function' ? takeMcpContext(value, observation => onMcpContext(observation)) : value;
          const captured = asyncCapture ? asyncCapture.tap(clean) : clean;
          const observed = hostedActivity ? hostedActivity.tap(captured) : captured;
          return managed ? managed.tap(observed) : agentOutput ? agentOutput.tap(observed) : anthropicOutput ? anthropicOutput.tap(observed) : observed;
        });
      };
      const sdk = { baseURL, apiKey: 'supplied-by-scoped-fetch', fetch: fetcher };
      const openai = endpoint !== '/v1/messages' ? (await import('@ai-sdk/openai')).createOpenAI(sdk) : undefined;
      const adapter = openai
        ? endpoint === '/v1/responses' ? openai.responses(target.model) : chatCompletionReasoning(openai.chat(target.model))
        : (await import('@ai-sdk/anthropic')).createAnthropic(sdk)(target.model);
      abortSignal?.throwIfAborted();

      const tools: ToolSet = Object.fromEntries(definitionsList.map(
        ({ name, description, inputSchema }: { name: string; description?: string; inputSchema: JSONSchema7 }) =>
          [name, tool({ description, inputSchema: jsonSchema(inputSchema),
            ...(name === clientToolSearchName && deferred.size > 0 && { toModelOutput({ output }: { output: unknown }) {
              const names = deferredToolReferences(output, deferred);
              return names.length ? { type: 'content', value: names.map(toolName => ({ type: 'custom' as const,
                providerOptions: { anthropic: { type: 'tool-reference', toolName } } })) } as const
                : { type: 'text', value: JSON.stringify(output) ?? '' } as const;
            } }),
          })],
      ));
      if (registerSearch && openai) tools.tool_search = openai.tools.toolSearch({ execution: search?.execution === 'client' ? 'client' : 'server' });
      if (openAIResponses && openai && hasApplyPatch(nativeOptions)) tools[applyPatchName] = openai.tools.applyPatch({});
      const textEditor = anthropicMessages && anthropicEditor(anthropicOptions);
      // Messages uses ordinary tool_use blocks for its native editor. Register its name for
      // SDK validation; the request merger replaces the SDK definition with the native one.
      if (textEditor && typeof textEditor.name === 'string') tools[textEditor.name] = tool({ inputSchema: jsonSchema({ type: 'object' }) });
      if (anthropicMessages && anthropicMemory(anthropicOptions)) tools[anthropicMemoryName] = tool({ inputSchema: jsonSchema({ type: 'object' }) });
      let gateway: ChatMessageMetadata['gateway'];
      let diagnostic: string | undefined;
      let selectedModel: string | undefined;
      let copilotReply: ReturnType<typeof copilotResult>;
      let copilotCreation: ReturnType<typeof readCopilotCreation>;
      // The gateway enforces required choice on the wire. The SDK cannot see a hosted call
      // completed in an internal round and would otherwise reject a valid final text reply.
      const requiredByGateway = toolChoice === 'required' && target.gateway && (skills.length > 0 || mcp.length > 0);
      const sources = nativeSources(endpoint);
      const result = streamText({
        model: adapter, messages: managedProvider === 'scispace' ? [{ role: 'user', content: '' }] : await convertToModelMessages(preparedHistory, { tools, ignoreIncompleteToolCalls: true }),
        instructions, tools, toolChoice: !requiredByGateway && (Object.keys(tools).length || nativeTools.length || target.gateway && skills.length || mcp.length)
          ? chatToolChoice(toolChoice) : undefined,
        ...(typeof anthropicLimit === 'number' && { maxOutputTokens: anthropicLimit }),
        abortSignal, maxRetries: 0, includeRawChunks: true,
        // The Agents Responses endpoint accepts plain (non-strict) function schemas only.
        ...(endpoint === '/v1/responses' ? { providerOptions: { openai: { store: false, passThroughUnsupportedFiles: true,
          ...(target.requestBody && { strictJsonSchema: false }) } } }
          : endpoint === '/v1/chat/completions' && (target.gateway || model.startsWith('openai/'))
          ? { providerOptions: { openai: { store: false } } } : {}),
        // URLs pass to the provider only where supported. Never download them in the browser.
        experimental_download: async (files) => files.map(() => null),
        onError: () => {},
      });
      let stream = result.toUIMessageStream<ChatMessage>({
        originalMessages: messages,
        sendSources: true,
        sendStart: !hostedActivity && !managed,
        onError: (error) => {
          if (error instanceof GatewayError) return error.message;
          if (target.gateway || target.gatewayErrors) {
            // SDKs can promote early error events to an API error before yielding raw chunks.
            const message = StreamProviderError.isInstance(error) ? safeMessage(error.message)
              : APICallError.isInstance(error) && error.responseHeaders?.['content-type']?.startsWith('text/event-stream')
                ? earlyStreamError(error.data, error.responseBody) : undefined;
            const detail = message ?? diagnostic;
            if (detail) return detail;
          }
          return 'The selected chat route could not complete the request.';
        },
        messageMetadata: ({ part }) => {
          if (part.type === 'raw') sources.observe(part.rawValue);
          if (part.type === 'raw') mcpOutput?.observe(part.rawValue);
          if (part.type === 'raw') formCapture?.observe(part.rawValue);
          if (direct) direct.observe(part);
          else if (part.type === 'raw') {
            gateway = readGatewayMetrics(part.rawValue) ?? gateway;
            if (target.gateway || target.gatewayErrors) diagnostic = nativeStreamError(part.rawValue) ?? diagnostic;
            if (copilot) {
              copilotReply = copilotResult(part.rawValue) ?? copilotReply;
              copilotCreation ??= readCopilotCreation(part.rawValue);
            }
          }
          if (selection && part.type === 'raw') {
            const routed = asRecord(asRecord(part.rawValue)?.response)?.model;
            if (typeof routed === 'string' && selection.models.includes(routed)) selectedModel = routed;
          }
          const thinkingProgress = estimatedThinkingTokens !== undefined ? { anthropic: { estimatedThinkingTokens } } : {};
          if (part.type !== 'finish') {
            if (estimatedThinkingTokens !== reportedEstimate) {
              reportedEstimate = estimatedThinkingTokens;
              return { providerMetadata: thinkingProgress };
            }
            return;
          }
          const { inputTokens, outputTokens, totalTokens } = part.totalUsage;
          const observed = direct?.finish(part.totalUsage);
          const metrics = observed?.metrics ?? gateway;
          return { model: selection ? selectedModel : model, ...(!selection || selectedModel ? mcpOutput?.metadata(selectedModel) : undefined),
            ...(asyncCapture?.value() && { [nativeAsyncKey]: asyncCapture.value() }),
            usage: observed?.summary ?? { promptTokens: inputTokens, completionTokens: outputTokens, totalTokens },
            ...(anthropicStopReason && { anthropicStopReason }),
            ...(metrics || copilotReply || estimatedThinkingTokens !== undefined ? { providerMetadata: { ...thinkingProgress, ...(metrics && { gateway: metrics }),
              ...(copilotReply && { copilot: copilotReply }) } } : {}) };
        },
      }).pipeThrough(sources.stream);
      if (anthropic && endpoint === '/v1/responses' && hostedActivity) {
        // The MCP replay item and the live activity describe the same invocation.
        // Prefer the activity card, which retains the structured tool output.
        stream = stream.pipeThrough(new TransformStream({ transform(chunk, controller) {
          if (!('toolCallId' in chunk) || !hostedActivity.has(chunk.toolCallId)) controller.enqueue(chunk);
        } }));
      }
      const withForms = (value: typeof stream) => formCapture?.stream(value) ?? value;
      if (copilot) {
        let activitySent = false;
        return stream.pipeThrough(new TransformStream({ transform(chunk, controller) {
          if (chunk.type === 'start') controller.enqueue({ ...chunk, messageMetadata: { ...chunk.messageMetadata, model } });
          if (copilotCreation && !activitySent) {
            const tool = { toolCallId: copilotCreation.id, dynamic: true, providerExecuted: true } as const;
            controller.enqueue({ type: 'tool-input-available', ...tool, toolName: copilotCreationTool, title: 'Create Copilot conversation', input: {} });
            controller.enqueue({ type: 'tool-output-available', ...tool, output: copilotCreation.output });
            activitySent = true;
          }
          if (chunk.type === 'finish') copilotReply?.sources.forEach((source, index) => {
            controller.enqueue({ type: 'source-url', sourceId: `copilot-${index}`, ...source });
          });
          if (chunk.type !== 'start') controller.enqueue(chunk);
        } }));
      }
      const merged = managed ? managed.merge(stream, messages) : hostedActivity ? hostedActivity.merge(stream, messages) : stream;
      if (anthropicOutput) {
        const withSearch = anthropicOutput.merge(merged);
        return withForms(target.gateway ? messagesArtifacts(withSearch) : withSearch);
      }
      if (target.gateway && anthropic && endpoint === '/v1/messages') return withForms(messagesArtifacts(merged));
      return withForms(agentOutput ? agentOutput.merge(merged) : merged);
    },
    async reconnectToStream() { return null; },
  };
}
import { prepareVideoAttachments, videoReadMode } from './videoRead.ts';
import { prepareExtractionAttachments, prepareThauraAttachments, withNativeAttachments } from './nativeAttachments.ts';
import { mergeCompatibleChatOptions } from './nativeToolOptions.ts';
