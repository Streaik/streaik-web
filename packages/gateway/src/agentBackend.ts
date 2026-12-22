import type { ChatTransport } from 'ai';
import { asRecord } from './directMetrics.ts';
import { expectEventStream, GatewayChatTransport, GatewayError, gatewayChatEndpoints, normalizeGatewayBase, requestHttp } from './index.ts';
import type { ChatMessage, GatewayChatEndpoint } from './index.ts';
import { nativeChatTransport } from './nativeChat.ts';
import { mcpContextHeader } from './mcpContextStream.ts';

export type HostedAgent = { id: string; name: string; description?: string; owned_by?: string; tags?: readonly string[]; providers?: readonly string[] };
export type AgentWorkflowType = 'sequential' | 'concurrent' | 'handoff' | 'groupchat' | 'magentic' | 'decisions';
export type HostedAgentWorkflow = {
  participants: readonly { id: string; definition?: object }[];
} & ({ type: 'handoff'; metadata: { handoff: { handoffs: readonly (readonly [string, readonly string[]])[] } } }
  | { type: 'decisions'; metadata: { decisions: { model: string } } }
  | { type: Exclude<AgentWorkflowType, 'handoff' | 'decisions'>; metadata?: never });
export type HostedAgentSelection = { id: string; modelIds: readonly string[]; definition?: object; workflow?: HostedAgentWorkflow };
export type AgentBackendCredentials = (request: { kind: 'catalog' } | { kind: 'chat'; modelIds: readonly string[] }) => HeadersInit | Promise<HeadersInit>;

function requestSelection(selection: HostedAgentSelection, ui: boolean) {
  const { workflow } = selection;
  if (!workflow) return selection.definition ? { agent: selection.definition } : { model: selection.id };
  const agents = workflow.participants.flatMap(({ definition }) => definition ? [definition] : []);
  const models = workflow.participants.flatMap(({ id, definition }) => definition ? [] : [id]);
  return { ...(agents.length && { agents }), ...(models.length && { models }),
    [ui ? 'workflowType' : 'workflow_type']: workflow.type,
    ...(workflow.metadata && { [ui ? 'workflowMetadata' : 'workflow_metadata']: workflow.metadata }) };
}

function validAgentName(name: unknown): name is string {
  return typeof name === 'string' && !!name.trim() && name !== '.' && name !== '..';
}

function sharedDefinition(definition: object) {
  // Central definitions are shared. Never publish local MCP authentication or known credential headers.
  const schemaObjects = new WeakSet<object>();
  return JSON.stringify(definition, function (this: object, key, value: unknown) {
    // Schema properties/defaults are data, not transport configuration, even when they use the same names.
    if (value !== null && typeof value === 'object' && ((this === definition && key === 'responseFormat') || schemaObjects.has(this))) {
      schemaObjects.add(value);
      return value;
    }
    const record = asRecord(value);
    if (!record) return value;
    if (record.type === 'mcp') return Object.fromEntries(Object.entries(record).filter(([name]) => !/^(authorization|headers)$/i.test(name)));
    if (!/^(headers|providerHeaders)$/i.test(key)) return value;
    return Object.fromEntries(Object.entries(record).filter(([name]) =>
      !/^(authorization|proxy-authorization|cookie|set-cookie|apikey)$|-key$|token|secret|password/i.test(name.replaceAll('_', '-'))));
  });
}

