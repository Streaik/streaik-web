import { useId, type ReactNode } from 'react';
import { Select } from '@streaik/themes';
import type { CatalogModel } from '@streaik/gateway';
import { ModelPicker } from '../ModelPicker';
import { useAppTranslation } from '../i18n';
import type { FormSchema } from '../providerForms';
import { Card, Choice, FieldGrid, Integer, OptionalCard, Text } from './fields';
import type { OptionsEditor } from './fields';
import type { NativeOptions } from './settings';
import { BooleanChoice, edit, section } from './anthropic/fields';
import { typedItem, updateTypedItem } from './openai/options';

function Tool({ title, type, children, ...editor }: OptionsEditor & {
  title: string; type: string; children: (parameters: OptionsEditor) => ReactNode;
}) {
  const tools = editor.value.tools;
  const tool = typedItem(tools, type);
  const set = (next?: NativeOptions) => edit(editor, 'tools')(updateTypedItem(tools, type, next));
  return <OptionalCard title={title} enabled={!!tool} onToggle={on => set(on ? {} : undefined)}>
    {tool && <FieldGrid>{children(section({ value: tool, onChange: set }, 'parameters'))}</FieldGrid>}
  </OptionalCard>;
}

function ProviderList({ provider, field, label, names }: {
  provider: OptionsEditor; field: string; label: string; names: ReadonlyMap<string, string>;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const current = provider.value[field];
  const selected: string[] = Array.isArray(current) ? current.filter(item => typeof item === 'string') : [];
  const options = [...new Set([...names.keys(), ...selected])].map(value => ({ value, label: names.get(value) ?? value }));
  return <div className="chat-provider-select"><label htmlFor={id}>{t(label)}</label>
    <Select id={id} multiple label={t(label)} options={options} value={selected} placeholder={t('Provider default')}
      selectionSummary={selected.map(slug => names.get(slug) ?? slug).join(', ')} search={{ clearLabel: `${t('Clear')} ${t(label)}` }}
      onValueChange={next => edit(provider, field)(next.length ? next : undefined)} />
  </div>;
}

const prefix = 'openrouter/';

function ToolModel({ catalog, type, parameters }: {
  catalog: readonly CatalogModel[]; type: 'image' | 'language'; parameters: OptionsEditor;
}) {
  const { t } = useAppTranslation();
  const models = catalog.filter(model => model.provider === 'openrouter' && model.id.startsWith(prefix) && model.type === type);
  const saved = parameters.value.model;
  const selected = typeof saved === 'string' && saved ? models.find(model => model.id === prefix + saved) : undefined;
  return <div className="chat-provider-select"><span>{t('Model')}</span>
    <ModelPicker providerType={type === 'image' ? 'image' : 'chat'} models={models} multiple={false} clearable
      selected={selected ? [selected] : []} onChange={([id]) => edit(parameters, 'model')(id?.slice(prefix.length))} />
    {!selected && typeof saved === 'string' && saved && <button type="button" aria-label={t('Clear model selection')}
      onClick={() => edit(parameters, 'model')()}>{saved} ×</button>}
  </div>;
}

export function OpenRouterChatConfigForm({ schema, catalog, ...editor }: OptionsEditor & { schema: FormSchema; catalog: readonly CatalogModel[] }) {
  const provider = section(editor, 'provider');
  const { value } = provider;
  const names = new Map<string, string>();
  for (const option of schema.definitions?.providerSlug?.anyOf ?? []) {
    if (typeof option.const === 'string' && option.title) names.set(option.const, option.title);
  }
  return <>
    <Card title="Routing"><FieldGrid>
      <Choice label="Sort" value={value.sort} choices={['price', 'throughput', 'latency', 'exacto']} onChange={edit(provider, 'sort')} />
      <Choice label="Service tier" value={editor.value.service_tier} choices={['auto', 'default', 'fast', 'flex', 'priority', 'scale', 'ultrafast']}
        onChange={edit(editor, 'service_tier')} />
      <BooleanChoice label="Allow fallbacks" value={value.allow_fallbacks} onChange={edit(provider, 'allow_fallbacks')} />
      <BooleanChoice label="Require parameters" value={value.require_parameters} onChange={edit(provider, 'require_parameters')} />
      <ProviderList label="Order" field="order" provider={provider} names={names} />
      <ProviderList label="Only" field="only" provider={provider} names={names} />
      <ProviderList label="Ignore" field="ignore" provider={provider} names={names} />
    </FieldGrid></Card>
    <Card title="Privacy"><FieldGrid>
      <Choice label="Data collection" value={value.data_collection} choices={{ allow: 'Allow', deny: 'Deny' }} onChange={edit(provider, 'data_collection')} />
      <BooleanChoice label="Zero data retention" value={value.zdr} onChange={edit(provider, 'zdr')} />
      <BooleanChoice label="TEE" value={value.tee} onChange={edit(provider, 'tee')} />
    </FieldGrid></Card>
    <Tool {...editor} title="Web search" type="openrouter:web_search">{p => <>
      <Choice label="Engine" value={p.value.engine} choices={['auto', 'native', 'exa', 'parallel', 'firecrawl', 'perplexity']} onChange={edit(p, 'engine')} />
      <Integer label="Max results" min={1} value={p.value.max_results} onChange={edit(p, 'max_results')} />
    </>}</Tool>
    <Tool {...editor} title="Web fetch" type="openrouter:web_fetch">{p => <>
      <Choice label="Engine" value={p.value.engine} choices={['auto', 'native', 'openrouter', 'exa', 'parallel', 'firecrawl']} onChange={edit(p, 'engine')} />
      <Integer label="Max uses" min={1} value={p.value.max_uses} onChange={edit(p, 'max_uses')} />
    </>}</Tool>
    <Tool {...editor} title="Image generation" type="openrouter:image_generation">{p => <>
      <ToolModel catalog={catalog} type="image" parameters={p} />
      <Text label="Size" value={p.value.size} onChange={edit(p, 'size')} />
      <Choice label="Quality" value={p.value.quality} choices={['auto', 'low', 'medium', 'high']} onChange={edit(p, 'quality')} />
    </>}</Tool>
    <Tool {...editor} title="Date & Time" type="openrouter:datetime">{p =>
      <Text label="Time zone" value={p.value.timezone} onChange={edit(p, 'timezone')} />}</Tool>
    <Tool {...editor} title="Advisor" type="openrouter:advisor">{p => <>
      <ToolModel catalog={catalog} type="language" parameters={p} />
      <Text label="Instructions" multiline value={p.value.instructions} onChange={edit(p, 'instructions')} />
    </>}</Tool>
  </>;
}
