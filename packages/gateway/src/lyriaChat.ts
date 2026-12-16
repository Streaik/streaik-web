import type { InferUIMessageChunk } from 'ai';
import { asRecord } from './directMetrics.ts';
import { GatewayError } from './index.ts';
import type { ChatMessage, NativeChatEndpoint } from './index.ts';
import { safeMessage } from './errorDetails.ts';

export const lyriaChatModel = 'google/lyria-4';
const toolName = 'audio_generation';
const idPrefix = 'mcp_google_lyria_';

function receipt(part: ChatMessage['parts'][number]) {
  return part.type === 'dynamic-tool' && part.providerExecuted === true && part.toolName === toolName &&
    part.toolCallId.startsWith(idPrefix) && part.state === 'output-available' ? part : undefined;
}

// Keep the selected version and the latest user turn; never resend older audio or tool results.
export function lyriaChatHistory(messages: ChatMessage[]): ChatMessage[] {
  const userIndex = messages.findLastIndex(message => message.role === 'user');
  const user = messages[userIndex];
  if (!user) return [];
  for (let index = userIndex - 1; index >= 0; index--) {
    const assistant = messages[index];
    if (assistant.role !== 'assistant') continue;
    const song = assistant.parts.findLast(part => receipt(part));
    if (song) return [{ ...assistant, parts: [song] }, user];
  }
  return [user];
}

export function lyriaNativeRequest(endpoint: NativeChatEndpoint, model: string, messages: ChatMessage[], google: unknown) {
  const [first, second] = lyriaChatHistory(messages);
  const prior = first?.role === 'assistant' ? receipt(first.parts[0]) : undefined;
  const user = second ?? first;
  const responses = endpoint === '/v1/responses';
  const anthropic = endpoint === '/v1/messages';
  if (!user) throw new GatewayError('Lyria 4 requires a text prompt.');
  const content = user.parts.flatMap<Record<string, unknown>>(part => {
    if (part.type === 'text') return [{ type: responses ? 'input_text' : 'text', text: part.text }];
    if (part.type !== 'file') return [];
    const data = /^data:(audio\/(?:mpeg|mp3|wav|x-wav));base64,([\s\S]+)$/i.exec(part.url);
    if (!data) throw new GatewayError('Lyria 4 accepts an inline instrumental MP3 or WAV attachment.');
    const [, mime, bytes] = data;
    const format = /wav$/i.test(mime) ? 'wav' : 'mp3';
    return [responses ? { type: 'input_file', file_data: part.url }
      : anthropic ? { type: 'document', source: { type: 'base64', media_type: mime, data: bytes } }
      : { type: 'input_audio', input_audio: { format, data: bytes } }];
  });
  const input = { role: 'user', content };
  const out: Record<string, unknown> = { model, stream: false, ...(asRecord(google) && { google }) };
  const history = [];
  if (prior) {
    const output = asRecord(prior.output);
    const call = { type: 'mcp_call', id: prior.toolCallId, server_label: 'google', name: toolName,
      arguments: '{}', status: 'completed', output };
    history.push(responses ? call : anthropic ? { role: 'assistant', content: [
      { type: 'mcp_tool_use', id: prior.toolCallId, name: toolName, server_name: 'google', input: {} },
      { type: 'mcp_tool_result', tool_use_id: prior.toolCallId, content: output?.content, _meta: output?._meta },
    ] } : { role: 'assistant', content: null, mcp_call: call });
  }
  if (responses) return { ...out, store: false, input: [...history, input] };
  return { ...out, ...(anthropic ? { max_tokens: 4096 } : { store: false }), messages: [...history, input] };
}

export async function sendLyriaNative(endpoint: NativeChatEndpoint, target: { url: string; model: string; fetch: typeof fetch },
  messages: ChatMessage[], google: unknown, headers: HeadersInit | undefined, signal?: AbortSignal) {
  const outgoing = new Headers(headers);
  outgoing.set('Content-Type', 'application/json');
  // Google's music endpoint buffers anyway. Read the native JSON once, without SDKs flattening the MCP result.
  const response = await target.fetch(target.url, { method: 'POST', headers: outgoing, signal,
    body: JSON.stringify(lyriaNativeRequest(endpoint, target.model, messages, google)) });
  const result = asRecord(await response.json().catch(() => undefined));
  signal?.throwIfAborted();
  if (!response.ok || !result) throw new GatewayError(safeMessage(asRecord(result?.error)?.message) ?? 'Lyria 4 could not complete the request.');
  const records = (value: unknown) => Array.isArray(value) ? value.map(asRecord).filter(value => value !== undefined) : [];
  let text: unknown;
  let id: unknown;
  let output: unknown;
  if (endpoint === '/v1/responses') {
    const items = records(result.output);
    const call = items.find(item => item.type === 'mcp_call' && item.name === toolName);
    ({ id, output } = call ?? {});
    text = items.flatMap(item => records(item.content)).filter(part => part.type === 'output_text').map(part => part.text).join('');
  } else if (endpoint === '/v1/messages') {
    const blocks = records(result.content);
    const call = blocks.find(part => part.type === 'mcp_tool_result' && typeof part.tool_use_id === 'string' && part.tool_use_id.startsWith(idPrefix));
    id = call?.tool_use_id;
    output = call && { content: call.content, _meta: call._meta };
    text = blocks.filter(part => part.type === 'text').map(part => part.text).join('');
  } else {
    const message = asRecord(records(result.choices)[0]?.message);
    ({ id, output } = asRecord(message?.mcp_call) ?? {});
    text = message?.content;
  }
  if (typeof id !== 'string' || !id.startsWith(idPrefix) || !asRecord(output)) throw new GatewayError('Lyria 4 did not return a song.');
  const metadata = { model: lyriaChatModel };
  const invocation = { toolCallId: id, dynamic: true, providerExecuted: true } as const;
  return new ReadableStream<InferUIMessageChunk<ChatMessage>>({ start(controller) {
    controller.enqueue({ type: 'start', messageMetadata: metadata });
    controller.enqueue({ type: 'start-step' });
    if (typeof text === 'string' && text) {
      controller.enqueue({ type: 'text-start', id: 'lyrics' });
      controller.enqueue({ type: 'text-delta', id: 'lyrics', delta: text });
      controller.enqueue({ type: 'text-end', id: 'lyrics' });
    }
    controller.enqueue({ type: 'tool-input-available', ...invocation, toolName, input: {}, title: 'Generate music' });
    controller.enqueue({ type: 'tool-output-available', ...invocation, output });
    controller.enqueue({ type: 'finish', finishReason: 'stop', messageMetadata: metadata });
    controller.close();
  } });
}
