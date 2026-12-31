import { buildSkillMarkdown, parseSkillMarkdown, validateSkillBundle } from './skillBundles.ts';
import type { LocalSkill, SkillBundle, SkillFile } from './skillBundles.ts';

const legacySchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
export const pluginSchema = 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json';
type ManifestSchema = typeof legacySchema | typeof pluginSchema;
export const mcpSchemaFor = (schema: ManifestSchema) => schema.replace('/plugin.schema.json', '/mcp.schema.json');
export const pluginMcpSchema = mcpSchemaFor(pluginSchema);
export const pluginIconPath = 'assets/icon.png';
export const pluginByteLimit = 32 * 1024 * 1024;
const jsonLimit = 256 * 1024;
const entryLimit = 2048;

export type PluginManifest = {
  $schema: ManifestSchema; name: string; description?: string; version?: string;
  displayName?: string; privacyPolicyUrl?: string; termsOfServiceUrl?: string;
  author?: { name?: string; email?: string; url?: string }; homepage?: string; repository?: string;
  license?: string; keywords?: string[]; extensions?: Record<string, unknown>;
};
type Extensions = Record<string, Record<string, unknown>>;
export type PluginRemote = { type: 'streamable-http' | 'sse'; url: string; headers?: Record<string, string>; extensions?: Extensions };
export type PluginStdio = { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; cwd?: string; extensions?: Extensions };
export type PluginServer = PluginRemote | PluginStdio;
type PackageFiles = { files: SkillFile[]; directories: string[] };
export type AgentPlugin = PackageFiles & { manifest: PluginManifest; skills: SkillBundle[];
  servers: [name: string, server: PluginServer][]; diagnostics: string[] };
export type InstalledPlugin = AgentPlugin & { id: string; revision: string };

export const pluginTitle = (manifest: PluginManifest) => manifest.displayName?.trim() || manifest.name;

export function matchesPlugin({ manifest, skills, servers }: AgentPlugin, query: string) {
  const text = [manifest.name, manifest.displayName, manifest.description, manifest.version, manifest.author?.name, ...(manifest.keywords ?? []),
    ...skills.map(skill => skill.metadata.name), ...servers.map(([name]) => name)].join(' ').toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(word => text.includes(word));
}

export function embeddedPluginSkills(plugins: readonly InstalledPlugin[]): LocalSkill[] {
  return plugins.flatMap(plugin => plugin.skills.map(skill => ({ id: `plugin:${plugin.id}/${skill.metadata.name}`, enabled: true,
    defaultVersion: 1, versions: [{ ...skill, version: 1, createdAt: 0 }] })));
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const stringMap = (value: unknown): value is Record<string, string> => object(value) && Object.values(value).every(item => typeof item === 'string');
const only = (value: Record<string, unknown>, fields: string[]) => Object.keys(value).every(key => fields.includes(key));

function validExtensions(value: unknown): value is Extensions {
  return object(value) && Object.entries(value).every(([key, data]) =>
    key.includes('.') && key.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)) && object(data));
}

