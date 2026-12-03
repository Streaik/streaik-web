import { asRecord } from './directMetrics.ts';
import { nativeHostedTool, nativeHostedToolChoice } from './nativeHostedTool.ts';
import type { NativeChatEndpoint } from './index.ts';

export type HostedPlugin = { type: 'base64'; media_type: 'application/zip'; data: string };

export function apiChatHostedPlugins(plugins: readonly HostedPlugin[]) {
  return { name: 'plugins', inputSchema: { type: 'object', plugins: { plugins } } };
}

export function withNativeHostedPlugins(body: RequestInit['body'], endpoint: NativeChatEndpoint, plugins: readonly HostedPlugin[], toolChoice: unknown) {
  if (!plugins.length || typeof body !== 'string') return body;
  const request = asRecord(JSON.parse(body));
  if (!request) return body;
  const tools = Array.isArray(request.tools) ? request.tools : [];
  const choice = nativeHostedToolChoice(endpoint, toolChoice);
  return JSON.stringify({ ...request, tools: [...tools, nativeHostedTool(endpoint, 'plugins', { plugins })], ...(choice && { tool_choice: choice }) });
}
