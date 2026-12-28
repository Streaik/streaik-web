import { OptionalCard, setOption } from './fields';
import type { OptionsEditor } from './fields';
import { nativeObject } from './settings';

const responseSearchTypes = new Set(['web_search', 'web_search_preview', 'web_search_2025_08_26', 'web_search_preview_2025_03_11']);

export function AbliterationChatForm({ value, onChange, messages = false }: OptionsEditor & { messages?: boolean }) {
  const tools = Array.isArray(value.tools) ? value.tools : [];
  function card(title: string, name: string) {
    const type = messages ? `${name}_2025_03_05` : name;
    const matches = (entry: unknown) => {
      const current = nativeObject(entry)?.type;
      return typeof current === 'string' && (messages ? current === type : responseSearchTypes.has(current));
    };
    const enabled = tools.some(matches);
    return <OptionalCard title={title} enabled={enabled} onToggle={checked => {
      if (checked === enabled) return;
      const next = checked ? [...tools, messages ? { type, name } : { type }] : tools.filter(entry => !matches(entry));
      onChange(setOption(value, 'tools', next.length ? next : undefined));
    }} />;
  }
  return <>{card('Web search', 'web_search')}{messages && card('Web fetch', 'web_fetch')}</>;
}
