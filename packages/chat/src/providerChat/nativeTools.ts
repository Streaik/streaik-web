import { nativeObject } from './settings.ts';
import type { NativeOptions, NativeValue } from './settings.ts';

const rows = (value: NativeOptions): readonly NativeValue[] => Array.isArray(value.tools) ? value.tools : [];

export function nativeTool(value: NativeOptions, type: string) {
  return nativeObject(rows(value).find(tool => nativeObject(tool)?.type === type));
}

export function updateNativeTool(value: NativeOptions, type: string, next?: NativeOptions): NativeOptions {
  const { tools: _, ...rest } = value;
  const items = rows(value);
  const index = items.findIndex(item => nativeObject(item)?.type === type);
  const updated = !next ? items.filter(item => nativeObject(item)?.type !== type)
    : index < 0 ? [...items, { ...next, type }] : items.map((item, i) => i === index ? { ...next, type } : item);
  return updated.length ? { ...rest, tools: updated } : rest;
}
