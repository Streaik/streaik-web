import type { NativeChatEndpoint } from './index.ts';

/** A named gateway descriptor, not a function to forward to the inference provider. */
export function nativeHostedTool(endpoint: NativeChatEndpoint, name: string, options: object) {
  if (endpoint === '/v1/responses') return { type: name, name, ...options };
  const schema = { type: 'object', [name]: options };
  return endpoint === '/v1/messages' ? { name, input_schema: schema }
    : { type: 'function', function: { name, parameters: schema } };
}

export function nativeHostedToolChoice(endpoint: NativeChatEndpoint, choice: unknown) {
  if (choice === 'none') return endpoint === '/v1/messages' ? { type: 'none' } : 'none';
  if (choice === 'required') return endpoint === '/v1/messages' ? { type: 'any' } : 'required';
}
