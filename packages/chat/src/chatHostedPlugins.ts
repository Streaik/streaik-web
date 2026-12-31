import type { HostedPlugin } from '@streaik/gateway';
import { isObject } from './agentDefinition.ts';
import { exportPluginZip } from './agentPlugins.ts';
import type { AgentPlugin, InstalledPlugin } from './agentPlugins.ts';

const maxArchiveBytes = 32 * 1024 * 1024;
const maxTotalBytes = 50 * 1024 * 1024;
export const noPluginArchives: readonly HostedPlugin[] = [];

export function pluginExecutionForRoute(preference: 'client' | 'hosted' | undefined, mode: 'gateway' | 'direct') {
  return mode === 'gateway' && preference === 'hosted' ? 'hosted' : 'client';
}

export function isPluginArchive(value: unknown): value is HostedPlugin {
  return isObject(value) && value.type === 'base64' && value.media_type === 'application/zip' && typeof value.data === 'string'
    && value.data.length > 0 && value.data.length <= Math.ceil(maxArchiveBytes / 3) * 4;
}

export function agentPluginArchives(tools: unknown, gateway: boolean, preference: 'client' | 'hosted') {
  const client: HostedPlugin[] = [], hosted: HostedPlugin[] = [];
  if (Array.isArray(tools)) for (const tool of tools) {
    if (!isObject(tool) || tool.type !== 'plugins' || !Array.isArray(tool.plugins)
      || Array.isArray(tool.allowed_callers) && !tool.allowed_callers.includes('direct')) continue;
    const destination = gateway && (tool.execution === 'server' || tool.execution !== 'client' && preference === 'hosted') ? hosted : client;
    for (const archive of tool.plugins) if (isPluginArchive(archive) && destination.length < 32) destination.push(archive);
  }
  return { client: client.length ? client : noPluginArchives, hosted: hosted.length ? hosted : noPluginArchives };
}

const packaged = new WeakMap<AgentPlugin, Promise<HostedPlugin>>();
export function packagePlugin(plugin: AgentPlugin) {
  const previous = packaged.get(plugin);
  if (previous) return previous;
  const result = exportPluginZip(plugin, new Date(2000, 0, 1)).then(async blob => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
    return { type: 'base64' as const, media_type: 'application/zip' as const, data: btoa(chunks.join('')) };
  }).catch(error => { packaged.delete(plugin); throw error; });
  packaged.set(plugin, result);
  return result;
}

const archiveBytes = ({ data }: HostedPlugin) => Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);

export async function attachPluginArchive(plugin: InstalledPlugin, existing: readonly HostedPlugin[]) {
  if (existing.length >= 32) throw new Error('An agent supports at most 32 attached plugins.');
  const archive = await packagePlugin(plugin);
  if (archiveBytes(archive) > maxArchiveBytes) throw new Error('A plugin archive cannot exceed 32 MiB.');
  if (archiveBytes(archive) + existing.reduce((bytes, item) => bytes + archiveBytes(item), 0) > maxTotalBytes)
    throw new Error('Plugin archives exceed the 50 MiB total limit.');
  return archive;
}

export type HostedPluginPreview = { name?: string; version?: string; skills?: number; mcpServers?: number; type: 'base64'; media_type: 'application/zip' };

export function hostedPluginSelection(installed: readonly InstalledPlugin[], embedded: readonly HostedPlugin[]) {
  if (!installed.length && !embedded.length) return undefined;
  const preview: HostedPluginPreview[] = [
    ...installed.map(({ manifest, skills, servers }) => ({ name: manifest.name, version: manifest.version, skills: skills.length,
      mcpServers: servers.length, type: 'base64' as const, media_type: 'application/zip' as const })),
    ...embedded.map(() => ({ type: 'base64' as const, media_type: 'application/zip' as const })),
  ];
  async function load() {
    if (preview.length > 32) throw new Error('A turn supports at most 32 hosted plugins.');
    const plugins = [...embedded];
    let bytes = embedded.reduce((size, archive) => size + archiveBytes(archive), 0);
    if (bytes > maxTotalBytes) throw new Error('Hosted plugins exceed the 50 MiB total archive limit.');
    for (const plugin of installed) {
      const archive = await packagePlugin(plugin);
      bytes += archiveBytes(archive);
      if (bytes > maxTotalBytes) throw new Error('Hosted plugins exceed the 50 MiB total archive limit.');
      plugins.push(archive);
    }
    // Only the hash, not the configuration or archive data, may be persisted on approval parts.
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(plugins))));
    return { plugins, binding: Array.from(hash, value => value.toString(16).padStart(2, '0')).join('') };
  }
  let payload: ReturnType<typeof load> | undefined;
  return { preview, load: () => payload ??= load().catch(error => { payload = undefined; throw error; }) };
}
