import { Card, Choice, FieldGrid, Integer, ListField, Text, Toggle, setOption } from '../fields';
import type { OptionsEditor } from '../fields';
import type { NativeOptions, NativeValue } from '../settings';
import { efforts, list, object, typedItem, updateTypedItem } from './options';
import { ResponseInclude } from './ResponseInclude';

function toolEditor({ value, onChange }: OptionsEditor, kind: string) {
  const tool = typedItem(value.tools, kind);
  const set = (next?: NativeOptions) => onChange(setOption(value, 'tools', updateTypedItem(value.tools, kind, next)));
  const patch = (key: string, next?: NativeValue) => set(setOption(tool ?? {}, key, next));
  return { tool, set, patch };
}

export function WebSearch(props: OptionsEditor) {
  const { tool: web, set, patch } = toolEditor(props, 'web_search');
  const filters = object(web?.filters);
  const location = object(web?.user_location);
  const imageSettings = object(web?.image_settings);
  const contentTypes = list(web?.search_content_types);
  const enabledContent = contentTypes.length ? contentTypes : ['text'];
  return <Card title="Web search">
    <Toggle label="Web search" checked={!!web} onChange={on => set(on ? { search_context_size: 'medium' } : undefined)} />
    {web && <>
      <FieldGrid>
        <Choice label="Search context size" value={web.search_context_size} choices={['low', 'medium', 'high']}
          onChange={next => patch('search_context_size', next)} />
        <Choice label="Return token budget" value={web.return_token_budget} choices={['unlimited']}
          onChange={next => patch('return_token_budget', next)} />
      </FieldGrid>
      <ListField label="Allowed web domains" value={filters.allowed_domains} onChange={domains => {
        const next = setOption(filters, 'allowed_domains', domains);
        patch('filters', Object.keys(next).length ? next : undefined);
      }} />
      <FieldGrid>
        {([['country', 'Country'], ['region', 'Region'], ['city', 'City'], ['timezone', 'Time zone']] as const).map(([key, label]) =>
          <Text key={key} label={label} value={location[key]} onChange={next => {
            const updated = setOption(location, key, next);
            patch('user_location', Object.keys(updated).some(key => key !== 'type') ? { type: 'approximate', ...updated } : undefined);
          }} />)}
      </FieldGrid>
      <Toggle label="External web access" checked={web.external_web_access !== false}
        onChange={on => patch('external_web_access', on ? undefined : false)} />
      <FieldGrid>
        <ResponseInclude {...props} name="web_search_call.action.sources" label="Include web sources" />
        <ResponseInclude {...props} name="web_search_call.results" label="Include web search results" />
        {(['text', 'image'] as const).map(type => <Toggle key={type} label={type === 'text' ? 'Search text' : 'Search images'}
          checked={enabledContent.includes(type)} disabled={enabledContent.length === 1 && enabledContent.includes(type)} onChange={on => {
            const next = on ? [...enabledContent, type] : enabledContent.filter(item => item !== type);
            const updated = setOption(web, 'search_content_types', next.length === 1 && next[0] === 'text' ? undefined : next);
            set(setOption(updated, 'image_settings', next.includes('image') ? web.image_settings : undefined));
          }} />)}
      </FieldGrid>
      {enabledContent.includes('image') && <FieldGrid>
        <Integer label="Maximum image search results" value={imageSettings.max_results} min={1}
          onChange={next => patch('image_settings', setOption(imageSettings, 'max_results', next))} />
        <Toggle label="Include image captions" checked={imageSettings.caption === true}
          onChange={on => patch('image_settings', { ...imageSettings, caption: on })} />
      </FieldGrid>}
    </>}
  </Card>;
}

export function ImageGeneration(props: OptionsEditor) {
  const { tool: image, set, patch } = toolEditor(props, 'image_generation');
  const svg = object(image?.svg);
  return <Card title="Image generation">
    <Toggle label="Image generation" checked={!!image} onChange={on => set(on ? {} : undefined)} />
    {image && <>
      <FieldGrid>
        {([
          ['model', 'Image model', ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2']],
          ['action', 'Image action', ['auto', 'generate', 'edit']],
          ['quality', 'Image quality', ['auto', 'low', 'medium', 'high', 'xhigh', 'max']],
          ['moderation', 'Image moderation', ['auto', 'low']],
          ['background', 'Image background', ['auto', 'transparent', 'opaque']],
          ['size', 'Image size', ['auto', '1024x1024', '1024x1536', '1536x1024']],
          ['output_format', 'Image output format', ['png', 'jpeg', 'webp', 'gif', 'svg']],
        ] as const).map(([key, label, choices]) => <Choice key={key} label={label} value={image[key]} choices={choices}
          onChange={next => patch(key, next)} />)}
        <Integer label="Partial images" value={image.partial_images} min={0} max={3} onChange={next => patch('partial_images', next)} />
        <Integer label="Image output compression" value={image.output_compression} min={0} max={100}
          onChange={next => patch('output_compression', next)} />
        <Choice label="Image complexity" value={image.complexity} choices={['low', 'medium', 'high']}
          onChange={next => patch('complexity', next)} />
      </FieldGrid>
      {image.output_format === 'gif' && <FieldGrid>
        <Integer label="Frame count" value={image.frame_count} min={1} onChange={next => patch('frame_count', next)} />
        <Integer label="Frame duration (ms)" value={image.frame_duration_ms} min={1}
          onChange={next => patch('frame_duration_ms', next)} />
      </FieldGrid>}
      <Toggle label="Configure SVG generation" checked={!!image.svg} onChange={on => patch('svg', on ? {} : undefined)} />
      {!!image.svg && <FieldGrid>
        <Text label="SVG model" value={svg.model} onChange={next => patch('svg', setOption(svg, 'model', next))} />
        <Choice label="SVG reasoning effort" value={object(svg.reasoning).effort} choices={efforts}
          onChange={effort => patch('svg', setOption(svg, 'reasoning',
            effort ? { ...object(svg.reasoning), effort } : undefined))} />
      </FieldGrid>}
    </>}
  </Card>;
}

export function FileSearch(props: OptionsEditor) {
  const { tool: file, set, patch } = toolEditor(props, 'file_search');
  return <Card title="File search">
    <Toggle label="File search" checked={!!file}
      onChange={on => set(on ? { max_num_results: 10, vector_store_ids: [] } : undefined)} />
    {file && <>
      <ListField label="File search vector store IDs (one per line)" value={file.vector_store_ids}
        onChange={next => patch('vector_store_ids', next ?? [])} />
      <FieldGrid>
        <Integer label="Maximum file search results" value={file.max_num_results} min={1} max={50}
          onChange={next => patch('max_num_results', next)} />
        <ResponseInclude {...props} name="file_search_call.results" label="Include file search results" />
      </FieldGrid>
    </>}
  </Card>;
}
