import { createContext, useContext, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { buildAgentCatalog, emptyAgentData, readAgentData, removeAgentChange, requireLocalAgent, saveAgentDefinition, serializeAgentData, setRoleAssignment } from './agentCatalog';
import type { AgentData, AgentEntry, AgentKey, AgentRole, AgentsConfig, LocalAgentStore } from './agentCatalog';
import type { AgentDefinition } from './agentDefinition';
import { AgentDraftError } from './agentDraft';

type AgentStore = {
  config: AgentsConfig;
  entries: AgentEntry[];
  data: AgentData;
  notice?: string;
  save: (definition: AgentDefinition, entry?: AgentEntry) => void;
  saveImported: (definitions: readonly AgentDefinition[]) => (string | undefined)[];
  removeChange: (entry: AgentEntry) => void;
  assign: (role: AgentRole, key: AgentKey | null | undefined) => void;
  local: LocalAgentStore;
};

type Snapshot = { key?: string; data: AgentData; readFailed?: boolean; notice?: string };
const AgentsContext = createContext<AgentStore | undefined>(undefined);

function open(key: string | undefined): Snapshot {
  if (!key) return { data: emptyAgentData(), notice: 'Changes are kept only for this session.' };
  try { return { key, data: readAgentData(localStorage.getItem(key)) }; }
  catch {
    return { key, data: emptyAgentData(), readFailed: true,
      notice: 'Could not open saved agents. Changes are kept only for this session.' };
  }
}

export function AgentsProvider({ config, scope, children }: { config?: AgentsConfig; scope?: string; children: ReactNode }) {
  const key = config && scope ? `streaik.agents.v1:${scope}` : undefined;
  const [stored, setStored] = useState(() => open(key));
  const latest = useRef(stored);
  function publish(next: Snapshot) { latest.current = next; setStored(next); }
  let snapshot = stored;
  if (stored.key !== key) {
    // Clear the old profile before rendering its consumers, without remounting the settings dialog.
    snapshot = open(key);
    publish(snapshot);
  }

  function commit(data: AgentData, mode: 'default' | 'tools' | 'import' = 'default') {
    const current = latest.current;
    if (current.key !== key) throw new Error('The active browser profile changed.');
    if (!key || current.readFailed) { publish({ ...current, data }); return; }
    try {
      localStorage.setItem(key, serializeAgentData(data));
      publish({ key, data });
    } catch {
      if (mode === 'tools') throw new AgentDraftError('skills', 'Could not save skills to this browser. For a large embedded copy, try using a link instead.');
      if (mode === 'import') throw new Error('Could not save the agent to this browser.');
      publish({ key, data, notice: 'Could not save agents to this browser. Changes are kept only for this session.' });
    }
  }

  let value: AgentStore | undefined;
  if (config) {
    const { data, notice } = snapshot;
    const entries = buildAgentCatalog(config, data);
    const current = () => {
      if (latest.current.key !== key) throw new Error('The active browser profile changed.');
      const data = latest.current.data;
      return { data, entries: buildAgentCatalog(config, data) };
    };
    value = { config, data, entries, notice,
      save(definition, entry) {
        const { data, entries } = current();
        commit(saveAgentDefinition(data, entries, definition, entry, entry ? undefined : crypto.randomUUID()),
          definition.tools !== entry?.definition.tools ? 'tools' : 'default');
      },
      saveImported(definitions) {
        // Keep each successful file even if another conflicts or exceeds storage quota.
        return definitions.map(definition => {
          try {
            const { data, entries } = current();
            const id = crypto.randomUUID();
            commit(saveAgentDefinition(data, entries, definition, undefined, id), 'import');
            return undefined;
          } catch (error) {
            return error instanceof Error ? error.message : 'Could not save the agent to this browser.';
          }
        });
      },
      removeChange: (entry) => commit(removeAgentChange(current().data, entry)),
      assign: (role, selection) => commit(setRoleAssignment(current().data, role, selection)),
      local: {
        read: () => current().entries,
        create(definition) {
          const { data, entries } = current();
          const id = crypto.randomUUID();
          commit(saveAgentDefinition(data, entries, definition, undefined, id), 'import');
          return `local:${id}`;
        },
        update(agentId, change) {
          const { data, entries } = current();
          const entry = requireLocalAgent(entries, agentId);
          commit(saveAgentDefinition(data, entries, change(entry.definition), entry), 'import');
        },
        remove(agentId) {
          const { data, entries } = current();
          commit(removeAgentChange(data, requireLocalAgent(entries, agentId)), 'import');
        },
      },
    };
  }
  return <AgentsContext.Provider value={value}>{children}</AgentsContext.Provider>;
}

export function useAgents() { return useContext(AgentsContext); }
