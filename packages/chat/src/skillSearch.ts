import type { RemoteSkill } from '@streaik/gateway';
import { defaultSkillVersion } from './skillBundles';
import type { LocalSkill } from './skillBundles';

export function localSkillSearchDocument(skill: LocalSkill) {
  const { name, description } = defaultSkillVersion(skill).metadata;
  return { title: name, text: description };
}

export function remoteSkillSearchDocument({ name, description, id }: RemoteSkill) {
  return { title: name, text: `${description}\n${id}` };
}
