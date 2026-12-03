import { nativeObject } from '../settings.ts';
import type { NativeOptions, NativeValue } from '../settings.ts';

export const thinkingFields = ['thinking_level', 'thinking_summaries'] as const;
export const generationFields = ['seed', 'max_output_tokens', 'stop_sequences', 'tool_choice'] as const;

export const googleClientSearch = {
  execution: 'client',
  name: 'search_tool_registry',
  description: 'Search the available tool registry for functions by name or capability.',
  parameters: { type: 'object', properties: {
    query: { type: 'string', description: 'The tool name or capability to look for.' },
  }, required: ['query'] },
} satisfies NativeOptions;

export function updateGoogleGeneration(value: NativeOptions, fields: NativeOptions): NativeOptions {
  const { generation_config, ...rest } = value;
  const config = Object.fromEntries(Object.entries({ ...nativeObject(generation_config), ...fields })
    .filter(([, entry]) => entry !== undefined));
  return Object.keys(config).length ? { ...rest, generation_config: config } : rest;
}

const asArray = (value: NativeValue | undefined): readonly NativeValue[] => Array.isArray(value) ? value : [];
const typeOf = (value: NativeValue | undefined) => nativeObject(value)?.type;

export function googleTool(value: NativeOptions, type: string) {
  return nativeObject(asArray(value.tools).find(tool => typeOf(tool) === type));
}

function updateTyped(items: readonly NativeValue[], type: string, next?: NativeOptions): readonly NativeValue[] {
  if (!next) return items.filter(item => typeOf(item) !== type);
  const index = items.findIndex(item => typeOf(item) === type);
  return index < 0 ? [...items, next] : items.map((item, i) => i === index ? next : item);
}

export function updateGoogleTool(value: NativeOptions, type: string, next?: NativeOptions): NativeOptions {
  const { tools, ...rest } = value;
  const updated = updateTyped(asArray(tools), type, next && { ...next, type });
  return updated.length ? { ...rest, tools: updated } : rest;
}

export function googleTextFormat(value: NativeOptions) {
  const format = value.response_format;
  return nativeObject(Array.isArray(format) ? asArray(format).find(item => typeOf(item) === 'text')
    : typeOf(format) === 'text' ? format : undefined);
}

export function updateGoogleTextFormat(value: NativeOptions, format?: NativeOptions): NativeOptions {
  const { response_format, ...rest } = value;
  const text = format && { ...format, type: 'text' };
  if (response_format == null || typeOf(response_format) === 'text')
    return text ? { ...rest, response_format: text } : rest;
  if (!Array.isArray(response_format) && !text) return value;
  const current = Array.isArray(response_format) ? response_format : [response_format as NativeValue];
  const updated = updateTyped(current, 'text', text);
  return updated.length ? { ...rest, response_format: updated } : rest;
}
