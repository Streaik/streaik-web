import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Tooltip } from '@streaik/themes';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CatalogMark } from './CatalogMark';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import { isJsonObject } from './structure';
import type { JsonSchema, Structure, StructureFormat } from './structure';
import { readStructureFile } from './structureImport';
import type { StructureImportError } from './structureImport';
import type { StructureAgent } from './structurePlugin';
import { validateStructure } from './structureValidation';
import type { Structures } from './useStructures';
import './structure.css';

const empty: StructureFormat = { type: 'json_schema', name: '', strict: true,
  schema: { type: 'object', properties: {}, required: [], additionalProperties: false } };
const types = ['string', 'number', 'integer', 'boolean'] as const;
const json = (value: unknown) => JSON.stringify(value, null, 2);

// Edit basic fields inline without reducing advanced schemas to a lossy UI representation.
function Fields({ schema, onChange }: { schema: JsonSchema; onChange: (value: JsonSchema) => void }) {
  const { t } = useAppTranslation();
  const properties = isJsonObject(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  function write(entries: [string, unknown][], names: unknown[] = required) {
    onChange({ ...schema, properties: Object.fromEntries(entries), required: names });
  }
  const entries = Object.entries(properties);
  return <fieldset className="structure-fields">
    <legend>{t('Fields')}</legend>
    {entries.map(([key, property], index) => {
      const field = isJsonObject(property) ? property : {};
      const simple = isJsonObject(property) && Object.keys(field).every(key => key === 'type')
        && types.some(type => type === field.type);
      return <div className="structure-field" key={index}>
        <input aria-label={t('Field')} className="ui-input" value={key} onChange={event => {
          const next = event.currentTarget.value;
          if (next !== key && !Object.hasOwn(properties, next)) write(entries.map(([name, value]) => [name === key ? next : name, value]),
            required.map(name => name === key ? next : name));
        }} />
        <select aria-label={t('Type')} className="ui-input" value={simple ? String(field.type) : ''} disabled={!simple}
          onChange={event => write(entries.map(([name, value]) => [name, name === key ? { ...field, type: event.currentTarget.value } : value]))}>
          {!simple && <option value="">JSON</option>}
          {types.map(type => <option key={type}>{type}</option>)}
        </select>
        <Button type="button" variant="subtle" aria-label={`${t('Remove')} ${key}`} onClick={() => write(entries.filter(([name]) => name !== key), required.filter(name => name !== key))}>
          <ChatIcon name="trash" />
        </Button>
      </div>;
    })}
    <Button type="button" onClick={() => {
      let n = 1;
      while (Object.hasOwn(properties, `field${n}`)) n++;
      const name = `field${n}`;
      write([...entries, [name, { type: 'string' }]], [...required, name]);
    }}><ChatIcon name="add" />{t('Field')}</Button>
  </fieldset>;
}

function StructureDialog({ item, deleting, store, agent, close }: { item?: Structure; deleting?: boolean;
  store: Structures; agent?: StructureAgent; close: () => void }) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController | null>(null);
  const [format, setFormat] = useState(item?.format ?? empty);
  const [source, setSource] = useState(() => json(format.schema));
  const [advanced, setAdvanced] = useState(!!item);
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const [review, setReview] = useState('');
  const [busy, setBusy] = useState<'ai' | 'save' | ''>('');
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    return () => { operation.current?.abort(); };
  }, []);

  function checked() {
    const result = validateStructure({ ...format, name: format.name.trim(), schema: JSON.parse(source) });
    if (!result.valid) throw new Error(result.errors.join('\n'));
    return result.format;
  }

  async function submit() {
    if (busy) return;
    setError(''); setBusy('save');
    try {
      if (deleting && item) await store.remove(item.id);
      else await store.save(checked(), item?.id);
      dialog.current?.close();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save structure.'); }
    finally { setBusy(''); }
  }

  async function ask(action: 'draft' | 'review') {
    if (!agent || busy) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy('ai'); setError(''); setReview('');
    try {
      // Even invalid JSON can be reviewed. Never save a suggestion automatically.
      const result = await agent(action, prompt.trim(), { name: format.name, strict: format.strict, schema: source }, controller.signal);
      if (controller.signal.aborted) return;
      if (result.format) { setFormat(result.format); setSource(json(result.format.schema)); setAdvanced(true); }
      else if (result.review) setReview(result.review);
      else throw new Error('No AI result.');
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'No AI result.'); }
    finally { if (!controller.signal.aborted) setBusy(''); }
  }

  return <dialog ref={dialog} className="chat-settings agent-dialog skill-dialog" aria-labelledby={id} onClose={close}
    onCancel={event => { if (busy === 'save') event.preventDefault(); }}>
    <header className="chat-settings-header"><h2 id={id}>{t(deleting ? 'Delete' : item ? 'Edit' : 'New')} {t('Structure').toLocaleLowerCase()}</h2></header>
    <form className="structure-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {deleting ? <p>{item?.format.name}</p> : <>
        <fieldset className="structure-form" disabled={!!busy}>
          <label>{t('Name')}<input className="ui-input" value={format.name} maxLength={64}
            onChange={event => setFormat({ ...format, name: event.currentTarget.value })} /></label>
          <label>{t('Description')}<input className="ui-input" value={format.description ?? ''}
            onChange={event => setFormat({ ...format, description: event.currentTarget.value || undefined })} /></label>
          <label><input type="checkbox" checked={format.strict === true} onChange={event => setFormat({ ...format, strict: event.currentTarget.checked })} /> {t('Strict')}</label>
          <label><input type="checkbox" checked={advanced} onChange={event => {
            if (!event.currentTarget.checked) {
              try {
                const schema: unknown = JSON.parse(source);
                if (!isJsonObject(schema) || schema.type !== 'object') throw new Error('The root schema must have type object.');
                setFormat({ ...format, schema });
              } catch (reason) { setError(String(reason)); return; }
            }
            setError(''); setAdvanced(event.currentTarget.checked);
          }} /> JSON</label>
          {advanced ? <label>{t('Schema')}<textarea className="ui-input structure-json" rows={10} value={source} spellCheck={false}
            onChange={event => setSource(event.currentTarget.value)} /></label> :
            <Fields schema={format.schema} onChange={schema => { setFormat({ ...format, schema }); setSource(json(schema)); }} />}
          {agent && <label>AI<input className="ui-input" value={prompt} placeholder={t('Describe a structure')}
            onChange={event => setPrompt(event.currentTarget.value)} /></label>}
          <div className="structure-actions">
            <Button type="button" onClick={() => {
              try { checked(); setError(''); setReview(t('Valid')); }
              catch (reason) { setReview(''); setError(reason instanceof Error ? reason.message : String(reason)); }
            }}>{t('Validate')}</Button>
            {agent && <><Button type="button" disabled={!prompt.trim()} onClick={() => void ask('draft')}>{t('Draft')}</Button>
              <Button type="button" onClick={() => void ask('review')}>{t('Review')}</Button></>}
          </div>
        </fieldset>
        {busy === 'ai' && <p role="status">{t('Working…')}</p>}
        {!busy && review && <p className="structure-feedback" role="status">{review}</p>}
      </>}
      {error && <p className="chat-error structure-feedback" role="alert">{t(error)}</p>}
      <footer className="structure-actions">
        <Button type="button" disabled={busy === 'save'} onClick={() => dialog.current?.close()}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!!busy}>{t(deleting ? 'Delete' : 'Save')}</Button>
      </footer>
    </form>
  </dialog>;
}

