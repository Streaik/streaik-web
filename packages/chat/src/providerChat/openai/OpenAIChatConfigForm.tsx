import { Button } from '@streaik/themes';
import { useAppTranslation } from '../../i18n';
import { Card, Choice, FieldGrid, Integer, ParallelCalls, Text, Toggle, setOption } from '../fields';
import type { OptionsEditor, ProviderFormProps } from '../fields';
import type { NativeValue } from '../settings';
import { efforts, encryptedReasoningInclude, list, object, setOpenAIReasoningChoice, summaries, tiers, typedItem, updateTypedItem } from './options';
import { ResponseInclude } from './ResponseInclude';
import { FileSearch, ImageGeneration, WebSearch } from './HostedTools';
import { ExecutionTools } from './ExecutionTools';
import { ManagedSessions } from './ManagedSessions';
import type { ShellSkillCatalog } from './ShellSkillPicker';

const defaultReasoning = { effort: 'medium', context: 'auto', mode: 'standard', summary: 'auto' };
const defaultModeration = { model: 'omni-moderation-latest', policy: { input: { mode: 'score' }, output: { mode: 'score' } } };
const defaultCache = { mode: 'implicit', ttl: '30m' };

function ContextManagement({ value, onChange }: OptionsEditor) {
  const { t } = useAppTranslation();
  const rows = list(value.context_management);
  const save = (rows: readonly NativeValue[]) => onChange(setOption(value, 'context_management', rows.length ? rows : undefined));
  const move = (from: number, to: number) => {
    const next = [...rows];
    [next[from], next[to]] = [next[to], next[from]];
    save(next);
  };
  return <Card title="Context management">
    {rows.map((value, index) => {
      const entry = object(value);
      return <fieldset key={index}><legend>{t('Context rule {{index}}', { index: index + 1 })}</legend>
        <FieldGrid>
          <Choice label="Context rule type" value={entry.type} choices={['compaction']}
            onChange={type => type && save(rows.map((row, i) => i === index ? { ...entry, type } : row))} />
          {entry.type === 'compaction' && <Integer label="Compaction threshold" min={1000} value={entry.compact_threshold}
            onChange={compact_threshold => compact_threshold !== undefined && save(rows.map((row, i) => i === index
              ? { ...entry, compact_threshold } : row))} />}
        </FieldGrid>
        <div className="chat-provider-actions">
          <Button variant="subtle" disabled={index === 0} onClick={() => move(index, index - 1)}>{t('Move up')}</Button>
          <Button variant="subtle" disabled={index === rows.length - 1} onClick={() => move(index, index + 1)}>{t('Move down')}</Button>
          <Button variant="subtle" onClick={() => save(rows.filter((_, i) => i !== index))}>{t('Remove rule')}</Button>
        </div>
      </fieldset>;
    })}
    <div><Button variant="subtle" onClick={() => save([...rows, { type: 'compaction', compact_threshold: 1000 }])}>{t('Add compaction rule')}</Button></div>
  </Card>;
}

