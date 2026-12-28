import type { NativeChatEndpoint } from './index.ts';
import { asRecord } from './directMetrics.ts';
import { anthropicToolSearchBeta } from './toolSearch.ts';
import { anthropicEditor, anthropicMemory, anthropicMemoryName, applyPatchName } from './nativeEditors.ts';

const anthropicHeaders = ['anthropic-version', 'anthropic-beta'] as const;

export function anthropicChatProtocolHeaders(source: Headers, toolSearch = false): Headers {
  const result = new Headers();
  for (const name of anthropicHeaders) {
    const value = source.get(name);
    if (value) result.set(name, value);
  }
  if (toolSearch) {
    const betas = new Set(result.get('anthropic-beta')?.split(',').map(value => value.trim()).filter(Boolean));
    betas.add(anthropicToolSearchBeta);
    result.set('anthropic-beta', [...betas].join(','));
  }
  return result;
}

const ownedMessagesFields = new Set([
  'model', 'messages', 'system', 'stream', 'tools', 'tool_choice', 'authorization', 'api_key', 'apikey', 'x-api-key',
  'headers', 'anthropic-version', 'anthropic-beta', 'anthropic',
]);

export function mergeAnthropicMessagesOptions(body: BodyInit | null | undefined, options: Record<string, unknown> | undefined,
  choice: unknown) {
  if (!options || typeof body !== 'string') return body;
  const request = asRecord(JSON.parse(body));
  if (!request) return body;
  for (const [key, value] of Object.entries(options)) {
    if (!ownedMessagesFields.has(key.toLowerCase())) Object.defineProperty(request, key, { value, enumerable: true, configurable: true, writable: true });
  }
  const editor = anthropicEditor(options);
  const memory = anthropicMemory(options);
  const generated = Array.isArray(request.tools) ? request.tools.filter(tool => {
    const name = asRecord(tool)?.name;
    return (!editor || name !== editor.name) && (!memory || name !== anthropicMemoryName);
  }) : [];
  if (choice !== 'none' && Array.isArray(options.tools) && options.tools.length) {
    const names = new Set(generated.map(tool => asRecord(tool)?.name).filter(name => typeof name === 'string'));
    request.tools = [...generated, ...options.tools.filter(tool => !names.has(asRecord(tool)?.name as string))];
    if (!request.tool_choice && typeof choice === 'string') {
      request.tool_choice = choice === 'auto' ? { type: 'auto' } : choice === 'required' ? { type: 'any' } : { type: 'tool', name: choice };
    }
  } else if (choice === 'none' && (editor || memory) && Array.isArray(request.tools)) {
    if (generated.length) request.tools = generated;
    else { delete request.tools; delete request.tool_choice; }
  }
  return JSON.stringify(request);
}

// Match the existing Anthropic options supported by the gateway's Responses bridge.
const anthropicResponsesOptions = new Set([
  'thinking', 'output_config', 'container', 'cache_control', 'top_k', 'stop_sequences', 'inference_geo', 'speed', 'tools',
]);

export function mergeAnthropicResponsesOptions(body: RequestInit['body'], options: Record<string, unknown> | undefined) {
  if (!options || typeof body !== 'string') return body;
  const native = Object.fromEntries(Object.entries(options).filter(([name]) => anthropicResponsesOptions.has(name)));
  return Object.keys(native).length ? JSON.stringify({ ...JSON.parse(body), anthropic: native }) : body;
}

const ownedResponsesFields = new Set([
  'model', 'input', 'messages', 'instructions', 'prompt', 'stream', 'stream_options', 'store', 'background',
  'previous_response_id', 'conversation', 'tools', 'tool_choice', 'authorization', 'api_key', 'apikey', 'x-api-key', 'headers', 'openai',
  'agent', 'environment', 'session_reference', 'session_input',
]);

