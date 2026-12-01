import { Select } from '@streaik/themes';
import type { AgentParticipant, AgentWorkflowPreference } from './agentWorkflows';
import { useAppTranslation } from './i18n';

const workflows = [
  ['none', 'None'],
  ['sequential', 'Sequential'],
  ['concurrent', 'Concurrent'],
  ['handoff', 'Handoff'],
  ['groupchat', 'Group Chat'],
  ['magentic', 'Magentic'],
  ['decisions', 'Decisions'],
] as const satisfies readonly (readonly [AgentWorkflowPreference, string])[];

export type AgentWorkflowSettings = {
  value: AgentWorkflowPreference; onChange: (value: AgentWorkflowPreference) => void;
  agents: readonly AgentParticipant[]; lead?: string; onLead: (key: string) => void; issue?: string;
};

export function AgentWorkflowCard({ value, onChange, agents, lead, onLead, issue, disabled }: AgentWorkflowSettings & { disabled: boolean }) {
  const { t } = useAppTranslation();
  const ordered = value === 'magentic' || value === 'handoff';
  const first = agents.find(({ key }) => key === lead) ?? agents[0];
  return <section className="chat-tool-card">
    <h3>{t('Orchestration')}</h3>
    <Select label={t('Workflow')} value={value} options={workflows.map(([value, label]) => ({ value, label: t(label) }))}
      disabled={disabled} onValueChange={key => {
        const option = workflows.find(([value]) => value === key);
        if (option) onChange(option[0]);
      }} />
    {ordered && agents.length > 1 && <Select label={t(value === 'magentic' ? 'Manager agent' : 'Starting agent')} value={first?.key ?? ''}
      options={agents.map(({ key, name }) => ({ value: key, label: name }))} disabled={disabled} onValueChange={onLead} />}
    {issue && <p role="status">{t(issue)}</p>}
  </section>;
}
