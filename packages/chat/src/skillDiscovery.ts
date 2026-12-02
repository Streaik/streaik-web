import type { Gateway, RemoteSkill } from '@streaik/gateway';
import { searchCatalog } from './catalogLookup.ts';
import { tokenize } from './searchTokenizer.ts';
import { defaultSkillVersion, importSkillZip } from './skillBundles.ts';
import type { LocalSkill, SkillBundle } from './skillBundles.ts';

export async function readSkillCatalog(list: Gateway['listSkills'], initial: readonly RemoteSkill[], cursor: string | undefined,
  loaded: boolean, signal: AbortSignal) {
  const skills = new Map(initial.map(skill => [skill.id, skill]));
  const seen = new Set<string | undefined>();
  let after = cursor;
  let incomplete = false;
  while ((!loaded || after) && !seen.has(after)) {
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
  return { skills: [...skills.values()], incomplete: incomplete || !!after };
}

type Source = {
  readCatalog: (signal: AbortSignal) => ReturnType<typeof readSkillCatalog>;
  download: (id: string, signal: AbortSignal) => Promise<Blob>;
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

export function createSkillDiscovery(skills: readonly LocalSkill[], remote?: Source) {
  const local: Entry[] = skills.map(skill => {
    const { metadata: { name, description }, version } = defaultSkillVersion(skill);
    return { id: skill.id, name, description, origin: 'local', version: String(version), defaultVersion: String(version),
      latestVersion: String(skill.versions.at(-1)?.version ?? version), load: () => defaultSkillVersion(skill) };
  });
  let catalog: Promise<{ entries: Entry[]; incomplete: boolean }> | undefined;
  const active = new Map<string, SkillBundle>();
  const calls = new Set<string>();
  const read = (signal: AbortSignal) => catalog ??= (async () => {
    const result = remote && await remote.readCatalog(signal);
    const entries = result?.skills.map((skill): Entry => ({
      id: skill.id, name: skill.name, description: skill.description, origin: 'remote', version: skill.default_version ?? undefined,
      defaultVersion: skill.default_version ?? undefined, latestVersion: skill.latest_version ?? undefined,
      load: async signal => importSkillZip(await remote!.download(skill.id, signal)),
    }));
    return { entries: [...local, ...entries ?? []], incomplete: result?.incomplete ?? false };
  })();

  return {
    calls,
    async search(query: string, limit: number, signal: AbortSignal) {
      const { entries, incomplete } = await read(signal);
      const keywords = [...new Set(tokenize(query))].slice(0, 16);
      const matches = keywords.length ? await rankSkills(entries, keywords, signal) : entries;
      signal.throwIfAborted();
      const skills = matches.slice(0, limit).map(({ load: _load, ...entry }) => ({ ...entry, skill_id: entry.id, isDownloaded: entry.origin === 'local' }));
      return { skillSearch: { query, keywords, totalMatches: matches.length, returned: skills.length, skills, ...(incomplete && { incomplete: true }) } };
    },
    async resolve(id: string, activate: boolean, signal: AbortSignal) {
      const existing = active.get(id);
      if (existing) return existing;
      const entry = local.find(skill => skill.id === id) ?? (await read(signal)).entries.find(skill => skill.id === id);
      if (!entry) return;
      if (!activate) throw new Error(`Call activate_skill with skill_id "${id.slice(0, 256)}" in this turn before reading its resources.`);
      const bundle = await entry.load(signal);
      signal.throwIfAborted();
      active.set(id, bundle);
      return bundle;
    },
  };
}

export type TurnSkillDiscovery = ReturnType<typeof createSkillDiscovery>;
