import { define, string } from './localToolSpec.ts';
import type { LocalToolSpec, Property, SkillEditorStore } from './localToolSpec.ts';
import { buildSkillMarkdown, defaultSkillVersion, saveSkillVersion, skillRelativePath, validateSkillBundle } from './skillBundles.ts';
import type { LocalSkill, SkillBundle, SkillMetadata } from './skillBundles.ts';

function findSkill(skills: readonly LocalSkill[], key: string) {
  const skill = skills.find(item => item.id === key) ?? skills.find(item => defaultSkillVersion(item).metadata.name === key);
  if (!skill) throw new Error('Local skill not found.');
  return skill;
}

function findVersion(skill: LocalSkill, version: unknown) {
  const selected = version === undefined ? defaultSkillVersion(skill) : skill.versions.find(item => String(item.version) === version);
  if (!selected) throw new Error('Local skill version not found.');
  return selected;
}

function skillSummary(skill: LocalSkill, version = defaultSkillVersion(skill)) {
  const { name, description } = version.metadata;
  return { skillId: skill.id, name, description, origin: 'local', enabled: skill.enabled, isDownloaded: true,
    version: String(version.version), defaultVersion: String(skill.defaultVersion), latestVersion: String(skill.versions.at(-1)?.version ?? version.version) };
}

function changed(skill: LocalSkill, affectedFiles: string[]) {
  return { success: true, ...skillSummary(skill), affectedFiles, diagnostics: [],
    restorationHint: 'Use local_skill_editor_restore_version with skillId and a previous version to restore it.' };
}

function manifest(input: Record<string, unknown>, previous?: SkillBundle): SkillBundle {
  const metadata = { ...previous?.metadata } as SkillMetadata;
  for (const key of ['name', 'description', 'license', 'compatibility'] as const) {
    if (Object.hasOwn(input, key)) metadata[key] = input[key] as string;
  }
  if (Object.hasOwn(input, 'allowedTools')) metadata['allowed-tools'] = input.allowedTools as string;
  return validateSkillBundle({ metadata, instructions: input.instructions as string | undefined ?? previous?.instructions ?? '', files: previous?.files ?? [] });
}

async function edit(store: SkillEditorStore, change: (skills: LocalSkill[]) => { next: LocalSkill[]; result: Record<string, unknown> }) {
  let result!: Record<string, unknown>;
  await store.update(skills => {
    const edited = change(skills);
    result = edited.result;
    return edited.next;
  });
  return result;
}

function editFile(store: SkillEditorStore, id: string, relativePath: unknown, data?: Blob) {
  const path = skillRelativePath(relativePath as string);
  if (path.toLowerCase().split('/').at(-1) === 'skill.md') throw new Error('Use update_manifest to edit SKILL.md.');
  return edit(store, skills => {
    const current = findSkill(skills, id);
    const version = defaultSkillVersion(current);
    const files = version.files.filter(file => file.path !== path);
    if (data) files.push({ path, data });
    else if (files.length === version.files.length) throw new Error('Local skill file not found.');
    const bundle = validateSkillBundle({ metadata: version.metadata, instructions: version.instructions, files });
    const skill = { ...current, versions: current.versions.map(item => item === version ? { ...item, ...bundle } : item) };
    return { next: skills.map(item => item === current ? skill : item), result: changed(skill, [path]) };
  });
}

function editMetadata(store: SkillEditorStore, id: string, key: string, value?: string) {
  return edit(store, skills => {
    const current = findSkill(skills, id);
    const previous = defaultSkillVersion(current);
    const metadata = { ...previous.metadata.metadata, ...(value !== undefined && { [key]: value }) };
    if (value === undefined) {
      if (!Object.hasOwn(metadata, key)) throw new Error('Skill metadata key not found.');
      delete metadata[key];
    }
    const next = saveSkillVersion(skills, { ...previous, metadata: { ...previous.metadata, metadata } }, current.id);
    return { next, result: changed(findSkill(next, current.id), ['SKILL.md']) };
  });
}

function editor(name: string, description: string, properties: Record<string, Property>, required: string[] | undefined,
  run: (input: Record<string, unknown>, store: SkillEditorStore, id: string) => ReturnType<LocalToolSpec['run']>) {
  return define(`local_skill_editor_${name}`, description, properties, required, (input, { skillEditor }) => {
    if (!skillEditor) throw new Error('The local skills library is unavailable.');
    return run(input, skillEditor, input.skillId as string);
  });
}