export function parsePluginManifest(value: unknown, diagnostics: string[]): PluginManifest {
  if (!object(value)) throw new Error('plugin.json must contain an object.');
  if (value.$schema !== pluginSchema && value.$schema !== legacySchema) throw new Error('plugin.json must declare the Agent Plugins 1.0.0 or 1.1.0 schema.');
  const { name } = value;
  if (typeof name !== 'string' || name.length > 64 || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name) || /--|\.\./.test(name)) {
    throw new Error('Use a plugin name of 1–64 lowercase letters, numbers, hyphens, or periods, starting and ending with a letter or number. Do not repeat hyphens or periods.');
  }
  const manifest: PluginManifest = { $schema: value.$schema, name };
  const added = value.$schema === pluginSchema ? ['displayName', 'privacyPolicyUrl', 'termsOfServiceUrl'] as const : [] as const;
  for (const key of ['description', 'version', 'homepage', 'repository', 'license', ...added] as const) {
    if (!Object.hasOwn(value, key)) continue;
    const field = value[key];
    if (typeof field !== 'string') throw new Error(`plugin.json: ${key} must be text.`);
    manifest[key] = field;
  }
  if (Object.hasOwn(value, 'author')) {
    if (!stringMap(value.author) || !only(value.author, ['name', 'email', 'url'])) throw new Error('plugin.json: invalid author object.');
    manifest.author = value.author;
  }
  if (Object.hasOwn(value, 'keywords')) {
    if (!strings(value.keywords)) throw new Error('plugin.json: keywords must be a list of strings.');
    manifest.keywords = value.keywords;
  }
  if (Object.hasOwn(value, 'extensions')) {
    if (value.$schema === pluginSchema && !validExtensions(value.extensions)) throw new Error('plugin.json: extensions must map namespaces to objects.');
    if (object(value.extensions)) manifest.extensions = value.extensions;
    else diagnostics.push('plugin.json: ignored non-object extensions.');
  }
  for (const key of Object.keys(value)) if (key !== 'extensions' && !Object.hasOwn(manifest, key)) {
    diagnostics.push(`plugin.json: ignored unknown field ${key}.`);
  }
  return manifest;
}

export function pluginRemoteUrl(raw: string): string | undefined {
  if (!/^https?:\/\/[^/?#]+/i.test(raw) || /\s|#|\\/.test(raw) || raw.split('/')[2]?.includes('@')) return;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return;
    if (url.protocol === 'https:') return url.href;
    const authority = raw.slice(7).split(/[/?]/, 1)[0];
    const host = authority.startsWith('[') ? authority.slice(0, authority.indexOf(']') + 1) : authority.split(':', 1)[0];
    if (url.protocol === 'http:' && (host.toLowerCase() === 'localhost' || host.startsWith('[') && url.hostname === '[::1]' ||
      /^127(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host) && url.hostname === host)) return url.href;
  } catch { /* Invalid endpoint. */ }
}

// Keep package-supplied credentials out of the portable configuration and out of requests.
const secretName = /(?:^|[-_])(?:authorization|cookie|credentials?|password|secret|token|api[-_]?key)(?:$|[-_])/i;
function sensitiveServer(value: Record<string, unknown>) {
  if (object(value.headers) && Object.keys(value.headers).some(key => secretName.test(key) || /^(?:set-cookie|proxy-authorization)$/i.test(key))) return true;
  if (object(value.env) && Object.keys(value.env).some(key => secretName.test(key))) return true;
  if (typeof value.url === 'string') try {
    const url = new URL(value.url);
    if (url.username || url.password || [...url.searchParams.keys()].some(key => secretName.test(key))) return true;
  } catch { /* Report invalid URLs during validation. */ }
  return false;
}

function containedRelative(path: string) {
  if (!path.startsWith('./') || /[\\:\x00-\x1f\x7f]/.test(path)) return false;
  let depth = 0;
  for (const part of path.slice(2).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (--depth < 0) return false; }
    else depth++;
  }
  return true;
}

function validCommand(command: unknown) {
  return typeof command === 'string' && (command.startsWith('./') ? command.length > 2 && containedRelative(command)
    : /^[^\s/\\:\x00-\x1f\x7f]+$/.test(command) && !/^\.{1,2}$/.test(command));
}

