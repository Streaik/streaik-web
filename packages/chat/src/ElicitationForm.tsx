import { Button, DateTimeInput, Input, Select, Textarea } from '@streaik/themes';
import { useId, useState } from 'react';
import type { ElicitRequestFormParams, ElicitResult } from '@modelcontextprotocol/client';
import { elicitationDateTimeLocal, elicitationDateTimeValue, elicitationDefaults, elicitationFields, isMultilineElicitationText, validateElicitation } from './elicitation';
import { useAppTranslation } from './i18n';

type Value = NonNullable<ElicitResult['content']>[string];

// This component deals only with form data; callers own the request and transport.
export function ElicitationForm({ request, onAnswer }: { request: ElicitRequestFormParams; onAnswer: (result: ElicitResult) => void }) {
  const { t } = useAppTranslation();
  const id = useId();
  const [fields] = useState(() => elicitationFields(request.requestedSchema));
  const [values, setValues] = useState(() => elicitationDefaults(fields));
  const [invalidDates, setInvalidDates] = useState(() => new Set<string>());
  const [submitted, setSubmitted] = useState(false);
  const { content, errors } = validateElicitation(fields, values);
  const missingSchema = request.requestedSchema.required?.some(name => !Object.hasOwn(request.requestedSchema.properties, name));
  function set(name: string, value?: Value) {
    setValues(current => {
      const next = new Map(current);
      if (value === undefined) next.delete(name); else next.set(name, value);
      return next;
    });
  }

  return <form className="elicitation-form" noValidate autoComplete="off" onSubmit={event => {
    event.preventDefault();
    setSubmitted(true);
    if (!missingSchema && !errors.size && !invalidDates.size) onAnswer({ action: 'accept', content });
  }}>
    <p className="elicitation-message">{request.message}</p>
    {fields.map(({ name, property, required, options }, index) => {
      const fieldId = `${id}-${index}`;
      const value = values.get(name);
      const error = submitted && (invalidDates.has(name) ? 'invalid' : errors.get(name));
      const descriptionId = property.description ? `${fieldId}-description` : undefined;
      const errorId = error ? `${fieldId}-error` : undefined;
      const accessibility = { 'aria-describedby': [descriptionId, errorId].filter(Boolean).join(' ') || undefined,
        'aria-invalid': error ? true : undefined };
      const title = property.title || name;
      const description = property.description && <small id={descriptionId}>{property.description}</small>;
      const validation = error && <small id={errorId} className="chat-error" role="alert">{t(error === 'required' ? 'This field is required.' : 'Enter a valid value.')}</small>;
      const label = `${title}${required ? ' *' : ''}`;
      const placeholder = t('Select an option');
      const control = { id: fieldId, required, ...accessibility };
      let field;
      if (property.type === 'array') {
        const selected = Array.isArray(value) ? value : [];
        const choices = options ?? [];
        field = <>
          <Select {...control} label={label} multiple search={false} placeholder={placeholder}
            options={choices.map((option, i) => ({ value: String(i), label: option.title }))}
            value={selected.map(item => String(choices.findIndex(option => option.const === item)))}
            onValueChange={selection => {
              const next = selection.map(index => choices[Number(index)].const);
              set(name, next.length || required || property.default !== undefined ? next : undefined);
            }} />
          {required && value === undefined && (property.minItems ?? 0) === 0 &&
            <Button type="button" variant="subtle" onClick={() => set(name, [])}>{t('Use empty selection')}</Button>}
        </>;
      } else if (options || property.type === 'boolean') {
        const choices = options ?? [{ const: 'true', title: t('Yes') }, { const: 'false', title: t('No') }];
        // Encode choices so an empty-string MCP enum is distinct from an unset field.
        const selected = value === undefined ? -1 : choices.findIndex(option => option.const === String(value));
        const items = choices.map((option, i) => ({ value: String(i), label: option.title }));
        if (selected !== -1) items.unshift({ value: '-1', label: placeholder });
        field = <Select {...control} label={label} placeholder={placeholder} value={selected === -1 ? '' : String(selected)}
          options={items} onValueChange={index => {
            const choice = choices[Number(index)]?.const;
            set(name, choice === undefined ? undefined : property.type === 'boolean' ? choice === 'true' : choice);
          }} />;
      } else {
        const format = 'format' in property ? property.format : undefined;
        const text = value === undefined ? '' : String(value);
        field = format === 'date-time' ? <DateTimeInput {...control} aria-labelledby={`${fieldId}-label`}
          value={elicitationDateTimeLocal(text)} onValueChange={local => {
            const next = local ? elicitationDateTimeValue(local) : undefined;
            const invalid = local === null || (!!local && next === undefined);
            setInvalidDates(current => {
              if (current.has(name) === invalid) return current;
              const dates = new Set(current);
              if (invalid) dates.add(name); else dates.delete(name);
              return dates;
            });
            if (!invalid) set(name, next);
          }} /> : isMultilineElicitationText(property)
          ? <Textarea {...control} rows={3} value={text} onChange={event => set(name, event.currentTarget.value || undefined)} />
          : <Input {...control} type={format === 'uri' ? 'url' : format ?? 'text'}
              inputMode={property.type === 'integer' || property.type === 'number' ? 'decimal' : undefined}
              value={text} onChange={event => set(name, event.currentTarget.value || undefined)} />;
      }
      return <div key={name} className="elicitation-field">
        <label id={`${fieldId}-label`} htmlFor={fieldId}>{label}</label>{description}{field}{validation}
      </div>;
    })}
    {missingSchema && <p role="alert" className="chat-error">{t('This form cannot be completed.')}</p>}
    <footer className="chat-tool-footer">
      <Button type="button" variant="subtle" onClick={() => onAnswer({ action: 'cancel' })}>{t('Cancel')}</Button>
      <Button type="button" onClick={() => onAnswer({ action: 'decline' })}>{t('Decline')}</Button>
      <Button type="submit" variant="primary" disabled={missingSchema}>{t('Accept')}</Button>
    </footer>
  </form>;
}
