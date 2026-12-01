import { Select } from '@streaik/themes';
import type { AgentParticipant, AgentWorkflowPreference } from './agentWorkflows';
import { useAppTranslation } from './i18n';

const workflows = [
  ['none', 'None', 'With multiple agents selected, Decisions chooses one in the browser when a favorite-agent router is configured.'],
  ['sequential', 'Sequential', 'Agents run one after another in selection order.'],
  ['concurrent', 'Concurrent', 'Agents run in parallel.'],
  ['handoff', 'Handoff', 'The first agent can hand off to the next agent in order.'],
  ['groupchat', 'Group Chat', 'Agents take turns in a shared conversation.'],
  ['magentic', 'Magentic', 'A manager coordinates the other selected agents.'],
  ['decisions', 'Decisions', 'The agent backend chooses and runs one of the selected agents.'],
] as const satisfies readonly (readonly [AgentWorkflowPreference, string, string])[];

export type AgentWorkflowSettings = {
  value: AgentWorkflowPreference; onChange: (value: AgentWorkflowPreference) => void;
  agents: readonly AgentParticipant[]; lead?: string; onLead: (key: string) => void; issue?: string;
};

export function AgentWorkflowCard({ value, onChange, agents, lead, onLead, issue, disabled }: AgentWorkflowSettings & { disabled: boolean }) {
  const { t } = useAppTranslation();
  const selected = workflows.find(([type]) => type === value) ?? workflows[0];
  const ordered = value === 'magentic' || value === 'handoff';
  const first = agents.find(({ key }) => key === lead) ?? agents[0];
  return <section className="chat-tool-card">
    <h3>{t('Agent orchestration')}</h3>
    <Select label={t('Workflow')} value={value} options={workflows.map(([value, label]) => ({ value, label: t(label) }))}
      disabled={disabled} onValueChange={key => {
        const option = workflows.find(([value]) => value === key);
        if (option) onChange(option[0]);
      }} />
    <p>{t(selected[2])}</p>
    {ordered && agents.length > 1 && <Select label={t(value === 'magentic' ? 'Manager agent' : 'Starting agent')} value={first?.key ?? ''}
      options={agents.map(({ key, name }) => ({ value: key, label: name }))} disabled={disabled} onValueChange={onLead} />}
    {value === 'handoff' && first && agents.length > 1 &&
      <p>{[first, ...agents.filter(agent => agent !== first)].map(({ name }) => name).join(' → ')}</p>}
    {issue && <p role="status">{t(issue)}</p>}
  </section>;
}
