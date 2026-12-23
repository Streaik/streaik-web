import { Card, Choice, FieldGrid, Integer, JsonField, ListField, setOption, Text } from './fields';
import type { OptionsEditor } from './fields';
import { nativeObject } from './settings';
import type { NativeValue } from './settings';

export function ThauraChatForm({ value, onChange }: OptionsEditor) {
  const search = nativeObject(value.web_search_options);
  return <Card title="Web search" toggle={{ checked: !!search,
    onChange: enabled => onChange(setOption(value, 'web_search_options', enabled ? search ?? {} : undefined)) }} />;
}

export function DitfaChatForm({ value, onChange }: OptionsEditor) {
  return <Card title="Billing"><FieldGrid>
    <Choice label="Paid fallback" value={value.allow_paid} choices={{ true: 'Allow', false: 'Disallow' }}
      onChange={next => onChange(setOption(value, 'allow_paid', next === undefined ? undefined : next === 'true'))} />
  </FieldGrid></Card>;
}

export function SpekoChatForm({ value, onChange }: OptionsEditor) {
  const intent = nativeObject(value.intent) ?? {};
  const constraints = nativeObject(value.constraints) ?? {};
  const allowed = nativeObject(constraints.allowedProviders) ?? {};
  const put = (name: string) => (next?: NativeValue) => onChange(setOption(value, name, next));
  const route = (key: string) => (next?: NativeValue) => {
    const updated = setOption(intent, key, next);
    put('intent')(Object.keys(updated).length ? updated : undefined);
  };
  return <Card title="Routing"><FieldGrid>
    <Text label="Language" value={intent.language} onChange={route('language')} />
    <Choice label="Region" value={intent.region} choices={['global', 'us-east4', 'europe-west3', 'asia-southeast1']} onChange={route('region')} />
    <Choice label="Optimize" value={intent.optimizeFor} choices={['balanced', 'accuracy', 'latency', 'cost']} onChange={route('optimizeFor')} />
    <Choice label="Effort" value={value.reasoningEffort} choices={['none', 'minimal', 'low', 'medium', 'high', 'xhigh']} onChange={put('reasoningEffort')} />
    <ListField label="Providers" value={allowed.llm} onChange={llm => {
      const providers = setOption(allowed, 'llm', llm);
      const next = setOption(constraints, 'allowedProviders', Object.keys(providers).length ? providers : undefined);
      put('constraints')(Object.keys(next).length ? next : undefined);
    }} />
    <Integer label="Tool hops" value={value.maxToolHops} min={1} max={16} onChange={put('maxToolHops')} />
  </FieldGrid></Card>;
}

export function AderraChatForm({ value, onChange }: OptionsEditor) {
  const put = (name: string) => (next?: NativeValue) => onChange(setOption(value, name, next));
  return <Card title="Music"><FieldGrid>
    <Text label="Style" value={value.style} onChange={put('style')} />
    <Text label="Lyrics" value={value.lyrics} multiline onChange={put('lyrics')} />
    <Choice label="Instrumental" value={value.instrumental} choices={{ true: 'Yes', false: 'No' }}
      onChange={next => put('instrumental')(next === undefined ? undefined : next === 'true')} />
    <Integer label="Duration" value={value.duration} min={5} max={240} onChange={put('duration')} />
    <JsonField label="Extras" shape="object" value={value.extras} onChange={put('extras')} />
  </FieldGrid></Card>;
}