const skillId = string('Local skill ID or skill name.');
const version = string('Exact local skill version.');
const relativePath = string('Path inside the skill, for example references/REFERENCE.md.');
const metadataKey = string('One manifest metadata key.');
const manifestFields = {
  description: string('What the skill does and when to use it.'),
  instructions: string('Markdown body instructions for SKILL.md.', { minLength: 0, maxLength: 256 * 1024 }),
  license: string('Optional license.', { minLength: 0 }),
  compatibility: string('Optional compatibility requirements.'),
  allowedTools: string('Optional allowed-tools field.', { minLength: 0 }),
} satisfies Record<string, Property>;

export const skillEditorTools = [
  editor('list', 'List browser-local Agent Skills that can be edited.', {}, undefined, (_input, store) => ({
    skills: store.read().map(skill => skillSummary(skill)),
  })),
  editor('inspect', 'Inspect a local Agent Skill manifest, bundled files, versions, and instructions.', { skillId, version }, ['skillId'],
    (input, store, id) => {
      const skill = findSkill(store.read(), id);
      const selected = findVersion(skill, input.version);
      return { ...changed(skill, []), ...skillSummary(skill, selected), versions: skill.versions.map(item => String(item.version)),
        frontmatter: selected.metadata, body: selected.instructions, warnings: [], errors: [], files: [
          { relativePath: 'SKILL.md', mimeType: 'text/markdown', size: new Blob([buildSkillMarkdown(selected)]).size },
          ...selected.files.map(({ path, data }) => ({ relativePath: path, mimeType: data.type, size: data.size })),
        ] };
    }),
  editor('create', 'Create a local Agent Skill with a SKILL.md manifest.', {
    name: string('Skill folder/name. Use lowercase letters, numbers, and hyphens.'), ...manifestFields,
  }, ['name', 'description'], (input, store) => edit(store, skills => {
    const next = saveSkillVersion(skills, manifest(input));
    // Creating a package does not add it to the user's enabled skills.
    const skill = { ...next.at(-1)!, enabled: false };
    return { next: [...skills, skill], result: changed(skill, ['SKILL.md']) };
  })),
  editor('update_manifest', 'Update local SKILL.md in a new version, keeping earlier versions available.', { skillId, ...manifestFields }, ['skillId'],
    (input, store, id) => edit(store, skills => {
      const skill = findSkill(skills, id);
      const next = saveSkillVersion(skills, manifest(input, defaultSkillVersion(skill)), skill.id);
      return { next, result: changed(findSkill(next, skill.id), ['SKILL.md']) };
    })),
  editor('set_metadata', 'Set one key in the local skill manifest metadata, creating a new version.', {
    skillId, key: metadataKey, value: string('Text value of the metadata entry.', { minLength: 0 }),
  }, ['skillId', 'key', 'value'], (input, store, id) => editMetadata(store, id, (input.key as string).trim(), input.value as string)),
  editor('remove_metadata', 'Remove one key from the local skill manifest metadata, creating a new version.', { skillId, key: metadataKey },
    ['skillId', 'key'], (input, store, id) => editMetadata(store, id, (input.key as string).trim())),
  editor('upsert_file', 'Create or update a UTF-8 text file in the current local skill version. Use update_manifest for SKILL.md.', {
    skillId, relativePath, content: string('UTF-8 text content to write.', { minLength: 0, maxLength: 16 * 1024 * 1024 }),
    mimeType: string('Optional MIME type; defaults to text/plain.'),
  }, ['skillId', 'relativePath', 'content'], (input, store, id) =>
    editFile(store, id, input.relativePath, new Blob([input.content as string], { type: input.mimeType as string | undefined ?? 'text/plain' }))),
  editor('import_local_file', 'Copy an existing file from the local file library into a local skill without conversion.', {
    skillId, localFileName: string('Exact name in the local file library.'), relativePath,
  }, ['skillId', 'localFileName', 'relativePath'], async (input, store, id) =>
    editFile(store, id, input.relativePath, await store.readFile(input.localFileName as string))),
  editor('delete_file', 'Delete a file from the current local skill version. SKILL.md cannot be deleted.', { skillId, relativePath }, ['skillId', 'relativePath'],
    (input, store, id) => editFile(store, id, input.relativePath)),
  editor('restore_version', 'Copy a previous local skill version into a new default version.', { skillId, version }, ['skillId', 'version'],
    (input, store, id) => edit(store, skills => {
      const skill = findSkill(skills, id);
      const next = saveSkillVersion(skills, findVersion(skill, input.version), skill.id);
      return { next, result: changed(findSkill(next, skill.id), ['SKILL.md']) };
    })),
  editor('delete_skill', 'Delete an entire local skill and all its local versions.', { skillId }, ['skillId'],
    (_input, store, id) => edit(store, skills => {
      const skill = findSkill(skills, id);
      return { next: skills.filter(item => item !== skill), result: { success: true, deletedSkillId: skill.id } };
    })),
];