// Diagnostic only. The original attachment is retained even when a handler is invalid.
function inspectHooks(value: unknown, diagnostics: string[]) {
  if (!object(value) || !only(value, ['$schema', 'hooks']) || !object(value.hooks) ||
    value.$schema !== 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json') throw new Error('hooks.json: invalid configuration or schema mismatch.');
  for (const [event, handlers] of Object.entries(value.hooks)) {
    if (!['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'].includes(event) || !Array.isArray(handlers) || !handlers.length) {
      diagnostics.push(`hooks.json: invalid event ${event}.`);
      continue;
    }
    handlers.forEach((handler, index) => {
      if (!object(handler) || !only(handler, ['command', 'args', 'extensions']) || !validCommand(handler.command) ||
        'args' in handler && !strings(handler.args) || 'extensions' in handler && !validExtensions(handler.extensions))
        diagnostics.push(`hooks.json: invalid handler ${event}[${index}].`);
    });
  }
}

export function validatePluginServer(value: unknown, schema: ManifestSchema = pluginSchema): PluginServer {
  if (!object(value)) throw new Error('Server configuration must be an object.');
  if (Object.hasOwn(value, 'extensions') && (schema !== pluginSchema || !validExtensions(value.extensions))) throw new Error('Invalid MCP extensions.');
  if (sensitiveServer(value)) throw new Error('Do not include credentials in a plugin. Configure them in Streaik after enabling it.');
  if (value.type === 'stdio') {
    const { command, args, env, cwd } = value;
    if (!only(value, ['type', 'command', 'args', 'env', 'cwd', 'extensions']) || !validCommand(command) ||
      args !== undefined && !strings(args) || env !== undefined && (!stringMap(env) || Object.keys(env).some(key => key === 'PLUGIN_ROOT' || key === 'PLUGIN_DATA')) ||
      cwd !== undefined && (typeof cwd !== 'string' || !containedRelative(cwd.replace(/^\$\{PLUGIN_(?:ROOT|DATA)\}(?=\/|$)\/?/, './')))) {
      throw new Error('Invalid stdio configuration.');
    }
    return value as PluginStdio;
  }
  if (value.type !== 'streamable-http' && value.type !== 'sse') throw new Error('Unknown MCP transport.');
  const { url, headers } = value;
  if (!only(value, ['type', 'url', 'headers', 'extensions']) || typeof url !== 'string' || !pluginRemoteUrl(url)) throw new Error('Invalid remote MCP configuration or endpoint URL.');
  if (headers !== undefined) {
    const seen = new Set<string>();
    if (!stringMap(headers)) throw new Error('MCP headers must map names to strings.');
    for (const [name, content] of Object.entries(headers)) {
      const key = name.toLowerCase();
      if (seen.has(key) || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[^\t\x20-\x7e\x80-\xff]/.test(content)) throw new Error('Invalid or duplicate MCP header.');
      seen.add(key);
    }
  }
  return value as PluginRemote;
}

function mcpEntries(value: unknown, schema: ManifestSchema) {
  if (!object(value) || !only(value, ['$schema', 'mcpServers']) || value.$schema !== mcpSchemaFor(schema) || !object(value.mcpServers)) {
    throw new Error('mcp.json must contain the matching Agent Plugins schema and an mcpServers object.');
  }
  return Object.entries(value.mcpServers);
}

export function pluginPath(path: string) {
  if (path.length > 512 || /[\\:\u0000-\u001f\u007f]/.test(path) || path.split('/').some(part => !part || /^\s*$/.test(part) || /[ .]$/.test(part))) {
    throw new Error('Plugin package contains an unsafe path.');
  }
  return path;
}

function checkTree(entries: { path: string; directory?: boolean }[]) {
  const seen = new Set<string>();
  const tree = new Map<string, { path: string; directory: boolean }>();
  if (entries.length > entryLimit) throw new Error('Plugin package contains too many entries.');
  for (const entry of entries) {
    const path = pluginPath(entry.path);
    const key = path.toLowerCase();
    if (seen.has(key)) throw new Error('Plugin package contains duplicate paths.');
    seen.add(key);
    const parts = path.split('/');
    for (let n = 1; n <= parts.length; n++) {
      const parent = parts.slice(0, n).join('/');
      const directory = n < parts.length || !!entry.directory;
      const lower = parent.toLowerCase();
      const existing = tree.get(lower);
      if (existing && (existing.directory !== directory || existing.path !== parent)) throw new Error('Plugin package contains conflicting paths.');
      tree.set(lower, { path: parent, directory });
    }
  }
  if (tree.size > entryLimit * 2) throw new Error('Plugin package contains too many paths.');
  return tree;
}

async function readJson(data: Blob, name: string): Promise<unknown> {
  if (data.size > jsonLimit) throw new Error(`${name} exceeds the configuration size limit.`);
  try { return JSON.parse(await data.text()); }
  catch { throw new Error(`${name} must contain valid JSON.`); }
}

const jsonFile = (value: unknown) => new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' });

export async function loadPlugin(files: SkillFile[], directories: string[] = []): Promise<AgentPlugin> {
  const tree = checkTree([...files, ...directories.map(path => ({ path, directory: true }))]);
  if (files.reduce((total, file) => total + file.data.size, 0) > pluginByteLimit) throw new Error('Plugin package exceeds 32 MiB expanded.');
  const blobs = new Map(files.map(({ path, data }) => [path, data]));
  const root = blobs.get('plugin.json');
  if (!root) throw new Error('The plugin root must contain plugin.json.');
  const diagnostics: string[] = [];
  const manifest = parsePluginManifest(await readJson(root, 'plugin.json'), diagnostics);
  const skills: SkillBundle[] = [];
  if (blobs.has('skills')) diagnostics.push('skills must be a directory; skipped plugin skills.');
  for (const { path } of files) {
    const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(path);
    if (!match) continue;
    try {
      const data = blobs.get(path)!;
      if (data.size > jsonLimit) throw new Error('SKILL.md exceeds 256 KiB.');
      const skill = parseSkillMarkdown(await data.text());
      if (skill.metadata.name !== match[1]) throw new Error('The skill name must match its folder.');
      const prefix = `skills/${match[1]}/`;
      skills.push(validateSkillBundle({ ...skill, files: files.filter(file => file.path !== path && file.path.startsWith(prefix))
        .map(file => ({ ...file, path: file.path.slice(prefix.length) })) }));
    } catch (error) { diagnostics.push(`${path}: ${(error as Error).message}`); }
  }
  const servers: AgentPlugin['servers'] = [];
  const config = blobs.get('mcp.json');
  if (config) try {
    const entries = mcpEntries(await readJson(config, 'mcp.json'), manifest.$schema);
    for (const [name, value] of entries) {
      try { servers.push([name, validatePluginServer(value, manifest.$schema)]); }
      catch (error) { diagnostics.push(`MCP ${name}: ${(error as Error).message}`); }
    }
    if (entries.length !== servers.length) files = files.map(file => file.path === 'mcp.json'
      ? { ...file, data: jsonFile({ $schema: mcpSchemaFor(manifest.$schema), mcpServers: Object.fromEntries(servers) }) } : file);
  } catch (error) {
    diagnostics.push((error as Error).message);
    // Invalid top-level configuration has no portable meaning and may hold credentials.
    files = files.filter(file => file.path !== 'mcp.json');
  } else if (tree.get('mcp.json')?.path === 'mcp.json') diagnostics.push('mcp.json must be a regular file; skipped plugin MCP servers.');
  if (manifest.$schema === pluginSchema && tree.get('hooks.json')?.path === 'hooks.json') {
    const hooks = blobs.get('hooks.json');
    if (!hooks) diagnostics.push('hooks.json must be a regular file.');
    else try { inspectHooks(await readJson(hooks, 'hooks.json'), diagnostics); }
    catch (error) { diagnostics.push((error as Error).message); }
  }
  return { manifest, files, directories, skills, servers, diagnostics };
}

export async function importPluginZip(blob: Blob, signal?: AbortSignal) {
  if (!blob.size || blob.size > pluginByteLimit) throw new Error('The plugin ZIP must be between 1 byte and 32 MiB.');
  const { BlobReader, ZipReader } = await import('@zip.js/zip.js');
  const zip = new ZipReader(new BlobReader(blob));
  try {
    const entries = [];
    let declared = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      signal?.throwIfAborted();
      const unixKind = (entry.unixExternalUpper ?? 0) & 0xf000;
      const unreadable = entry.encrypted || (unixKind !== 0 && unixKind !== (entry.directory ? 0x4000 : 0x8000));
      const path = pluginPath(entry.directory ? entry.filename.replace(/\/$/, '') : entry.filename);
      declared += entry.uncompressedSize;
      if (entries.length >= entryLimit || declared > pluginByteLimit) throw new Error('The expanded plugin exceeds archive limits.');
      entries.push({ entry, path, directory: entry.directory, unreadable });
    }
    checkTree(entries);
    const wrapper = entries.find(({ path, directory }) => !directory && /^[^/]+\/plugin\.json$/.test(path))?.path.split('/')[0];
    const prefix = entries.some(({ path, directory }) => !directory && path === 'plugin.json') || !wrapper ? '' : `${wrapper}/`;
    if (prefix && entries.some(({ path, directory }) => !path.startsWith(prefix) && !(directory && path === wrapper))) throw new Error('The ZIP must contain a single plugin package.');
    const root = entries.find(({ path, directory }) => !directory && path === `${prefix}plugin.json`);
    if (!root) throw new Error('The plugin root must contain plugin.json.');
    if (root.entry.uncompressedSize > jsonLimit) throw new Error('plugin.json exceeds the configuration size limit.');
    const files: SkillFile[] = [];
    const directories: string[] = [];
    let actual = 0;
    let current = false;
    for (const { entry, path, unreadable } of [root, ...entries.filter(item => item !== root)]) {
      signal?.throwIfAborted();
      const optionalIcon = current && path === prefix + pluginIconPath && !entry.directory;
      if (unreadable) {
        if (optionalIcon) continue;
        throw new Error('The plugin ZIP contains an encrypted or non-regular entry.');
      }
      if (prefix && path === wrapper) continue;
      const relative = path.slice(prefix.length);
      if (entry.directory) { directories.push(relative); continue; }
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let count = 0;
      try {
        await entry.getData(new WritableStream<Uint8Array>({ write(bytes) {
          signal?.throwIfAborted();
          count += bytes.byteLength;
          actual += bytes.byteLength;
          if (count > entry.uncompressedSize || actual > pluginByteLimit) throw new Error('The expanded plugin exceeds archive limits.');
          chunks.push(new Uint8Array(bytes));
        } }), { checkSignature: true, useWebWorkers: false, signal });
      } catch (error) {
        if (optionalIcon && !signal?.aborted && count <= entry.uncompressedSize && actual <= pluginByteLimit) continue;
        throw error;
      }
      const data = new Blob(chunks);
      if (relative === 'plugin.json') current = parsePluginManifest(await readJson(data, relative), []).$schema === pluginSchema;
      files.push({ path: relative, data });
    }
    return await loadPlugin(files, directories);
  } finally { await zip.close(); }
}

