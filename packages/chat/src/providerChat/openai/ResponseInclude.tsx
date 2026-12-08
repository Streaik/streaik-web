import { Toggle, setOption } from '../fields';
import type { OptionsEditor } from '../fields';
import { list, normalizeOpenAIOptions, openAIResponseIncludes, toggleInclude } from './options';

export function ResponseInclude({ value, onChange, name, label }: OptionsEditor & { name: string; label: string }) {
  const native = normalizeOpenAIOptions(value);
  const include = openAIResponseIncludes(native);
  return <Toggle label={label} checked={list(include).includes(name)}
    onChange={on => onChange(setOption(native, 'include', toggleInclude(include, name, on) ?? []))} />;
}
