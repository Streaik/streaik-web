import { useState } from 'react';
import { Card, Choice, FieldGrid, Integer, ListField, setOption, ToolCard } from './fields';
import type { OptionsEditor } from './fields';
import { nativeObject } from './settings';
import type { NativeOptions, NativeValue } from './settings';
import { useAppTranslation } from '../i18n';

function filter(tool: NativeOptions, key: string, next?: NativeValue) {
  const filters = setOption(nativeObject(tool.filters) ?? {}, key, next);
  return setOption(tool, 'filters', Object.keys(filters).length ? filters : undefined);
}

export function PerplexityAgentForm({ value, onChange }: OptionsEditor) {
  const { t } = useAppTranslation();
  const [language, setLanguage] = useState<string>();
  const editor = { value, onChange };
  return <>
    <Card title="Research"><FieldGrid>
      <Integer label="Max research steps" min={1} max={500} value={value.max_steps}
        onChange={next => onChange(setOption(value, 'max_steps', next))} />
      <label>{t('Response language')}<input type="text" placeholder="en" maxLength={2} pattern="[A-Za-z]{2}"
        value={language ?? (typeof value.language_preference === 'string' ? value.language_preference : '')}
        onBlur={() => setLanguage(undefined)} onChange={({ currentTarget: input }) => {
          setLanguage(input.value);
          if (input.validity.valid) onChange(setOption(value, 'language_preference', input.value.toLowerCase() || undefined));
        }} /></label>
    </FieldGrid></Card>
    <ToolCard {...editor} title="Web search" type="web_search">{(tool, write) => <>
      <FieldGrid>
        <Choice label="Search type" choices={{ web: 'Web', fast: 'Fast' }} value={tool.search_type}
          onChange={next => write(setOption(tool, 'search_type', next))} />
        <Integer label="Max results" min={1} max={50} value={tool.max_results} onChange={next => write(setOption(tool, 'max_results', next))} />
        <Choice label="Recency" choices={{ hour: 'Hour', day: 'Day', week: 'Week', month: 'Month', year: 'Year' }}
          value={nativeObject(tool.filters)?.search_recency_filter} onChange={next => write(filter(tool, 'search_recency_filter', next))} />
      </FieldGrid>
      <ListField label="Domains" value={nativeObject(tool.filters)?.search_domain_filter} maxItems={200} maxLength={253}
        onChange={next => write(filter(tool, 'search_domain_filter', next))} />
    </>}</ToolCard>
    <ToolCard {...editor} title="Fetch URL" type="fetch_url">{(tool, write) =>
      <Integer label="Max URLs" min={1} max={10} value={tool.max_urls} onChange={next => write(setOption(tool, 'max_urls', next))} />
    }</ToolCard>
    <ToolCard {...editor} title="Image search" type="image_search">{(tool, write) => <FieldGrid>
      <Integer label="Max results" min={1} max={30} value={tool.max_results} onChange={next => write(setOption(tool, 'max_results', next))} />
      <Choice label="Safe search" choices={{ true: 'Enabled', false: 'Disabled' }} value={nativeObject(tool.filters)?.safe_search}
        onChange={next => write(filter(tool, 'safe_search', next === undefined ? undefined : next === 'true'))} />
    </FieldGrid>}</ToolCard>
    <ToolCard {...editor} title="Finance search" type="finance_search" />
    <ToolCard {...editor} title="People search" type="people_search" />
    <ToolCard {...editor} title="Sandbox" type="sandbox" />
    <ToolCard {...editor} title="Browser" type="browser" />
  </>;
}
