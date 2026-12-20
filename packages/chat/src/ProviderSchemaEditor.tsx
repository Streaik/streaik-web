import { useState } from 'react';
import { useAppTranslation } from './i18n';
import { Decimal, FieldGrid, Integer, setOption } from './providerChat/fields';
import type { OptionsEditor } from './providerChat/fields';
import { nativeObject } from './providerChat/settings';
import type { NativeValue } from './providerChat/settings';
import type { FormSchema } from './providerForms';

export function ProviderSchemaEditor({ schema, value, onChange, advanced }: OptionsEditor & { schema: FormSchema; advanced?: boolean }) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState(false);
  const fields = <FieldGrid>{Object.entries(schema.properties ?? {}).map(([key, field]) =>
    <SchemaField key={key} name={key} field={field} root={schema} value={Object.hasOwn(value, key) ? value[key] : undefined}
      onChange={next => onChange(setOption(value, key, next))} />)}</FieldGrid>;
  return advanced ? <details className="chat-tool-card" onToggle={event => {
    if (event.target === event.currentTarget) setExpanded(event.currentTarget.open);
  }}><summary>{t('Native options')}</summary>{expanded && fields}</details> : fields;
}

type FieldProps = { name: string; field: FormSchema; root: FormSchema; value?: NativeValue; onChange: (value?: NativeValue) => void };

function SchemaField({ name, field, root, value, onChange }: FieldProps) {
  const { t } = useAppTranslation();
  const ref = field.$ref?.match(/^#\/definitions\/([^/]+)$/)?.[1]?.replaceAll('~1', '/').replaceAll('~0', '~');
  const schema = (ref && root.definitions?.[ref]) || field;
  const label = schema.title ?? field.title ?? name;
  if (schema.readOnly) return null;
  const simple = !schema.oneOf && !schema.anyOf && !schema.allOf && !schema.if;
  const choices = schema.enum ?? (schema.type === 'boolean' ? [true, false] : undefined);
  if (choices && choices.every(item => item === null || typeof item !== 'object')) {
    const index = choices.findIndex(item => Object.is(item, value));
    const legacy = value !== undefined && index < 0;
    return <label>{t(label)}<select value={legacy ? 'legacy' : index < 0 ? '' : String(index)} onChange={event => {
      const selected = event.currentTarget.value;
      if (selected !== 'legacy') onChange(selected === '' ? undefined : choices[Number(selected)] as NativeValue);
    }}><option value="">{t('Provider default')}</option>
      {legacy && <option value="legacy">{JSON.stringify(value)}</option>}
      {choices.map((item, index) => <option key={index} value={String(index)}>{String(item)}</option>)}
    </select></label>;
  }
  if (simple && schema.type === 'object' && schema.properties && Object.keys(schema.properties).length &&
      (value === undefined || nativeObject(value))) {
    return <fieldset><legend>{t(label)}</legend><ProviderSchemaEditor schema={{ ...schema, definitions: root.definitions }}
      value={nativeObject(value) ?? {}} onChange={next => onChange(Object.keys(next).length || value !== undefined ? next : undefined)} /></fieldset>;
  }
  if (simple && (schema.type === 'integer' || schema.type === 'number') && (value === undefined || typeof value === 'number')) {
    const NumberField = schema.type === 'integer' ? Integer : Decimal;
    return <NumberField label={label} value={value} min={schema.minimum} max={schema.maximum} onChange={onChange} />;
  }
  if (simple && schema.type === 'string' && (value === undefined || typeof value === 'string')) {
    return <label>{t(label)}<input value={value ?? ''} minLength={schema.minLength} maxLength={schema.maxLength} pattern={schema.pattern}
      onChange={event => onChange(event.currentTarget.value || undefined)} /></label>;
  }
  return <JsonValueField label={label} value={value} onChange={onChange} type={schema.type} />;
}

function JsonValueField({ label, value, onChange, type }: { label: string; value?: NativeValue; onChange: FieldProps['onChange']; type: FormSchema['type'] }) {
  const { t } = useAppTranslation();
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  return <label>{t(label)}<textarea rows={4} aria-invalid={invalid} value={draft ?? (value === undefined ? '' : JSON.stringify(value, null, 2))}
    onBlur={() => { if (!invalid) setDraft(undefined); }} onChange={event => {
      const text = event.currentTarget.value;
      setDraft(text);
      try {
        const parsed = text.trim() ? JSON.parse(text) as NativeValue : undefined;
        const kind = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
        if (parsed !== undefined && type && !(typeof type === 'string' ? [type] : type).some(allowed =>
          allowed === kind || allowed === 'integer' && typeof parsed === 'number' && Number.isSafeInteger(parsed))) throw new Error('Value type');
        setInvalid(false);
        onChange(parsed);
      } catch { setInvalid(true); }
    }} />{invalid && <span role="alert">{t('Enter a valid JSON value.')}</span>}</label>;
}
