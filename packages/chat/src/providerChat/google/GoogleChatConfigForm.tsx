import { useState } from 'react';
import type { ReactNode } from 'react';
import { Choice, Decimal, FieldGrid, Integer, JsonField, ListField, OptionalCard, setOption, Text, Toggle } from '../fields';
import type { OptionsEditor, ProviderFormProps } from '../fields';
import { isGoogleAgentModel, nativeObject } from '../settings';
import type { NativeOptions, NativeValue } from '../settings';
import { generationFields, googleClientSearch, googleTextFormat, googleTool, thinkingFields, updateGoogleGeneration, updateGoogleTextFormat, updateGoogleTool } from './options';

const thinkingLevels = { minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high' };
const searchTypes = { web_search: 'Web search', image_search: 'Image search' };
const toolChoices = { auto: 'Automatic', any: 'Required', none: 'None', validated: 'Validated' };

// Some sections have no native enable flag. Opening their controls must not write a placeholder.
function DraftCard({ title, configured, clear, children }: { title: string; configured: boolean; clear: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(configured);
  return <OptionalCard title={title} enabled={open || configured} onToggle={enabled => {
    setOpen(enabled);
    if (!enabled) clear();
  }}>{children}</OptionalCard>;
}

function Thinking({ value, onChange }: OptionsEditor) {
  const generation = nativeObject(value.generation_config) ?? {};
  return <DraftCard title="Thinking" configured={thinkingFields.some(key => generation[key] !== undefined)}
    clear={() => onChange(updateGoogleGeneration(value, { thinking_level: undefined, thinking_summaries: undefined }))}>
    <FieldGrid>
      <Choice label="Thinking level" choices={thinkingLevels} value={generation.thinking_level}
        onChange={thinking_level => onChange(updateGoogleGeneration(value, { thinking_level }))} />
      <Choice label="Thinking summaries" choices={{ auto: 'Automatic', none: 'None' }} value={generation.thinking_summaries}
        onChange={thinking_summaries => onChange(updateGoogleGeneration(value, { thinking_summaries }))} />
    </FieldGrid>
  </DraftCard>;
}

function ToolCard({ value, onChange, type, title, children }: OptionsEditor & {
  type: string; title: string; children?: (tool: NativeOptions, write: (next?: NativeOptions) => void) => ReactNode;
}) {
  const tool = googleTool(value, type);
  const write = (next?: NativeOptions) => onChange(updateGoogleTool(value, type, next));
  return <OptionalCard title={title} enabled={!!tool} onToggle={enabled => write(enabled ? {} : undefined)}>
    {tool && children?.(tool, write)}
  </OptionalCard>;
}

function Search(editor: OptionsEditor) {
  return <ToolCard {...editor} title="Google Search" type="google_search">{(tool, write) => {
    const types = Array.isArray(tool.search_types) && tool.search_types.length ? tool.search_types : ['web_search'];
    return <div className="chat-tool-switches">
      {Object.entries(searchTypes).map(([type, label]) => <Toggle key={type} label={label} checked={types.includes(type)} onChange={enabled => {
        const next = enabled ? [...types, type] : types.filter(item => item !== type);
        write(next.length ? { ...tool, search_types: next } : undefined);
      }} />)}
    </div>;
  }}</ToolCard>;
}

function Maps(editor: OptionsEditor) {
  return <ToolCard {...editor} title="Google Maps" type="google_maps">{(tool, write) => <>
    <Toggle label="Enable Maps widget" checked={tool.enable_widget === true} onChange={enable_widget => write({ ...tool, enable_widget })} />
    <FieldGrid>
      <Decimal label="Latitude" min={-90} max={90} value={tool.latitude} onChange={latitude => write(setOption(tool, 'latitude', latitude))} />
      <Decimal label="Longitude" min={-180} max={180} value={tool.longitude} onChange={longitude => write(setOption(tool, 'longitude', longitude))} />
    </FieldGrid>
  </>}</ToolCard>;
}

function FileSearch({ value, onChange }: OptionsEditor) {
  const saved = googleTool(value, 'file_search');
  const [draft, setDraft] = useState<NativeOptions>();
  const tool = saved ?? draft ?? {};
  const write = (key: string, next?: NativeValue) => {
    const config = setOption(tool, key, next);
    setDraft(config);
    onChange(updateGoogleTool(value, 'file_search', Array.isArray(config.file_search_store_names) && config.file_search_store_names.length ? config : undefined));
  };
  return <OptionalCard title="File search" enabled={!!(saved ?? draft)} onToggle={enabled => {
    setDraft(enabled ? {} : undefined);
    if (!enabled) onChange(updateGoogleTool(value, 'file_search'));
  }}>
    <ListField label="File search store names" value={tool.file_search_store_names} onChange={next => write('file_search_store_names', next)} />
    <FieldGrid>
      <Integer label="Maximum search results" min={1} value={tool.top_k} onChange={next => write('top_k', next)} />
      <Text label="Metadata filter" value={tool.metadata_filter} onChange={next => write('metadata_filter', next)} />
    </FieldGrid>
  </OptionalCard>;
}

function ResponseFormat({ value, onChange }: OptionsEditor) {
  const text = googleTextFormat(value);
  const write = (next?: NativeOptions) => onChange(updateGoogleTextFormat(value, next));
  return <OptionalCard title="Response format" enabled={!!text} onToggle={enabled => write(enabled ? {} : undefined)}>
    <Choice label="Text format" choices={{ 'text/plain': 'Plain text', 'application/json': 'JSON' }} value={text?.mime_type}
      onChange={mime => {
        const next = setOption(text ?? {}, 'mime_type', mime);
        write(mime === 'application/json' ? next : setOption(next, 'schema'));
      }} />
    {text?.mime_type === 'application/json' && <JsonField label="JSON schema" shape="object" value={text.schema}
      onChange={schema => write(setOption(text, 'schema', schema))} />}
  </OptionalCard>;
}

function Generation({ value, onChange }: OptionsEditor) {
  const generation = nativeObject(value.generation_config) ?? {};
  const write = (key: string, next?: NativeValue) => onChange(updateGoogleGeneration(value, { [key]: next }));
  const choice = nativeObject(generation.tool_choice);
  const allowed = nativeObject(choice?.allowed_tools);
  return <DraftCard title="Generation settings" configured={generationFields.some(key => generation[key] !== undefined)}
    clear={() => onChange(updateGoogleGeneration(value, Object.fromEntries(generationFields.map(key => [key, undefined]))))}>
    <FieldGrid>
      <Integer label="Seed" value={generation.seed} onChange={next => write('seed', next)} />
      <Integer label="Maximum output tokens" min={1} value={generation.max_output_tokens} onChange={next => write('max_output_tokens', next)} />
    </FieldGrid>
    <JsonField label="Stop sequences" shape="array" value={generation.stop_sequences} onChange={next => write('stop_sequences', next)} />
    <Choice label="Tool choice" choices={toolChoices} value={choice ? allowed?.mode : generation.tool_choice}
      onChange={mode => write('tool_choice', choice ? { ...choice, allowed_tools: setOption(allowed ?? {}, 'mode', mode) } : mode)} />
    <ListField label="Allowed tools" value={allowed?.tools} onChange={tools => {
      const mode = typeof generation.tool_choice === 'string' ? generation.tool_choice : allowed?.mode;
      const next = setOption({ ...allowed, ...(mode !== undefined && { mode }) }, 'tools', tools);
      write('tool_choice', !tools && Object.keys(choice ?? {}).every(key => key === 'allowed_tools')
        && Object.keys(next).every(key => key === 'mode') ? mode : { ...choice, allowed_tools: next });
    }} />
  </DraftCard>;
}

export function GoogleChatConfigForm({ value, onChange, models }: ProviderFormProps) {
  const edit = (key: string) => (next?: NativeValue) => onChange(setOption(value, key, next));
  return <>
    <Thinking value={value} onChange={onChange} />
    <Search value={value} onChange={onChange} />
    <Maps value={value} onChange={onChange} />
    <ToolCard value={value} onChange={onChange} title="URL context" type="url_context" />
    <ToolCard value={value} onChange={onChange} title="Code execution" type="code_execution" />
    <FileSearch value={value} onChange={onChange} />
    <ToolCard value={value} onChange={onChange} title="Tool search" type="tool_search">{(tool, write) =>
      <Choice label="Tool search execution" choices={{ hosted: 'Hosted', client: 'Client' }}
        value={tool.execution === 'client' ? 'client' : 'hosted'}
        onChange={mode => write(mode === 'client' ? googleClientSearch : {})} />
    }</ToolCard>
    <ResponseFormat value={value} onChange={onChange} />
    <Generation value={value} onChange={onChange} />
    <DraftCard title="Service tier" configured={value.service_tier !== undefined} clear={edit('service_tier')}>
      <Choice label="Service tier" choices={{ flex: 'Flex', standard: 'Standard', priority: 'Priority' }} value={value.service_tier} onChange={edit('service_tier')} />
    </DraftCard>
    <DraftCard title="Safety settings" configured={value.safety_settings !== undefined} clear={edit('safety_settings')}>
      <JsonField label="Safety settings" shape="array" value={value.safety_settings} onChange={edit('safety_settings')} />
    </DraftCard>
    <DraftCard title="Labels" configured={value.labels !== undefined} clear={edit('labels')}>
      <JsonField label="Labels" shape="object" value={value.labels} onChange={edit('labels')} />
    </DraftCard>
    {models.some(model => isGoogleAgentModel(model.id)) && <DraftCard title="Google agent configuration"
      configured={value.agent_config !== undefined} clear={edit('agent_config')}>
      <JsonField label="Google agent configuration" shape="object" value={value.agent_config} onChange={edit('agent_config')} />
    </DraftCard>}
  </>;
}
