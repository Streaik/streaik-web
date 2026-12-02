import type { Conversation } from './conversations.ts';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function optionalStrings(value: unknown, keys: string[]) {
  return value === undefined || (isObject(value) && keys.every(key => value[key] == null || typeof value[key] === 'string'));
}

function isMessagePart(part: unknown) {
  if (!isObject(part) || !nonEmptyString(part.type)) return false;
  if (part.type === 'text' || part.type === 'reasoning') return typeof part.text === 'string';
  if (part.type === 'file') return typeof part.url === 'string' && typeof part.mediaType === 'string' &&
    (part.filename === undefined || typeof part.filename === 'string');
  if (part.type === 'source-url') return typeof part.url === 'string';
  if (part.type === 'dynamic-tool') return nonEmptyString(part.toolName) && nonEmptyString(part.toolCallId);
  if (part.type.startsWith('tool-')) return nonEmptyString(part.toolCallId);
  // Preserve additional SDK or app-specific parts without interpreting their payloads.
  return true;
}

export function parseConversation(json: string): Conversation {
  const data: unknown = JSON.parse(json);
  if (!isObject(data) || !nonEmptyString(data.id) || !data.id.isWellFormed() || data.id === '.' || data.id === '..' ||
      !optionalStrings(data.metadata, ['name', 'updatedAt', 'model']) || !Array.isArray(data.messages) || !data.messages.length ||
      !data.messages.every(message => isObject(message) && nonEmptyString(message.id) &&
        (message.role === 'user' || message.role === 'assistant' || message.role === 'system') &&
        optionalStrings(message.metadata, ['model', 'timestamp']) && Array.isArray(message.parts) && message.parts.every(isMessagePart))) {
    throw new Error('Invalid conversation JSON.');
  }
  return data as Conversation;
}

export function downloadConversation(conversation: Conversation) {
  const name = (conversation.metadata?.name ?? 'conversation').replace(/[^a-z0-9-]+/gi, '_').toLowerCase().slice(0, 120);
  const id = conversation.id.replace(/[^a-z0-9-]+/gi, '_').slice(0, 80);
  const url = URL.createObjectURL(new Blob([JSON.stringify(conversation, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `Conversation_${id}_${name}.json`;
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    // Let the browser begin reading the download before releasing the object URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
