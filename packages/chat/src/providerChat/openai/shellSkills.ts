import type { RemoteSkill } from '@streaik/gateway';
import { inlineSkillBundle, isCentralSkillId } from '../../agentSkills.ts';
import { defaultSkillVersion, importSkillZip } from '../../skillBundles.ts';
import type { LocalSkill, SkillBundle } from '../../skillBundles.ts';
import type { NativeValue } from '../settings.ts';
import { object } from './options.ts';

export type DownloadShellSkill = (id: string, signal?: AbortSignal) => Promise<Blob>;
type ShellSkillOption = { id: string; name: string; description: string } & (
  { referenceId: string } | { bundle: SkillBundle } | { remote: true });

const inlineKey = (name: NativeValue | undefined, description: NativeValue | undefined) =>
  `inline:${JSON.stringify([name, description])}`;

export function shellSkillKey(value: NativeValue) {
  const skill = object(value);
  if (skill.type === 'inline') return inlineKey(skill.name, skill.description);
  if (skill.type === 'skill_reference' && typeof skill.skill_id === 'string') return `reference:${skill.skill_id}`;
}

export const shellSkillOptionKey = (option: ShellSkillOption) => 'referenceId' in option
  ? `reference:${option.referenceId}` : inlineKey(option.name, option.description);

export function shellSkillOptions(local: readonly LocalSkill[], remote: readonly RemoteSkill[]): ShellSkillOption[] {
  const options: ShellSkillOption[] = local.map(skill => {
    const bundle = defaultSkillVersion(skill);
    return { id: `local:${skill.id}`, name: bundle.metadata.name, description: bundle.metadata.description, bundle };
  });
  for (const { id, name, description } of remote) {
    if (!isCentralSkillId(id)) continue;
    options.push(id.startsWith('openai/') ? { id, name, description, referenceId: id.slice('openai/'.length) }
      : { id, name, description, remote: true });
  }
  return options.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function prepareShellSkill(option: ShellSkillOption, download: DownloadShellSkill, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if ('referenceId' in option) return { type: 'skill_reference', skill_id: option.referenceId } as const;
  const bundle = 'bundle' in option ? option.bundle : await importSkillZip(await download(option.id, signal));
  signal?.throwIfAborted();
  return inlineSkillBundle(bundle);
}
