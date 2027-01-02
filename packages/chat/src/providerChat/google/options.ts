import { nativeObject } from '../settings.ts';
import type { NativeOptions, NativeValue } from '../settings.ts';

export const thinkingFields = ['thinking_level', 'thinking_summaries'] as const;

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

export { nativeTool as googleTool, updateNativeTool as updateGoogleTool } from '../nativeTools.ts';

export function googleResponseFormats(format?: NativeValue): readonly NativeValue[] {
  return Array.isArray(format) ? format : format == null ? [] : [format];
}

export function withGoogleResponseFormats(value: NativeOptions, formats: readonly NativeValue[]): NativeOptions {
  const { response_format, ...rest } = value;
  return formats.length ? { ...rest, response_format: formats.length === 1 && !Array.isArray(response_format) ? formats[0] : formats } : rest;
}

export function inlineGoogleFormat(value: NativeValue): NativeValue {
  const format = nativeObject(value);
  if (format && (format.type === 'image' || format.type === 'audio' || format.type === 'video') && format.delivery !== 'inline')
    return { ...format, delivery: 'inline' };
  return value;
}

export function googleChatOptions(value: NativeOptions): NativeOptions {
  if (!Object.hasOwn(value, 'response_format')) return value;
  return withGoogleResponseFormats(value, googleResponseFormats(value.response_format).map(inlineGoogleFormat));
}
