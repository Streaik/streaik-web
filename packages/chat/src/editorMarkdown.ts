import { applyPatchName, isAnthropicEditorName } from '@streaik/gateway';
import type { ChatMessage } from '@streaik/gateway';
import { createdMarkdownPreview } from './fileEditor.ts';
import { markdownPreview } from './markdownPreview.ts';
import type { MarkdownPreview } from './markdownPreview.ts';
import { filename, record } from './toolResources.ts';

type Part = ChatMessage['parts'][number];
const previewKey = 'streaikMarkdownPreview';

export function editorMarkdown(part: Part) {
  if (!('toolCallId' in part) || part.state !== 'output-available' || part.providerExecuted) return;
  const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5);
  const kind = name === applyPatchName ? 'patch' : isAnthropicEditorName(name) ? 'anthropic'
    : /^local_canvas_(read|create|insert|replace)$/.test(name) ? 'canvas' : undefined;
  if (!kind) return;
  const output = record(part.output);
  if (output?.isError === true || output?.is_error === true || kind === 'patch' && output?.status !== 'completed') return;
  const saved = record(part.toolMetadata?.[previewKey]);
  const savedName = filename(saved?.name);
  if (savedName && typeof saved?.text === 'string') {
    const preview = markdownPreview(savedName, saved.text);
    return { ...preview, truncated: preview.truncated || saved.truncated === true };
  }
  if (kind !== 'canvas' || name === 'local_canvas_create') return createdMarkdownPreview(kind, part.input, part.output);
}

export function withEditorMarkdown(messages: ChatMessage[], messageId: string, callId: string, preview: MarkdownPreview): ChatMessage[] {
  return messages.map(message => message.id !== messageId || message.role !== 'assistant' ? message : {
    ...message, parts: message.parts.map(part => 'toolCallId' in part && part.toolCallId === callId && part.state === 'output-available'
      ? { ...part, toolMetadata: { ...part.toolMetadata, [previewKey]: preview } } : part),
  });
}

/** Display snapshots belong to the saved transcript, not provider input or approval signatures. */
export function withoutEditorMarkdown(messages: ChatMessage[]): ChatMessage[] {
  return messages.map(message => {
    let changed = false;
    const parts = message.parts.map(part => {
      if (!('toolCallId' in part) || !part.toolMetadata || !Object.hasOwn(part.toolMetadata, previewKey)) return part;
      const { toolMetadata: { [previewKey]: _preview, ...toolMetadata }, ...rest } = part;
      changed = true;
      return Object.keys(toolMetadata).length ? { ...rest, toolMetadata } : rest;
    });
    return changed ? { ...message, parts } : message;
  });
}
