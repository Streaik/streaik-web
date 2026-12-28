import { useId, useRef, useState } from 'react';
import { Button } from '@streaik/themes';
import { ChatIcon } from '../../ChatIcon';
import { useAppTranslation } from '../../i18n';
import { Card, Choice, FieldGrid, Integer, Text, Toggle } from '../fields';
import type { OptionsEditor, ProviderFormProps } from '../fields';
import type { NativeOptions } from '../settings';
import { anthropicBetas, anthropicChatHeaders, anthropicDefaults, anthropicSelectedBetas, maxAnthropicResumptions } from './options';
import { array, CacheFields, edit, object, OptionalCard, section } from './fields';
import { AnthropicToolCards } from './tools';
import { AnthropicContextManagement } from './ContextManagement';

const betaOptions = [
  anthropicBetas.mcpClient, 'interleaved-thinking-2025-05-14', anthropicBetas.contextManagement,
  'model-context-window-exceeded-2025-08-26', 'fast-mode-2026-02-01', 'mid-conversation-tool-changes-2026-07-01',
  'managed-agents-2026-04-01', 'task-budgets-2026-03-13', 'server-side-fallback-2026-07-01', anthropicBetas.advisor,
  'cache-diagnosis-2026-04-07', 'thinking-display-updates-2026-08-18', 'mid-conversation-system-clear-at-2026-08-21',
  'mid-conversation-output-config-2026-07-01', 'thinking-binding-controls-2026-08-01', anthropicBetas.compaction,
  'inline-tools-2026-09-15', anthropicBetas.thinkingTitles, anthropicBetas.resumption, anthropicBetas.thinkingTokenCount,
].sort();

const thinkingChoices = { adaptive: 'Adaptive', enabled: 'Enabled', disabled: 'Disabled', between_tools: 'Between tools' };

function Thinking(editor: OptionsEditor) {
  const thinking = section(editor, 'thinking');
  const binding = section(thinking, 'block_binding');
  const type = thinking.value.type;
  return <OptionalCard title="Thinking" enabled={!!editor.value.thinking}
    onToggle={enabled => edit(editor, 'thinking')(enabled ? { type: 'adaptive' } : undefined)}>
    <Choice label="Mode" choices={thinkingChoices} value={type} onChange={(next = 'adaptive') => {
      const { budget_tokens, display, block_binding, ...rest } = thinking.value;
      thinking.onChange({ ...rest, type: next,
        ...(next === 'enabled' && { budget_tokens: budget_tokens ?? 1024 }),
        ...(next !== 'disabled' && display !== undefined && { display }),
        ...((next === 'adaptive' || next === 'enabled') && block_binding !== undefined && { block_binding }),
      });
    }} />
    <FieldGrid>
      {type !== 'disabled' && <Choice label="Display" value={thinking.value.display}
        choices={{ summarized: 'Summarized', omitted: 'Omitted', updates: 'Updates', titles: 'Titles' }} onChange={edit(thinking, 'display')} />}
      {(type === 'enabled' || type === 'adaptive') && <Choice label="Block prefix mismatch" value={binding.value.prefix_mismatch_behavior}
        choices={{ error: 'Error', drop_block: 'Drop block' }} onChange={edit(binding, 'prefix_mismatch_behavior')} />}
      {type === 'enabled' && <Integer label="Budget" min={1024} value={thinking.value.budget_tokens}
        onChange={value => edit(thinking, 'budget_tokens')(value ?? 1024)} />}
    </FieldGrid>
  </OptionalCard>;
}

