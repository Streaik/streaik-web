import type { ChatModel } from '@streaik/gateway';
import { Input, Select, Switch } from '@streaik/themes';
import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { ChatToolCard } from '../ChatToolCard';
import { useAppTranslation } from '../i18n';
import { nativeObject } from './settings';
import type { NativeOptions, NativeValue } from './settings';
import { nativeTool, updateNativeTool } from './nativeTools';

export type ProviderFormProps = { value: NativeOptions; onChange: (value: NativeOptions) => void; models: readonly ChatModel[] };
export type OptionsEditor = Pick<ProviderFormProps, 'value' | 'onChange'>;

export function setOption(value: NativeOptions, key: string, next?: NativeValue): NativeOptions {
  const { [key]: _old, ...rest } = value;
  return next === undefined ? rest : { ...rest, [key]: next };
}

export function Card({ title, children, toggle }: React.ComponentProps<typeof ChatToolCard>) {
  const { t } = useAppTranslation();
  return <ChatToolCard title={t(title)} toggle={toggle}>{children}</ChatToolCard>;
}

export function FieldGrid({ children }: { children: ReactNode }) {
  return <div className="chat-provider-field-grid">{children}</div>;
}

type Field = { label: string; value?: NativeValue; disabled?: boolean };
const asText = (value?: NativeValue) => typeof value === 'string' ? value : '';

export function Choice({ label, value, choices, onChange, disabled }: Field & {
  choices: readonly string[] | Readonly<Record<string, string>>; onChange: (value?: string) => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const pairs = Array.isArray(choices) ? choices.map(key => [key, key]) : Object.entries(choices);
  const current = typeof value === 'boolean' ? String(value) : asText(value);
  return <div className="chat-provider-select"><label htmlFor={id}>{t(label)}</label>
    <select id={id} value={current} disabled={disabled} onChange={event => onChange(event.currentTarget.value || undefined)}>
      <option value="">{t('Provider default')}</option>
      {current && !pairs.some(([key]) => key === current) && <option value={current}>{current}</option>}
      {pairs.map(([key, name]) => <option value={key} key={key}>{t(name)}</option>)}
    </select></div>;
}

export function Toggle({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean;
}) {
  const { t } = useAppTranslation();
  return <Switch label={t(label)} checked={checked} disabled={disabled} onCheckedChange={onChange} />;
}

export function ToolMethod({ value, callers, onChange }: {
  value?: NativeValue; callers: readonly string[]; onChange: (value?: readonly string[]) => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const selected = Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  const options = [...new Set([...callers, ...selected])].map(value => ({ value,
    label: value === 'direct' ? t('Direct') : value === 'programmatic' ? t('Code')
      : /^code_execution_\d{8}$/.test(value) ? `${t('Code')} (${value.slice('code_execution_'.length)})` : value,
  }));
  const label = t('Method');
  return <div className="chat-provider-select"><label htmlFor={id}>{label}</label>
    <Select id={id} multiple label={label} value={selected} options={options} placeholder="" search={false}
      onValueChange={next => onChange(next.length ? next : undefined)} />
  </div>;
}

export function OptionalCard({ title, enabled, onToggle, children, disabled }: {
  title: string; enabled: boolean; onToggle: (enabled: boolean) => void; children?: ReactNode; disabled?: boolean;
}) {
  return <Card title={title} toggle={{ checked: enabled, disabled, onChange: onToggle }}>
    {enabled && children}
  </Card>;
}

type NumberField = Field & { min?: number; max?: number; onChange: (value?: number) => void };

export function ToolCard({ value, onChange, type, title, children }: OptionsEditor & {
  type: string; title: string; children?: (tool: NativeOptions, write: (next?: NativeOptions) => void) => ReactNode;
}) {
  const tool = nativeTool(value, type);
  const write = (next?: NativeOptions) => onChange(updateNativeTool(value, type, next));
  return <OptionalCard title={title} enabled={!!tool} onToggle={enabled => write(enabled ? {} : undefined)}>
    {tool && children?.(tool, write)}
  </OptionalCard>;
}

export function Integer(props: NumberField) {
  return <NumberInput {...props} integer />;
}

export function Decimal(props: NumberField) {
  return <NumberInput {...props} />;
}

function NumberInput({ label, value, min, max, onChange, disabled, integer }: NumberField & { integer?: boolean }) {
  const { t } = useAppTranslation();
  const [input, setInput] = useState<string>();
  return <label>{t(label)}<Input type="number" step={integer ? 1 : 'any'} min={min} max={max} disabled={disabled}
    value={input ?? (typeof value === 'number' ? String(value) : '')} onBlur={() => setInput(undefined)} onChange={event => {
      const { value, valueAsNumber, validity } = event.currentTarget;
      setInput(value);
      if (!value && !validity.badInput) onChange();
      else if (validity.valid && (integer ? Number.isSafeInteger(valueAsNumber) : Number.isFinite(valueAsNumber))) onChange(valueAsNumber);
    }} /></label>;
}

export function Text({ label, value, multiline, onChange, disabled }: Field & { multiline?: boolean; onChange: (value?: string) => void }) {
  const { t } = useAppTranslation();
  const props = { value: asText(value), disabled, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    onChange(event.currentTarget.value || undefined) };
  return <label>{t(label)}{multiline ? <textarea rows={3} {...props} /> : <input type="text" {...props} />}</label>;
}

export function JsonField({ label, value, onChange, shape }: {
  label: string; value?: NativeValue; onChange: (value?: NativeValue) => void; shape: 'object' | 'array';
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  return <label>{t(label)}<textarea rows={4} aria-invalid={invalid} aria-describedby={invalid ? id : undefined}
    value={draft ?? (value === undefined ? '' : JSON.stringify(value, null, 2))}
    onBlur={() => { if (!invalid) setDraft(undefined); }} onChange={event => {
      const input = event.currentTarget.value;
      setDraft(input);
      try {
        const parsed = input.trim() ? JSON.parse(input) as NativeValue : undefined;
        if (parsed !== undefined && !(shape === 'array' ? Array.isArray(parsed) : nativeObject(parsed))) {
          setInvalid(true);
          return;
        }
        setInvalid(false);
        onChange(parsed);
      } catch { setInvalid(true); }
    }} />{invalid && <span id={id} role="alert">{t(shape === 'array' ? 'Enter a valid JSON array.' : 'Enter a valid JSON object.')}</span>}</label>;
}

export function ListField({ label, value, onChange, maxItems, maxLength }: Field & {
  onChange: (value?: string[]) => void; maxItems?: number; maxLength?: number;
}) {
  const { t } = useAppTranslation();
  const [draft, setDraft] = useState<string>();
  const list = Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  return <label>{t(label)}<textarea rows={3} value={draft ?? list.join('\n')} onBlur={() => setDraft(undefined)} onChange={event => {
    const input = event.currentTarget.value;
    setDraft(input);
    const lines = [...new Set(input.split(/[\n,]/).map(line => line.trim()).filter(Boolean))];
    if ((maxItems && lines.length > maxItems) || (maxLength && lines.some(line => line.length > maxLength))) return;
    onChange(lines.length ? lines : undefined);
  }} /></label>;
}

export function ParallelCalls({ value, onChange }: OptionsEditor) {
  return <Choice label="Parallel tool calls" value={value.parallel_tool_calls} choices={{ true: 'Enabled', false: 'Disabled' }}
    onChange={next => onChange(setOption(value, 'parallel_tool_calls', next === undefined ? undefined : next === 'true'))} />;
}