export function mergeOpenAIResponsesOptions(body: BodyInit | null | undefined, options: Record<string, unknown> | undefined,
  registeredSearch: boolean) {
  if ((!options && !registeredSearch) || typeof body !== 'string') return body;
  const request = asRecord(JSON.parse(body));
  if (!request) return body;
  // The SDK needs the search definition to decode/replay search parts. The saved native
  // definition is authoritative on the wire (and may be absent on a replay-only turn).
  const generated = (Array.isArray(request.tools) ? request.tools : []).filter(tool => {
    const type = asRecord(tool)?.type;
    return type !== 'tool_search' && type !== applyPatchName;
  });
  const saved = Array.isArray(options?.tools) ? options.tools : [];
  const clientSearch = saved.map(asRecord).some(tool => tool?.type === 'tool_search' && tool.execution === 'client');
  const deferredFunction = (raw: unknown) => { const tool = asRecord(raw); return tool?.type === 'function' && tool.defer_loading === true; };
  const tools = [...generated, ...saved].flatMap(raw => {
    if (!clientSearch) return [raw];
    const tool = asRecord(raw);
    if (tool?.type === 'namespace' && Array.isArray(tool.tools)) {
      const members = tool.tools.filter(member => !deferredFunction(member));
      return members.length ? [{ ...tool, tools: members }] : [];
    }
    return deferredFunction(raw) ? [] : [raw];
  });
  for (const [key, value] of Object.entries(options ?? {})) {
    if (!ownedResponsesFields.has(key.toLowerCase())) request[key] = value;
  }
  if (asRecord(asRecord(asRecord(request.reasoning)?.experimental)?.persistent)) {
    request.background = false;
    request.store = false;
  }
  if (tools.length) request.tools = tools;
  else { delete request.tools; delete request.tool_choice; }
  return JSON.stringify(request);
}

// Some gateway adapters accept provider options as a top-level protocol extension.
// Direct requests may use it only when the upstream itself accepts that wire format.
const scopedChatExtensions: Readonly<Record<string, {
  direct?: NativeChatEndpoint;
}>> = {
  ditfa: { direct: '/v1/chat/completions' },
  mansa: {},
  speko: {},
  scispace: {},
  thaura: {},
};

export function supportsScopedChatOptions(provider: string, direct?: NativeChatEndpoint) {
  return Object.hasOwn(scopedChatExtensions, provider) && (!direct || scopedChatExtensions[provider].direct === direct);
}

export function mergeCompatibleChatOptions(body: BodyInit | null | undefined, metadata: unknown, model: string) {
  if (typeof body !== 'string') return body;
  const provider = model.split('/', 1)[0];
  if (supportsScopedChatOptions(provider)) return body;
  const options = asRecord(asRecord(metadata)?.[provider]);
  if (!options || Array.isArray(options)) return body;
  const request = JSON.parse(body);
  for (const [name, value] of Object.entries(options)) {
    const key = name.toLowerCase();
    if (!ownedResponsesFields.has(key) && !['functions', 'function_call', 'parallel_tool_calls', 'n', 'provideroptions', '__proto__', 'constructor'].includes(key))
      request[name] = value;
  }
  return JSON.stringify(request);
}

export function withScopedChatOptions(init: RequestInit, provider: string, metadata: unknown, direct?: NativeChatEndpoint) {
  if (typeof init.body !== 'string' || !supportsScopedChatOptions(provider, direct)) return init;
  const options = asRecord(asRecord(metadata)?.[provider]);
  if (!options || Array.isArray(options)) return init;
  return { ...init, body: JSON.stringify({ ...JSON.parse(init.body), [provider]: options }) };
}