export function importPluginFolder(files: readonly File[]) {
  if (!files.length || files.length > entryLimit) throw new Error('Select one plugin folder.');
  const root = files[0].webkitRelativePath.split('/')[0];
  if (!root || files.some(file => !file.webkitRelativePath.startsWith(`${root}/`))) throw new Error('Select one plugin folder.');
  // Browser directory selection supplies a path relative to the user-granted root, not a native filesystem path.
  return loadPlugin(files.map(file => ({ path: file.webkitRelativePath.slice(root.length + 1), data: file })));
}

const isAttachment = (path: string) => !/^(?:plugin\.json|mcp\.json|skills)(?:\/|$)/i.test(path);

export function pluginAttachments(plugin?: AgentPlugin) {
  return (plugin?.files ?? []).filter(({ path }) => isAttachment(path));
}

export function validatePluginAttachments(files: readonly SkillFile[], previous?: AgentPlugin) {
  if (files.some(({ path }) => !isAttachment(path))) throw new Error('Plugin configuration and skill files are managed in their own tabs.');
  const directories = (previous?.directories ?? []).filter(isAttachment);
  checkTree([...files, ...directories.map(path => ({ path, directory: true }))]);
  if (files.reduce((size, file) => size + file.data.size, 0) > pluginByteLimit) throw new Error('Plugin package exceeds 32 MiB expanded.');
}

