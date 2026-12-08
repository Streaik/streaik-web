import type { Gateway, RemoteSkill } from '@streaik/gateway';
import { searchCatalog } from './catalogLookup.ts';
import { tokenize } from './searchTokenizer.ts';
import { defaultSkillVersion, importSkillZip } from './skillBundles.ts';
import type { LocalSkill, SkillBundle } from './skillBundles.ts';
import { decideMatches, searchText, takeMatches } from './searchSelection.ts';
import type { SearchAgent } from './searchSelection.ts';
import { skillDiscoveryRoleId } from './textAppAgents.ts';

export async function readSkillCatalog(list: Gateway['listSkills'], initial: readonly RemoteSkill[], cursor: string | undefined,
  loaded: boolean, signal: AbortSignal) {
  const skills = new Map(initial.map(skill => [skill.id, skill]));
  const seen = new Set<string | undefined>();
  let after = cursor;
  let incomplete = false;
  while ((!loaded || after) && !seen.has(after) && seen.size < 12 && skills.size < 512) {
    seen.add(after);
    try {
      const page = await list({ limit: 50, after }, signal);
      for (const skill of page.data) skills.set(skill.id, skill);
      after = page.has_more ? page.last_id : undefined;
      if (page.has_more && !after) incomplete = true;
      loaded = true;
    } catch {
      signal.throwIfAborted();
      incomplete = true;
      break;
    }
  }
  signal.throwIfAborted();
  return { skills: [...skills.values()].slice(0, 512), incomplete: incomplete || !!after || skills.size > 512 };
}

type Source = {
  readCatalog: (signal: AbortSignal) => ReturnType<typeof readSkillCatalog>;
  download: (id: string, signal: AbortSignal, version?: string) => Promise<Blob>;
};
type Entry = {
  id: string; name: string; description: string; origin: 'local' | 'remote'; version?: string;
  defaultVersion?: string; latestVersion?: string; load: (signal: AbortSignal) => SkillBundle | Promise<SkillBundle>;
};
const project = ({ id, name, description, origin, version, latestVersion }: Entry) =>
  ({ title: name, text: `${id}\n${description}\n${origin} ${version ?? ''} ${latestVersion ?? ''}` });

async function rankSkills(entries: Entry[], keywords: string[], signal: AbortSignal) {
  // Unlike transcript search, skill discovery should return useful partial matches.
  const ranked = new Map<Entry, { coverage: number; relevance: number }>();
  for (const hits of await Promise.all(keywords.map(word => searchCatalog(entries, project, word, signal)))) {
    hits.forEach((entry, index) => {
      const score = ranked.get(entry) ?? { coverage: 0, relevance: 0 };
      score.coverage++;
      score.relevance += 1 / (index + 1);
      ranked.set(entry, score);
    });
  }
  return [...ranked].sort(([, a], [, b]) => b.coverage - a.coverage || b.relevance - a.relevance).map(([entry]) => entry);
}

export function createSkillDiscovery(skills: readonly LocalSkill[], remote?: Source, agent?: SearchAgent, readOnly = false) {
  const local: Entry[] = skills.map(skill => {
    const { metadata: { name, description }, version } = defaultSkillVersion(skill);
    return { id: skill.id, name, description, origin: 'local', version: String(version), defaultVersion: String(version),
      latestVersion: String(skill.versions.at(-1)?.version ?? version), load: () => defaultSkillVersion(skill) };
  });
  let catalog: Promise<{ entries: Entry[]; incomplete: boolean }> | undefined;
  const active = new Map<string, SkillBundle>();
  const calls = new Set<string>();
  let activationAttempts = 0;
  const read = (signal: AbortSignal) => catalog ??= (async () => {
    const result = remote && await remote.readCatalog(signal);
    const entries = result?.skills.map((skill): Entry => ({
      id: skill.id, name: skill.name, description: skill.description, origin: 'remote', version: skill.default_version ?? undefined,
      defaultVersion: skill.default_version ?? undefined, latestVersion: skill.latest_version ?? undefined,
      load: async signal => importSkillZip(await remote!.download(skill.id, signal, skill.default_version ?? undefined)),
    }));
    const unique = [...new Map([...local, ...(entries ?? [])].map(entry => [entry.id, entry])).values()];
    return { entries: unique.slice(0, 512), incomplete: result?.incomplete || unique.length > 512 };
  })();

  return {
    calls,
    async search(query: string, limit: number, signal: AbortSignal) {
      const { entries, incomplete } = await read(signal);
      const keywords = [...new Set(tokenize(query))].slice(0, 16);
      let matches = entries;
      if (query && entries.length && agent) {
        const candidates = entries.map(({ id, name, description }) => ({ key: id, name: name.slice(0, 160), description: description.slice(0, 300), group: 'skill' }));
        const selection = 'decision' in agent
          ? (await decideMatches(agent.decision, query, candidates, signal)).map(item => item.key)
          : (await searchText(skillDiscoveryRoleId, agent, { goal: query, catalog: candidates.slice(0, 128) }, signal))?.selectedSkillIds;
        matches = takeMatches(entries, entry => entry.id, selection, limit);
      } else if (keywords.length) matches = await rankSkills(entries, keywords, signal);
      signal.throwIfAborted();
      const skills = matches.slice(0, limit).map(({ id, name, description, defaultVersion, origin }) =>
        ({ skill_id: id, name: name.slice(0, 160), description: description.slice(0, 512), default_version: defaultVersion, origin }));
      return { skills, incomplete };
    },
    async resolve(id: string, activate: boolean, signal: AbortSignal) {
      if (readOnly) throw new Error('Catalog skill activation and file reads are disabled in read-only mode.');
      const existing = active.get(id);
      if (existing) return existing;
      const entry = local.find(skill => skill.id === id) ?? (await read(signal)).entries.find(skill => skill.id === id);
      if (!entry) return;
      if (!activate) throw new Error(`Call activate_discovered_skill with skill_id "${id.slice(0, 256)}" in this turn before reading its resources.`);
      if (activationAttempts >= 16) throw new Error('The skill activation limit for this turn was reached.');
      activationAttempts++;
      const bundle = await entry.load(signal);
      signal.throwIfAborted();
      active.set(id, bundle);
      return bundle;
    },
  };
}

export type TurnSkillDiscovery = ReturnType<typeof createSkillDiscovery>;
