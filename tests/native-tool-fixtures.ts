export function nativeChatSse(text: string) {
  const base = { id: 'chat-fixture', object: 'chat.completion.chunk', created: 1, model: 'gpt-4.1-mini' };
  return [
    { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text.slice(0, 1) }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: { content: text.slice(1) }, finish_reason: 'stop' }] },
    { ...base, choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } },
  ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
}

export const directToolRoutes = ['/v1/responses', '/v1/messages', '/v1/chat/completions'] as const;
type DirectToolRoute = typeof directToolRoutes[number];
export type FixtureToolCall = { id: string; name: string; input: object };

export function nativeToolSse(endpoint: DirectToolRoute, model: string, calls: FixtureToolCall[], text: string) {
  if (endpoint === '/v1/chat/completions') {
    if (!calls.length) return nativeChatSse(text);
    const base = { id: 'chat-tool-fixture', object: 'chat.completion.chunk', created: 1, model };
    const tool_calls = calls.map(({ id, name, input }, index) => ({ index, id, type: 'function', function: { name, arguments: JSON.stringify(input) } }));
    return [
      { ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
  }
  const frames = endpoint === '/v1/messages' ? [
    { type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: 5, output_tokens: 0 } } },
    ...(calls.length ? calls.flatMap(({ id, name, input }, index) => [
      { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } },
      { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } },
      { type: 'content_block_stop', index },
    ]) : [
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
    ]),
    { type: 'message_delta', delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ] : (() => {
    const response = { id: calls.length ? 'resp_tool' : 'resp_text', created_at: 1, model, usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } };
    const message = { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'in_progress', content: [] };
    return [
      { type: 'response.created', response },
      ...(calls.length ? calls.flatMap(({ id, name, input }, output_index) => {
        const item = { type: 'function_call', id: `fc_${output_index}`, call_id: id, name, arguments: '', status: 'in_progress' };
        return [
          { type: 'response.output_item.added', output_index, item },
          { type: 'response.function_call_arguments.delta', output_index, item_id: item.id, delta: JSON.stringify(input) },
          { type: 'response.output_item.done', output_index, item: { ...item, arguments: JSON.stringify(input), status: 'completed' } },
        ];
      }) : [
        { type: 'response.output_item.added', output_index: 0, item: message },
        { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: message.id, delta: text },
        { type: 'response.output_item.done', output_index: 0, item: { ...message, status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] } },
      ]),
      { type: 'response.completed', response },
    ];
  })();
  return frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join('');
}