export async function editPlugin(manifest: PluginManifest, skills: SkillBundle[], mcp: unknown, previous?: AgentPlugin, attachments?: readonly SkillFile[]) {
  const names = new Set<string>();
  for (const skill of skills) {
    validateSkillBundle(skill);
    if (names.has(skill.metadata.name)) throw new Error('A plugin cannot include two versions of the same skill.');
    names.add(skill.metadata.name);
  }
  if (previous && previous.manifest.$schema !== manifest.$schema) throw new Error('Editing a plugin cannot change its schema.');
  if (mcp !== undefined) for (const [name, server] of mcpEntries(mcp, manifest.$schema)) {
    try { validatePluginServer(server, manifest.$schema); } catch (error) { throw new Error(`MCP ${name}: ${(error as Error).message}`); }
  }
  const previousNames = new Set(previous?.skills.map(skill => skill.metadata.name));
  const managed = (path: string) => /^(?:plugin\.json|mcp\.json)(?:\/|$)/.test(path) || path === 'skills' ||
    /^skills\/([^/]+)(?:\/|$)/.test(path) && [previousNames, names].some(set => set.has(path.split('/')[1]));
  if (attachments) validatePluginAttachments(attachments, previous);
  const files = (previous?.files ?? []).filter(({ path }) => !managed(path) && (attachments === undefined || !isAttachment(path)));
  files.push(...(attachments ?? []));
  files.push({ path: 'plugin.json', data: jsonFile(manifest) });
  if (mcp !== undefined) files.push({ path: 'mcp.json', data: jsonFile(mcp) });
  for (const skill of skills) {
    const prefix = `skills/${skill.metadata.name}/`;
    const original = previous?.skills.includes(skill) ? previous.files.filter(({ path }) => path.startsWith(prefix)) : undefined;
    if (original) files.push(...original);
    else files.push({ path: `${prefix}SKILL.md`, data: new Blob([buildSkillMarkdown(skill)]) },
      ...skill.files.map(file => ({ ...file, path: prefix + file.path })));
  }
  return loadPlugin(files, previous?.directories.filter(path => !managed(path)));
}

export async function writePluginEntries(zip: import('@zip.js/zip.js').ZipWriter<Blob>, plugin: AgentPlugin, prefix: string, lastModDate?: Date) {
  const { BlobReader, TextReader } = await import('@zip.js/zip.js');
  const options = { useWebWorkers: false, ...(lastModDate && { lastModDate }) };
  await zip.add(prefix + 'plugin.json', new TextReader(JSON.stringify(plugin.manifest, null, 2) + '\n'), options);
  for (const path of plugin.directories) await zip.add(`${prefix}${pluginPath(path)}/`, undefined, { ...options, directory: true });
  for (const { path, data } of plugin.files) {
    if (path === 'plugin.json') continue;
    await zip.add(prefix + pluginPath(path), new BlobReader(data), options);
  }
}

export async function exportPluginZip(plugin: AgentPlugin, lastModDate?: Date) {
  const { BlobWriter, ZipWriter } = await import('@zip.js/zip.js');
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await writePluginEntries(zip, plugin, '', lastModDate);
  const blob = await zip.close();
  if (blob.size > pluginByteLimit) throw new Error('The plugin ZIP exceeds 32 MiB.');
  return blob;
}