function Output(editor: OptionsEditor) {
  const output = section(editor, 'output_config');
  const budget = object(output.value.task_budget);
  return <OptionalCard title="Output" enabled={!!editor.value.output_config}
    onToggle={enabled => edit(editor, 'output_config')(enabled ? { effort: 'medium' } : undefined)}>
    <FieldGrid>
      <Choice label="Effort" choices={{ low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum' }}
        value={output.value.effort} onChange={edit(output, 'effort')} />
      <Integer label="Task budget" min={1} value={budget.total}
        onChange={total => edit(output, 'task_budget')(total === undefined ? undefined : { ...budget, type: 'tokens', total })} />
    </FieldGrid>
  </OptionalCard>;
}

function Container(editor: OptionsEditor) {
  const { t } = useAppTranslation();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const container = typeof editor.value.container === 'string' ? { id: editor.value.container } : object(editor.value.container);
  const skills = array(container.skills);
  const update = (next: NativeOptions) => edit(editor, 'container')(next);
  const updateSkills = (next: typeof skills) => update({ ...container, skills: next.length ? next : undefined });
  const customSkills = skills.flatMap((raw, index) => {
    const skill = object(raw);
    return skill.type === 'custom' && typeof skill.skill_id === 'string' ? [{ id: skill.skill_id, index }] : [];
  });
  const id = draft.trim();
  const canAdd = id.length > 0 && !customSkills.some(skill => skill.id === id);
  const addLabel = t('Add skill');
  const add = () => {
    if (!canAdd) return;
    updateSkills([...skills, { type: 'custom', skill_id: id }]);
    setDraft('');
    input.current?.focus();
  };
  return <OptionalCard title="Container" enabled={editor.value.container != null}
    onToggle={enabled => { setDraft(''); edit(editor, 'container')(enabled ? {} : undefined); }}>
    <label htmlFor={inputId}>{t('Custom skill IDs')}</label>
    <div className="chat-provider-item-entry">
      <input id={inputId} ref={input} value={draft} onChange={event => setDraft(event.currentTarget.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(); }
      }} />
      <Button type="button" variant="subtle" aria-label={addLabel} title={addLabel} disabled={!canAdd} onClick={add}><ChatIcon name="add" /></Button>
    </div>
    {customSkills.length > 0 && <ul className="chat-provider-item-list">
      {customSkills.map(({ id, index }) => {
        const label = t('Remove skill {{name}}', { name: id });
        return <li key={index}><span>{id}</span>
          <Button type="button" variant="subtle" aria-label={label} title={label} onClick={() => {
            updateSkills(skills.filter((_, i) => i !== index));
            input.current?.focus();
          }}><ChatIcon name="close" /></Button>
        </li>;
      })}
    </ul>}
    <div className="chat-tool-switches">
      {Object.entries({ pptx: 'PowerPoint', xlsx: 'Excel', docx: 'Word', pdf: 'PDF' }).map(([id, label]) => {
        const match = (raw: unknown) => object(raw).type === 'anthropic' && object(raw).skill_id === id;
        return <Toggle key={id} label={label} checked={skills.some(match)} onChange={enabled => updateSkills(enabled
          ? [...skills, { type: 'anthropic', skill_id: id, version: 'latest' }] : skills.filter(raw => !match(raw)))} />;
      })}
    </div>
  </OptionalCard>;
}

function SessionBudget(editor: OptionsEditor) {
  const budget = object(editor.value.budget);
  const cost = object(budget.max_list_cost);
  const [on, setOn] = useState(editor.value.budget != null);
  const [draft, setDraft] = useState<string>();
  const amount = typeof cost.amount === 'string' && /^\d+$/.test(cost.amount) ? BigInt(cost.amount) : undefined;
  const dollars = amount === undefined ? undefined : `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;
  return <OptionalCard title="Session budget" enabled={on}
    onToggle={enabled => { setOn(enabled); if (!enabled) { setDraft(undefined); edit(editor, 'budget')(); } }}>
    <Text label="Maximum list cost (USD)" value={draft ?? dollars} onChange={value => {
      setDraft(value ?? '');
      if (!value) { edit(editor, 'budget')(); return; }
      const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(value.trim());
      if (!match) return;
      const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
      if (cents > 0n) edit(editor, 'budget')({ ...budget, type: 'limit', max_list_cost: { ...cost, amount: String(cents), currency: 'USD' } });
    }} />
  </OptionalCard>;
}

const splitBetas = (value: unknown) => typeof value === 'string' ? value.split(',').map(item => item.trim()).filter(Boolean) : [];

function Headers(editor: OptionsEditor) {
  const { value } = editor;
  const selected = anthropicSelectedBetas(value['anthropic-beta']);
  const required = splitBetas(anthropicChatHeaders({}, value)['anthropic-beta']);
  const managed = new Set([...betaOptions, ...required]);
  const toggleBeta = (beta: string, enabled: boolean) => {
    const next = (enabled ? [...selected, beta] : selected.filter(item => item !== beta)).join(',') || undefined;
    if (beta === anthropicBetas.compaction && enabled && object(value.compaction).type !== 'summarize') {
      editor.onChange({ ...value, 'anthropic-beta': next, compaction: { type: 'summarize' } });
    } else edit(editor, 'anthropic-beta')(next);
  };
  return <Card title="Headers">
      <Choice label="API version" choices={['2026-10-21', '2023-06-01']}
        value={value['anthropic-version'] ?? anthropicDefaults['anthropic-version']} onChange={edit(editor, 'anthropic-version')} />
      <div className="chat-tool-switches">
        {[...managed].map(beta => <Toggle key={beta} label={beta} checked={required.includes(beta) || selected.includes(beta)}
          disabled={required.includes(beta) || (beta === anthropicBetas.compaction && array(object(value.context_management).edits).length > 0)}
          onChange={enabled => toggleBeta(beta, enabled)} />)}
      </div>
    </Card>;
}

export function AnthropicChatConfigForm({ value, onChange }: ProviderFormProps) {
  const editor = { value, onChange };
  const compaction = object(value.compaction);
  const contextEdits = array(object(value.context_management).edits);
  const betas = value['anthropic-beta'];
  return <>
    <Integer label="Maximum output tokens" value={value.max_tokens ?? anthropicDefaults.max_tokens} min={1} max={2147483647}
      onChange={edit(editor, 'max_tokens')} />
    <CacheFields {...editor} title="Cache" />
    <OptionalCard title="Context compaction" enabled={compaction.type === 'summarize'} disabled={contextEdits.length > 0}
      onToggle={enabled => onChange({ ...value, compaction: enabled ? { ...compaction, type: 'summarize' } : undefined,
        ...(!enabled && { 'anthropic-beta': splitBetas(betas).filter(beta => beta !== anthropicBetas.compaction).join(',') || undefined }),
      })}>
      <Text label="Instructions" multiline value={compaction.instructions} onChange={edit(section(editor, 'compaction'), 'instructions')} />
    </OptionalCard>
    <Thinking {...editor} />
    <Output {...editor} />
    <Container {...editor} />
    <AnthropicToolCards {...editor} />
    <AnthropicContextManagement {...editor} />
    <SessionBudget {...editor} />
    <OptionalCard title="Resumption" enabled={object(value.resumption).type === 'enabled'}
      onToggle={enabled => edit(editor, 'resumption')(enabled ? { type: 'enabled' } : undefined)}>
      <Integer label="Maximum resumptions" min={0} max={2147483647}
        value={maxAnthropicResumptions(value.max_resumptions)} onChange={edit(editor, 'max_resumptions')} />
    </OptionalCard>
    <Card title="Other">
      <FieldGrid>
        <Choice label="Speed" choices={{ standard: 'Standard', fast: 'Fast' }} value={value.speed} onChange={edit(editor, 'speed')} />
        <Choice label="Service tier" choices={{ auto: 'Automatic', standard_only: 'Standard only' }}
          value={value.service_tier} onChange={edit(editor, 'service_tier')} />
        <Choice label="Inference geography" choices={{ global: 'Global', us: 'United States' }}
          value={value.inference_geo} onChange={edit(editor, 'inference_geo')} />
      </FieldGrid>
    </Card>
    <Headers {...editor} />
  </>;
}
