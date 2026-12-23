import { Input, Select, Textarea } from '@streaik/themes';
import { useId, useState } from 'react';
import { useAppTranslation } from './i18n';
import { Decimal, Integer, setOption } from './providerChat/fields';
import type { OptionsEditor } from './providerChat/fields';
import { nativeObject } from './providerChat/settings';
import type { NativeValue } from './providerChat/settings';
import type { FormSchema } from './providerForms';

export function ProviderSchemaEditor({ schema, value, onChange }: OptionsEditor & { schema: FormSchema }) {
  return <div className="chat-provider-field-grid chat-provider-schema">{Object.entries(schema.properties ?? {}).map(([key, field]) =>
    <SchemaField key={key} name={key} field={field} root={schema} value={Object.hasOwn(value, key) ? value[key] : undefined}
      onChange={next => onChange(setOption(value, key, next))} />)}</div>;
}

type FieldProps = { name: string; field: FormSchema; root: FormSchema; value?: NativeValue; onChange: (value?: NativeValue) => void };

function SchemaField({ name, field, root, value, onChange }: FieldProps) {
  const { t } = useAppTranslation();
  const id = useId();
  const ref = field.$ref?.match(/^#\/definitions\/([^/]+)$/)?.[1]?.replaceAll('~1', '/').replaceAll('~0', '~');
  const schema = (ref && root.definitions?.[ref]) || field;
  const label = schema.title ?? field.title ?? name;
  if (schema.readOnly) return null;
  const simple = !schema.oneOf && !schema.anyOf && !schema.allOf && !schema.if;
  const choices = schema.enum ?? (schema.type === 'boolean' ? [true, false] : undefined);
  const titled = schema.oneOf?.length && schema.oneOf.every(item => item.title && Object.hasOwn(item, 'const')) ? schema.oneOf : undefined;
  const values = titled?.map(item => item.const) ?? choices;
  if (values && (titled || values.every(item => item === null || typeof item !== 'object'))) {
    const index = values.findIndex(item => titled ? JSON.stringify(item) === JSON.stringify(value) : Object.is(item, value));
    const legacy = value !== undefined && index < 0;
    return <div className="chat-provider-schema-field"><label htmlFor={id}>{t(label)}</label>
      <Select id={id} label={t(label)} value={legacy ? 'legacy' : index < 0 ? 'default' : String(index)} options={[
        { value: 'default', label: t('Provider default') },
        ...(legacy ? [{ value: 'legacy', label: JSON.stringify(value) }] : []),
        ...values.map((item, index) => ({ value: String(index), label: titled ? t(titled[index].title!) : String(item) })),
      ]} onValueChange={selected => {
        if (selected !== 'legacy') onChange(selected === 'default' ? undefined : values[Number(selected)] as NativeValue);
      }} />
    </div>;
  }
  if (simple && schema.type === 'object' && schema.properties && Object.keys(schema.properties).length &&
      (value === undefined || nativeObject(value))) {
    return <fieldset className="chat-provider-schema-group"><legend>{t(label)}</legend><ProviderSchemaEditor schema={{ ...schema, definitions: root.definitions }}
      value={nativeObject(value) ?? {}} onChange={next => onChange(Object.keys(next).length || value !== undefined ? next : undefined)} /></fieldset>;
  }
  if (simple && (schema.type === 'integer' || schema.type === 'number') && (value === undefined || typeof value === 'number')) {
    const NumberField = schema.type === 'integer' ? Integer : Decimal;
    return <NumberField label={label} value={value} min={schema.minimum} max={schema.maximum} onChange={onChange} />;
  }
  const nullableString = Array.isArray(schema.type) && schema.type.length === 2 && schema.type.includes('string') && schema.type.includes('null');
  if (simple && (schema.type === 'string' || nullableString) && (value === undefined || typeof value === 'string' || (nullableString && value === null))) {
    return <div className="chat-provider-schema-field"><label htmlFor={id}>{t(label)}</label>
      <Input id={id} value={value ?? ''} minLength={schema.minLength} maxLength={schema.maxLength} pattern={schema.pattern}
        onChange={event => onChange(event.currentTarget.value || undefined)} />
    </div>;
  }
  return <JsonValueField label={label} value={value} onChange={onChange} type={schema.type} />;
}

function JsonValueField({ label, value, onChange, type }: { label: string; value?: NativeValue; onChange: FieldProps['onChange']; type: FormSchema['type'] }) {
  const { t } = useAppTranslation();
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  return <div className="chat-provider-schema-field"><label htmlFor={id}>{t(label)}</label>
    <Textarea id={id} rows={4} aria-invalid={invalid} aria-describedby={invalid ? `${id}-error` : undefined}
      value={draft ?? (value === undefined ? '' : JSON.stringify(value, null, 2))}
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
    }} />{invalid && <span id={`${id}-error`} role="alert">{t('Enter a valid JSON value.')}</span>}</div>;
}
