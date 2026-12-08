import type { HostedInlineSkill, HostedSkill, HostedSkillReference, RemoteSkill } from '@streaik/gateway';
import type { JsonValue } from './agentDefinition.ts';
import { agentSkillEntries, downloadAgentSkill, inlineAgentSkillZip, inlineSkillBundle, isAgentSkillReference, isCentralSkillId, isInlineAgentSkill } from './agentSkills.ts';
import type { CentralSkillGateway, InlineAgentSkill } from './agentSkills.ts';
import { defaultSkillVersion } from './skillBundles.ts';
import type { LocalSkill } from './skillBundles.ts';
import type { SkillArchive } from './skillTools.ts';

const inlineIds = new WeakMap<InlineAgentSkill, string>();

function inlineId(skill: InlineAgentSkill) {
  let id = inlineIds.get(skill);
  // Never replay instructions from a different snapshot, even if its name is the same.
  if (!id) { id = `agent-skill:${crypto.randomUUID()}`; inlineIds.set(skill, id); }
  return id;
}

export function browserChatSkills({ mode, skills, local, catalog, selectedIds, gateway, hostedPreferences = false }: {
  mode: 'gateway' | 'direct' | 'agents'; skills?: JsonValue; local: readonly LocalSkill[];
  catalog: readonly RemoteSkill[]; selectedIds: readonly string[]; gateway?: CentralSkillGateway; hostedPreferences?: boolean;
}) {
  const archives = new Map<string, SkillArchive>();
  const linkedIds = new Set<string>();
  const remote = new Map(catalog.map(item => [item.id, item]));
  if (mode !== 'agents') for (const skill of agentSkillEntries(skills)) {
    if (isInlineAgentSkill(skill)) {
      const id = inlineId(skill);
      archives.set(id, { id, name: skill.name, description: skill.description, load: () => inlineAgentSkillZip(skill) });
    } else if (gateway && isAgentSkillReference(skill) && isCentralSkillId(skill.skill_id)) {
      const item = remote.get(skill.skill_id);
      const id = `agent-link:${JSON.stringify([skill.skill_id, skill.version ?? ''])}`;
      linkedIds.add(skill.skill_id);
      // A versioned link may still be downloadable when the provider no longer lists it.
      archives.set(id, { id, name: item?.name ?? skill.skill_id, description: item?.description ?? '',
        load: signal => downloadAgentSkill(gateway, skill.skill_id, skill.version, item, signal) });
    }
  }
  const preferenceSkills = mode === 'gateway' && gateway ? catalog.filter(item => selectedIds.includes(item.id) && !linkedIds.has(item.id)) : [];
  if (gateway && !hostedPreferences) for (const item of preferenceSkills) {
    archives.set(item.id, { id: item.id, name: item.name, description: item.description, load: signal => gateway.downloadSkill(item.id, undefined, signal) });
  }
  return { local: mode === 'gateway' && !hostedPreferences ? local : [], archives: [...archives.values()], preferenceSkills,
    missingCatalog: !!gateway && (mode === 'gateway' && selectedIds.some(id => !remote.has(id)) || [...linkedIds].some(id => !remote.has(id))) };
}

export type HostedSkillPreview = HostedSkillReference | (Omit<HostedInlineSkill, 'source'> & {
  source: Omit<HostedInlineSkill['source'], 'data'>;
});

export function hostedChatSkills(local: readonly LocalSkill[], remote: readonly RemoteSkill[], attached?: JsonValue) {
  const bundles = local.filter(skill => skill.enabled).map(defaultSkillVersion);
  const embedded: HostedInlineSkill[] = [];
  const references = new Map<string, HostedSkillReference>();
  for (const skill of agentSkillEntries(attached)) {
    if (isInlineAgentSkill(skill)) embedded.push({ type: 'inline', name: skill.name, description: skill.description,
      source: { type: 'base64', media_type: 'application/zip', data: skill.source.data } });
    else if (isAgentSkillReference(skill) && isCentralSkillId(skill.skill_id)) {
      const { skill_id, version } = skill;
      references.set(skill_id, { type: 'skill_reference', skill_id, ...(version && { version }) });
    }
  }
  for (const { id } of remote) if (isCentralSkillId(id) && !references.has(id)) references.set(id, { type: 'skill_reference', skill_id: id });
  if (!bundles.length && !embedded.length && !references.size) return;
  // The dialog only needs metadata. Don't read or encode the ZIP until the turn is sent.
  const preview: HostedSkillPreview[] = bundles.map(({ metadata: { name, description } }) => ({
    type: 'inline', name, description, source: { type: 'base64', media_type: 'application/zip' },
  }));
  preview.push(...embedded.map(({ name, description }): HostedSkillPreview => ({ type: 'inline', name, description,
    source: { type: 'base64', media_type: 'application/zip' } })), ...references.values());
  let prepared: Promise<readonly HostedSkill[]> | undefined;
  // A continuation uses the same skill versions and does not repackage the ZIPs.
  const load = () => prepared ??= (async (): Promise<readonly HostedSkill[]> => {
    const skills: HostedSkill[] = [];
    for (const bundle of bundles) skills.push(await inlineSkillBundle(bundle));
    return [...skills, ...embedded, ...references.values()];
  })();
  return { load, preview };
}