export function StructureView({ store, toolbar, menuContainer, agent }: {
  store: Structures; toolbar: HTMLElement | null; menuContainer: HTMLElement | null; agent?: StructureAgent;
}) {
  const { t } = useAppTranslation();
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<{ item?: Structure; deleting?: boolean }>();
  const [importing, setImporting] = useState(false);
  const [errors, setErrors] = useState<StructureImportError[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const createOnMenuClose = useRef(false);
  const activeImport = useRef<AbortController | null>(null);
  const hasItems = store.ready && !store.failed && store.items.length > 0;
  useEffect(() => { if (!hasItems) setQuery(''); }, [hasItems]);
  useEffect(() => () => { activeImport.current?.abort(); activeImport.current = null; }, []);

  async function importFiles(files: File[]) {
    if (!files.length || activeImport.current || !store.ready || store.failed) return;
    const operation = new AbortController();
    activeImport.current = operation;
    const { signal } = operation;
    setImporting(true);
    setErrors([]);
    let saved = false;
    const problems: StructureImportError[] = [];
    try {
      for (const file of files) {
        if (signal.aborted) return;
        const results = await readStructureFile(file, signal).catch(() => [{ file: file.name, reason: 'Could not read the file.' }]);
        for (const result of results) {
          if (signal.aborted) return;
          if ('reason' in result) problems.push(result);
          else {
            try { await store.save(result.format); saved = true; }
            catch { problems.push({ file: result.file, reason: 'Could not save structure.' }); }
          }
        }
      }
      if (!signal.aborted) {
        if (saved) setQuery('');
        setErrors(problems);
      }
    } finally {
      if (activeImport.current === operation) { activeImport.current = null; setImporting(false); }
    }
  }

  const search = query.trim().toLocaleLowerCase();
  const items = store.items.filter(({ format }) => [format.name, format.description].some(text => text?.toLocaleLowerCase().includes(search)))
    .sort((a, b) => a.format.name.localeCompare(b.format.name));
  const add = <Menu.Root modal={false}>
    <Menu.Trigger asChild><Button ref={addButton} type="button" variant="primary" className="agent-create" disabled={!store.ready || store.failed}
      aria-label={t('Add structure')} title={t('Add structure')}><ChatIcon name="add" /></Button></Menu.Trigger>
    <Menu.Portal container={menuContainer}><Menu.Content className="chat-menu" align="end" sideOffset={4} collisionPadding={8}
      onCloseAutoFocus={event => {
        if (!createOnMenuClose.current) return;
        createOnMenuClose.current = false;
        event.preventDefault();
        addButton.current?.focus();
        setErrors([]); setEditor({});
      }}>
      <Menu.Item className="chat-menu-item" onSelect={() => { createOnMenuClose.current = true; }}>
        <ChatIcon name="add" />{t('New')}
      </Menu.Item>
      <Menu.Item className="chat-menu-item" disabled={importing} onSelect={() => file.current?.click()}>
        <ChatIcon name="attachment" />{t('Import')}
      </Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
  return <section className="catalog-content" aria-labelledby="structure-title">
    {toolbar && createPortal(add, toolbar)}
    <header className="catalog-overview-header"><h1 id="structure-title">{t('Structure')}</h1></header>
    {(!toolbar || hasItems) && <div className="catalog-search-toolbar">
      {!toolbar && add}{hasItems && <input className="ui-input agent-input" type="search" aria-label={t('Search structure')} placeholder={t('Search...')}
        value={query} onChange={event => setQuery(event.currentTarget.value)} />}
    </div>}
    <input ref={file} type="file" hidden multiple accept=".json,.zip,application/json,application/zip" onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      void importFiles(files);
    }} />
    {!!errors.length && <p role="alert" className="chat-error structure-feedback">
      {errors.map(({ file, reason }) => t('Could not import {{file}}: {{reason}}', { file, reason: t(reason) })).join('\n')}
    </p>}
    {store.failed ? <p role="alert">{t('Could not open browser storage.')}</p> : hasItems && (
      items.length ? <div className="catalog-grid agent-grid">{items.map(item => <article className="catalog-card agent-card" aria-label={item.format.name} key={item.id}>
        <header className="agent-card-header"><div className="catalog-card-title"><CatalogMark provider="" name={item.format.name} />
          <h2>{item.format.name}</h2></div></header>
        {item.format.description && <p>{item.format.description}</p>}
        <footer className="catalog-card-footer">
          <Tooltip content={t('Edit')} visualOnly><button type="button" className="chat-row-button" aria-label={t('Edit')}
            aria-haspopup="dialog" onClick={() => setEditor({ item })}><ChatIcon name="edit" /></button></Tooltip>
          <Tooltip content={t('Delete')} visualOnly><button type="button" className="chat-row-button" aria-label={t('Delete')}
            aria-haspopup="dialog" onClick={() => setEditor({ item, deleting: true })}><ChatIcon name="trash" /></button></Tooltip>
        </footer>
      </article>)}</div> : <p role="status">{t('No matches.')}</p>)}
    {editor && <StructureDialog {...editor} {...{ store, agent }} close={() => setEditor(undefined)} />}
  </section>;
}