export function abliterationOptions(body: BodyInit | null | undefined, options: Record<string, unknown> | undefined,
  messages: boolean, direct: boolean, toolsDisabled: boolean) {
  const tools = !toolsDisabled && Array.isArray(options?.tools) ? options.tools : [];
  if (typeof body !== 'string' || (!tools.length && !(direct && messages))) return body;
  const request = asRecord(JSON.parse(body));
  if (!request) return body;
  if (tools.length) {
    const existing = Array.isArray(request.tools) ? request.tools : [];
    const names = new Set(existing.map(tool => asRecord(tool)?.name).filter(name => typeof name === 'string'));
    request.tools = [...existing, ...tools.filter(tool => {
      const name = asRecord(tool)?.name;
      return typeof name !== 'string' || !names.has(name);
    })];
  }
  if (direct && messages && Array.isArray(request.messages)) {
    request.messages = request.messages.flatMap(turn => {
      const message = asRecord(turn);
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) return [turn];
      const content = message.content.filter(part => {
        const block = asRecord(part);
        return block?.type !== 'web_search_tool_result' && block?.type !== 'web_fetch_tool_result'
          && !(block?.type === 'server_tool_use' && (block.name === 'web_search' || block.name === 'web_fetch'));
      });
      return content.length ? [{ ...message, content }] : [];
    });
  }
  return JSON.stringify(request);
}

/** Extend only client function definitions; let the SDK own all other protocol fields. */
export function extendNativeTools(body: BodyInit | null | undefined, definitions: unknown, endpoint: NativeChatEndpoint, model: string) {
  const provider = model.split('/')[0]?.toLowerCase();
  const responses = endpoint === '/v1/responses' && provider === 'openai';
  const messages = endpoint === '/v1/messages' && provider === 'anthropic';
  if ((!responses && !messages) || !Array.isArray(definitions) || typeof body !== 'string') return body;
  const optionsByName = new Map<string, Record<string, unknown>>();
  for (const definition of definitions) {
    const entry = asRecord(definition);
    if (typeof entry?.name === 'string' && (entry.allowed_callers || typeof entry.defer_loading === 'boolean' ||
      (responses && (entry.namespace || entry.outputSchema)))) {
      optionsByName.set(entry.name, entry);
    }
  }
  if (!optionsByName.size) return body;
  const request = asRecord(JSON.parse(body));
  if (!request || !Array.isArray(request.tools)) return body;
  const namespaces = new Map<string, { type: 'namespace'; name: string; description: string; tools: object[] }>();
  const namespaceByTool = new Map<string, string>();
  const ordinary = request.tools.flatMap(raw => {
    const tool = asRecord(raw);
    if (!tool || typeof tool.name !== 'string' || (responses ? tool.type !== 'function' : tool.type && tool.type !== 'custom')) return [raw];
    const options = optionsByName.get(tool.name);
    if (!options) return [raw];
    const callers = Array.isArray(options.allowed_callers) ? options.allowed_callers.filter(caller => caller === 'direct' || caller === 'programmatic') : [];
    const outputSchema = responses && asRecord(options.outputSchema);
    const configured = { ...tool, ...(callers.length && { allowed_callers: callers }),
      ...(outputSchema && { output_schema: outputSchema }),
      ...(typeof options.defer_loading === 'boolean' && { defer_loading: options.defer_loading }) };
    const name = responses && asRecord(options.namespace)?.name;
    if (typeof name !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(name)) return [configured];
    let namespace = namespaces.get(name);
    if (!namespace) {
      namespace = { type: 'namespace', name, description: name === 'local' ? 'Locally available application tools.' : `Tools provided by ${name}.`, tools: [] };
      namespaces.set(name, namespace);
    }
    namespace.tools.push(configured);
    namespaceByTool.set(tool.name, name);
    return [];
  });
  const input = responses && namespaces.size > 0 && Array.isArray(request.input) ? request.input.map(raw => {
    const call = asRecord(raw);
    const namespace = typeof call?.name === 'string' && namespaceByTool.get(call.name);
    return namespace && call?.type === 'function_call' && !call.namespace ? { ...call, namespace } : raw;
  }) : request.input;
  return JSON.stringify({ ...request, tools: [...ordinary, ...namespaces.values()], ...(input !== undefined && { input }) });
}
