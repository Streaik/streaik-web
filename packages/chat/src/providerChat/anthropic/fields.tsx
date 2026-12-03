import { Choice, OptionalCard, setOption } from '../fields';
import type { OptionsEditor } from '../fields';
import { nativeObject } from '../settings';
import type { NativeOptions, NativeValue } from '../settings';

export { JsonField, OptionalCard } from '../fields';

export const object = (value: unknown) => nativeObject(value) ?? {};
export const array = (value: NativeValue | undefined): readonly NativeValue[] => Array.isArray(value) ? value : [];
export const cacheTtls = { '5m': '5 minutes', '1h': '1 hour' };
export const booleanOptions = { true: 'Enabled', false: 'Disabled' };

export function section({ value, onChange }: OptionsEditor, key: string): OptionsEditor {
  return { value: object(value[key]), onChange: next => onChange(setOption(value, key, Object.keys(next).length ? next : undefined)) };
}

export function edit({ value, onChange }: OptionsEditor, key: string) {
  return (next?: NativeValue) => onChange(setOption(value, key, next));
}

export function BooleanChoice({ label, value, onChange }: { label: string; value?: NativeValue; onChange: (value?: boolean) => void }) {
  return <Choice label={label} choices={booleanOptions} value={value} onChange={next => onChange(next === undefined ? undefined : next === 'true')} />;
}

export function CacheFields({ value, onChange, title, initial = {} }: OptionsEditor & { title: string; initial?: NativeOptions }) {
  const cache = nativeObject(value.cache_control);
  return <OptionalCard title={title} enabled={!!cache} onToggle={enabled => onChange(setOption(value, 'cache_control',
    enabled ? { ...initial, type: 'ephemeral' } : undefined))}>
    <Choice label="Cache duration" value={cache?.ttl} choices={cacheTtls}
      onChange={ttl => onChange(setOption(value, 'cache_control', setOption({ type: 'ephemeral', ...cache }, 'ttl', ttl)))} />
  </OptionalCard>;
}
