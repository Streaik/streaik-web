import { define, string } from './localToolSpec.ts';
import type { Property } from './localToolSpec.ts';
import { memoryFileLimit, runMemory } from './memoryStore.ts';
import type { memoryCommands } from './memoryStore.ts';

export const memoryPluginId = 'local-memory';
const path = string('Virtual path under /memories. Use /memories to list the root.', { maxLength: 240 });
const text = (description: string, minLength = 0) => string(description, { minLength, maxLength: memoryFileLimit });

const make = (command: typeof memoryCommands[number], description: string, properties: Record<string, Property>, required: string[]) =>
  define(`local_memory_${command}`, description, command === 'rename' ? properties : { path, ...properties },
    command === 'rename' ? required : ['path', ...required], async (input, { memoryScope, signal }) => {
      if (!memoryScope) throw new Error('Memory is not enabled for this local profile.');
      return { text: await runMemory(memoryScope, input, command, signal) };
    });

export const memoryTools = [
  make('view', 'List or read persistent local memory. Check /memories for context.', {
    view_range: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer' }, description: 'Optional one-based inclusive line range; use -1 for the end.' },
  }, []),
  make('create', 'Create a persistent local text memory file without overwriting an existing file.', { file_text: text('File contents.') }, ['file_text']),
  make('str_replace', 'Replace one exact match in a local memory file. Omit new_str to remove the match.', {
    old_str: text('Exact text to replace.', 1), new_str: text('Replacement text.'),
  }, ['old_str']),
  make('insert', 'Insert text after a line in a local memory file. Use 0 to prepend.', {
    insert_line: { type: 'integer', minimum: 0, description: 'Insert after this line.' }, insert_text: text('Text to insert.'),
  }, ['insert_line', 'insert_text']),
  make('delete', 'Delete a local memory file or directory recursively. The root is protected.', {}, []),
  make('rename', 'Move a local memory file or directory without overwriting the destination. The root is protected.', {
    old_path: path, new_path: path,
  }, ['old_path', 'new_path']),
];

export function isMemoryTool(name: string | undefined) {
  return name === 'memory' || memoryTools.some(({ definition }) => name === definition.name);
}

export function memoryResult(output: unknown) {
  const result = output as { structuredContent?: { text?: unknown }; isError?: boolean; content?: { text?: unknown }[] } | undefined;
  const text = result?.isError ? result.content?.[0]?.text : result?.structuredContent?.text;
  return typeof text === 'string' ? { text, isError: result?.isError === true } : undefined;
}

export function withoutMemoryActivity(message: ChatMessage) {
  const parts = message.parts.filter(part => !('toolCallId' in part && isMemoryTool(part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5))));
  if (parts.length === message.parts.length) return message;
  const metadata = { ...message.metadata };
  delete metadata[nativeAsyncKey];
  delete metadata[nativeAsyncReplayKey];
  return { ...message, metadata, parts: parts.filter(part => part.type !== 'reasoning' || !part.providerMetadata?.anthropic?.nativeMessagesStep) };
}
import { nativeAsyncKey, nativeAsyncReplayKey } from '@streaik/gateway';
import type { ChatMessage } from '@streaik/gateway';