export function OpenAIChatConfigForm({ value, onChange, shellSkills }: ProviderFormProps & { shellSkills?: ShellSkillCatalog }) {
  const props = { value, onChange };
  const set = (key: string, next?: NativeValue) => onChange(setOption(value, key, next));
  const merge = (key: string, field: string, next?: NativeValue) => set(key, setOption(object(value[key]), field, next));
  const reasoning = object(value.reasoning);
  const persistent = !!object(reasoning.experimental).persistent;
  const moderation = object(value.moderation);
  const policy = object(moderation.policy);
  const cache = object(value.prompt_cache_options);
  const multi = object(value.multi_agent);
  const text = object(value.text);
  return <>
    <Card title="Reasoning">
      <Toggle label="Configure reasoning" checked={!!value.reasoning} onChange={on => set('reasoning', on ? defaultReasoning : undefined)} />
      {!!value.reasoning && <FieldGrid>
        <Choice label="Reasoning effort" value={persistent ? 'persistent' : reasoning.effort}
          choices={{ ...Object.fromEntries(efforts.map(effort => [effort, effort])), persistent: 'Persistent' }}
          onChange={next => onChange(setOpenAIReasoningChoice(value, next))} />
        <Choice label="Reasoning summary" value={reasoning.summary} choices={summaries} onChange={next => merge('reasoning', 'summary', next)} />
        <Choice label="Reasoning context" value={reasoning.context} choices={['auto', 'current_turn', 'all_turns']}
          onChange={next => merge('reasoning', 'context', next)} />
        <Choice label="Reasoning mode" value={reasoning.mode} choices={['standard', 'pro']} onChange={next => merge('reasoning', 'mode', next)} />
      </FieldGrid>}
      <ResponseInclude value={value} onChange={onChange} name={encryptedReasoningInclude} label="Include encrypted reasoning" />
    </Card>
    <WebSearch {...props} />
    <ImageGeneration {...props} />
    <ExecutionTools {...props} shellSkills={shellSkills} />
    <Card title="Clock">
      <Toggle label="Clock" checked={persistent || !!typedItem(value.tools, 'clock')} disabled={persistent}
        onChange={on => set('tools', updateTypedItem(value.tools, 'clock', on ? {} : undefined))} />
    </Card>
    <Card title="Multi-agent">
      <Toggle label="Enable multi-agent responses" checked={multi.enabled === true}
        onChange={on => set('multi_agent', on ? { ...multi, enabled: true, max_concurrent_subagents: multi.max_concurrent_subagents ?? 3 } : undefined)} />
      {multi.enabled === true && <Integer label="Maximum concurrent subagents" min={1} value={multi.max_concurrent_subagents}
        onChange={next => merge('multi_agent', 'max_concurrent_subagents', next)} />}
    </Card>
    <FileSearch {...props} />
    <Card title="Prompt caching">
      <Toggle label="Configure prompt caching" checked={!!value.prompt_cache_options}
        onChange={on => set('prompt_cache_options', on ? defaultCache : undefined)} />
      {!!value.prompt_cache_options && <FieldGrid>
        <Choice label="Cache mode" value={cache.mode} choices={['implicit', 'explicit']} onChange={next => merge('prompt_cache_options', 'mode', next)} />
        <Choice label="Cache lifetime" value={cache.ttl} choices={['30m', '12h']} onChange={next => merge('prompt_cache_options', 'ttl', next)} />
      </FieldGrid>}
    </Card>
    <ContextManagement {...props} />
    <Card title="Moderation">
      <Toggle label="Enable moderation" checked={!!value.moderation} onChange={on => set('moderation', on ? defaultModeration : undefined)} />
      {!!value.moderation && <>
        <Text label="Moderation model" value={moderation.model} onChange={next => merge('moderation', 'model', next)} />
        <FieldGrid>
          {(['input', 'output'] as const).map(direction => <Choice key={direction} label={direction === 'input' ? 'Input moderation' : 'Output moderation'}
            value={object(policy[direction]).mode} choices={['score', 'block']}
            onChange={mode => merge('moderation', 'policy', setOption(policy, direction, mode ? { ...object(policy[direction]), mode } : undefined))} />)}
        </FieldGrid>
      </>}
    </Card>
    <ManagedSessions {...props} />
    <Card title="Other">
      <FieldGrid>
        <Choice label="Service tier" value={value.service_tier} choices={tiers} onChange={next => onChange(setOption(value, 'service_tier', next))} />
        <Choice label="Text verbosity" value={text.verbosity} choices={['low', 'medium', 'high']} onChange={next => {
          const patch = setOption(text, 'verbosity', next);
          onChange(setOption(value, 'text', Object.keys(patch).length ? patch : undefined));
        }} />
        <ParallelCalls {...props} />
        <ResponseInclude {...props} name="message.input_image.image_url" label="Include input image URLs" />
        <ResponseInclude {...props} name="message.output_text.logprobs" label="Include output text logprobs" />
        <ResponseInclude {...props} name="computer_call_output.output.image_url" label="Include computer output image URLs" />
      </FieldGrid>
    </Card>
  </>;
}