export function createAgentBackend(base: URL, credentials: AgentBackendCredentials, fetcher: typeof fetch = globalThis.fetch) {
  const root = normalizeGatewayBase(base.href, base.href);
  const modelsUrl = new URL('v1/models', root).href;
  const managementUrl = new URL('api/agents', root).href;
  const namesUrl = `${managementUrl}?namesOnly=true`;

  async function agentRequest(url: string, signal?: AbortSignal, init: RequestInit = {}, providerIds?: readonly string[]) {
    signal?.throwIfAborted();
    const headers = new Headers(await credentials({ kind: 'catalog' }));
    if (providerIds !== undefined) headers.set('X-Provider-Filter', providerIds.join(','));
    // Token acquisition is not part of the backend request deadline. A cold blob catalog can take time.
    const timeout = AbortSignal.timeout(init.method ? 60000 : 30000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    return requestHttp(url, headers, { ...init, signal: requestSignal }, fetcher, 'agent backend');
  }

  function managedItem(name: string) {
    if (!validAgentName(name)) throw new GatewayError('Choose a valid hosted agent.');
    return `${managementUrl}/${encodeURIComponent(name)}`;
  }

  async function write(url: string, method: 'POST' | 'DELETE', definition?: object, signal?: AbortSignal) {
    const response = await agentRequest(url, signal, { method, ...(definition && {
      headers: { 'Content-Type': 'application/json' }, body: sharedDefinition(definition),
    }) });
    await response.body?.cancel().catch(() => {});
  }

  return {
    baseUrl: root.href,
    /** Omit providerIds for the full directory; an empty allowlist matches no agents. */
    async listAgents(signal?: AbortSignal, providerIds?: readonly string[]): Promise<HostedAgent[]> {
      const data = asRecord(await (await agentRequest(modelsUrl, signal, undefined, providerIds)).json())?.data;
      if (!Array.isArray(data)) throw new GatewayError('The agent backend returned an invalid agent list.');
      const seen = new Set<string>();
      return data.flatMap((value): HostedAgent[] => {
        const entry = asRecord(value);
        const id = entry?.id;
        if (!entry || !validAgentName(id) || seen.has(id)) return [];
        seen.add(id);
        const providers = Array.isArray(entry.providers) ? [...new Set(entry.providers.flatMap((value: unknown) =>
          typeof value === 'string' && /^[a-z0-9_.-]+$/i.test(value) ? [value.toLowerCase()] : []))] : undefined;
        return [{ id, name: typeof entry.name === 'string' && entry.name.trim() ? entry.name : id,
          description: typeof entry.description === 'string' ? entry.description : undefined,
          ...(typeof entry.owned_by === 'string' && { owned_by: entry.owned_by }),
          ...(providers !== undefined && { providers }),
          ...(Array.isArray(entry.tags) && { tags: entry.tags.filter((tag): tag is string => typeof tag === 'string') }) }];
      });
    },
    async getAgent(id: string, signal?: AbortSignal): Promise<unknown> {
      if (!validAgentName(id)) throw new GatewayError('Choose a valid hosted agent.');
      return asRecord(await (await agentRequest(`${modelsUrl}/${encodeURIComponent(id)}`, signal)).json())?.agent;
    },
    async listManagedAgentNames(signal?: AbortSignal): Promise<ReadonlySet<string>> {
      const list = asRecord(await (await agentRequest(namesUrl, signal)).json());
      if (list?.object !== 'list' || !Array.isArray(list.data)) throw new GatewayError('The agent backend returned an invalid agent list.');
      return new Set(list.data.map(value => asRecord(value)?.name).filter(validAgentName));
    },
    async createAgent(definition: { name: string } & Record<string, unknown>, signal?: AbortSignal) {
      await write(managementUrl, 'POST', definition, signal);
    },
    async uploadAgent(definition: { name: string } & Record<string, unknown>, signal?: AbortSignal) {
      try {
        await write(managementUrl, 'POST', definition, signal);
      } catch (error) {
        if (!(error instanceof GatewayError) || error.httpStatus !== 409) throw error;
        // Resolve by the API's case-insensitive identity, not a possibly stale client catalog.
        const url = managedItem(definition.name);
        const existing = asRecord(await (await agentRequest(url, signal)).json());
        if (!validAgentName(existing?.name)) throw new GatewayError('The agent backend returned an invalid agent definition.');
        await write(url, 'POST', { ...definition, name: existing.name }, signal);
      }
    },
    async updateAgent(name: string, definition: object, signal?: AbortSignal) {
      await write(managedItem(name), 'POST', { ...definition, name }, signal);
    },
    async deleteAgent(name: string, signal?: AbortSignal) {
      await write(managedItem(name), 'DELETE', undefined, signal);
    },
    async runAgent(selection: { definition: object; modelIds: readonly string[] }, input: string, signal?: AbortSignal) {
      const url = new URL('v1/responses', root).href;
      signal?.throwIfAborted();
      const headers = await credentials({ kind: 'chat', modelIds: selection.modelIds });
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(120_000);
      const response = await requestHttp(url, headers, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ agent: selection.definition, input, stream: false }),
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      }, fetcher, 'agent backend');
      const result = asRecord(await response.json().catch(error => {
        signal?.throwIfAborted();
        timeout.throwIfAborted();
        if (!(error instanceof SyntaxError)) throw error;
        throw new GatewayError('The agent backend did not return a JSON response.');
      }));
      if (!result) throw new GatewayError('The agent backend did not return a JSON object.');
      return result;
    },
    chatTransport(endpoint: GatewayChatEndpoint, selection: HostedAgentSelection): ChatTransport<ChatMessage> {
      if (!gatewayChatEndpoints.includes(endpoint)) throw new GatewayError('The selected agent route is unavailable.');
      const url = new URL(endpoint.slice(1), root).href;
      const selector = requestSelection(selection, endpoint === '/api/chat');
      const send: typeof fetch = async (input, init) => {
        if (input !== url || init?.method !== 'POST') throw new GatewayError('Unexpected agent request.');
        try {
          return await expectEventStream(await requestHttp(url, await credentials({ kind: 'chat', modelIds: selection.modelIds }),
            init, fetcher, 'agent backend'));
        } catch (error) {
          if (error instanceof GatewayError && !error.hasDiagnostic && (error.httpStatus === 404 || error.httpStatus === 405 || error.httpStatus === 501)) {
            throw new GatewayError('This agent or route is not available on the configured agent backend. Choose another route.', error.httpStatus);
          }
          throw error;
        }
      };
      if (endpoint === '/api/chat') return new GatewayChatTransport({
        api: url, fetch: send, prepareSendMessagesRequest: ({ id, messages, body, headers }) => {
          const outgoing = new Headers(headers);
          if (body?.mcpContext === true) outgoing.set(mcpContextHeader, '1');
          return { headers: outgoing, body: { ...selector, id, messages, ...(!selection.workflow && Array.isArray(body?.tools) && body.tools.length ? { tools: body.tools } : {}),
            ...(!selection.workflow && body?.clientAsync === true && { clientAsync: true }) },
          };
        },
      });

      const transport = nativeChatTransport(endpoint, () => ({ url, model: selection.id, fetch: send, gatewayErrors: true,
        agentResponses: endpoint === '/v1/responses' && !selection.workflow,
        requestBody(value) {
          if (typeof value !== 'string') throw new GatewayError('Unexpected agent request.');
          const { model: _model, ...body } = JSON.parse(value);
          // Responses uses implicit auto; the SDK emits an explicit default when tools are present.
          if (endpoint === '/v1/responses') delete body.tool_choice;
          return JSON.stringify({ ...body, ...selector });
        } }));
      return {
        sendMessages: request => {
          const { tools, onMcpContext } = asRecord(request.body) ?? {};
          return transport.sendMessages({ ...request, body: { model: selection.id,
            onMcpContext,
            ...(!selection.workflow && Array.isArray(tools) && { tools }),
          } });
        },
        reconnectToStream: request => transport.reconnectToStream(request),
      };
    },
  };
}

export type AgentBackend = ReturnType<typeof createAgentBackend>;
