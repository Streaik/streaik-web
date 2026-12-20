import { asRecord } from './directMetrics.ts';

export const applyPatchName = 'apply_patch';
export const anthropicMemoryName = 'memory';
export const anthropicMemoryType = 'memory_20250818';

export function anthropicMemory(options: unknown) {
  const tools = asRecord(options)?.tools;
  return Array.isArray(tools) ? tools.map(asRecord).find(tool => tool?.type === anthropicMemoryType && tool.name === anthropicMemoryName) : undefined;
}
const anthropicEditors = new Map([
  ['text_editor_20250124', 'str_replace_editor'],
  ['text_editor_20250429', 'str_replace_based_edit_tool'],
  ['text_editor_20250728', 'str_replace_based_edit_tool'],
]);

export const isAnthropicEditorName = (name: string) => name === 'str_replace_editor' || name === 'str_replace_based_edit_tool';

export function anthropicEditor(options: unknown) {
  const tools = asRecord(options)?.tools;
  return Array.isArray(tools) ? tools.map(asRecord).find(tool => typeof tool?.type === 'string' &&
    typeof tool.name === 'string' && anthropicEditors.get(tool.type) === tool.name) : undefined;
}

export function hasApplyPatch(options: unknown) {
  const tools = asRecord(options)?.tools;
  return Array.isArray(tools) && tools.some(tool => asRecord(tool)?.type === applyPatchName);
}
