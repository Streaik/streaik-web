import type { AgentEntry } from './agentCatalog.ts';
import type { AgentDefinition } from './agentDefinition.ts';
import { persistentAgentDefinition } from './agentProviderSettings.ts';
import { importPluginZip, pluginPath, writePluginEntries } from './agentPlugins.ts';
import type { AgentPlugin } from './agentPlugins.ts';
import { isPluginArchive, packagePlugin } from './chatHostedPlugins.ts';
import { portableJson } from './portableData.ts';
import { defaultSkillVersion, writeSkillEntries } from './skillBundles.ts';
import type { LocalSkill } from './skillBundles.ts';

function uniqueName(names: Set<string>, name: string) {
  let candidate = name;
  for (let i = 2; names.has(candidate.toLowerCase()); i++) candidate = `${name}-${i}`;
  names.add(candidate.toLowerCase());
  return candidate;
}

export function agentFilename(name: string) {
  const base = name.trim().replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 120).replace(/[. ]+$/, '') || 'agent';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base) ? `_${base}` : base;
}

async function portablePlugin(plugin: AgentPlugin) {
  const manifest = portableJson(plugin.manifest);
  let changed = manifest !== JSON.stringify(plugin.manifest);
  const files = [];
  for (const file of plugin.files) {
    if (file.path === 'mcp.json' || file.path === 'hooks.json') {
      const config = JSON.parse(await file.data.text());
      const safe = portableJson(config);
      if (safe !== JSON.stringify(config)) {
        changed = true;
        files.push({ ...file, data: new Blob([safe]) });
        continue;
      }
    }
    files.push(file);
  }
  return changed ? { ...plugin, files, manifest: JSON.parse(manifest) } : plugin;
}

export async function agentJson(definition: AgentDefinition) {
  const agent = persistentAgentDefinition(definition);
  if (!Array.isArray(agent.tools) || !agent.tools.some(tool => tool?.type === 'plugins')) return portableJson(agent, 2);
  // An imported agent may contain its own MCP configuration inside a base64
  // plugin, independent of the installed library. Leave clean attachments intact.
  const tools = structuredClone(agent.tools);
  for (const tool of tools) {
    if (tool?.type !== 'plugins' || !Array.isArray(tool.plugins)) continue;
    for (const archive of tool.plugins) {
      if (!isPluginArchive(archive)) continue;
      const bytes = Uint8Array.from(atob(archive.data), char => char.charCodeAt(0));
      const original = await importPluginZip(new Blob([bytes]));
      const safe = await portablePlugin(original);
      if (safe !== original || original.diagnostics.some(issue => /^mcp[. ]/i.test(issue))) {
        archive.data = (await packagePlugin(safe)).data;
      }
    }
  }
  return portableJson({ ...agent, tools }, 2);
}

async function archive() {
  const { BlobWriter, ZipWriter } = await import('@zip.js/zip.js');
  return new ZipWriter(new BlobWriter('application/zip'));
}

export async function agentsZip(local: readonly AgentEntry[]) {
  const zip = await archive();
  const { TextReader } = await import('@zip.js/zip.js');
  const names = new Set<string>();
  for (const { definition } of local) {
    const name = uniqueName(names, agentFilename(definition.name));
    await zip.add(`${name}.json`, new TextReader(await agentJson(definition)), { useWebWorkers: false });
  }
  return zip.close();
}

export async function skillsZip(local: readonly LocalSkill[]) {
  const zip = await archive();
  for (const skill of local) {
    const version = defaultSkillVersion(skill);
    await writeSkillEntries(zip, { ...version, metadata: JSON.parse(portableJson(version.metadata)) });
  }
  return zip.close();
}

export async function pluginsZip(installed: readonly AgentPlugin[]) {
  const zip = await archive();
  const names = new Set<string>();
  for (const plugin of installed) {
    const root = uniqueName(names, pluginPath(plugin.manifest.name));
    await writePluginEntries(zip, await portablePlugin(plugin), `${root}/`);
  }
  return zip.close();
}
