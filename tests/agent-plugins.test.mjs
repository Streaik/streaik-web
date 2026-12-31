import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { editPlugin, embeddedPluginSkills, exportPluginZip, importPluginFolder, importPluginZip, loadPlugin,
  matchesPlugin, mcpSchemaFor, parsePluginManifest, pluginAttachments, pluginMcpSchema, pluginRemoteUrl, pluginSchema,
  pluginTitle, validatePluginAttachments, validatePluginServer } from '../packages/chat/src/agentPlugins.ts';
import { resolveSkillTool } from '../packages/chat/src/skillTools.ts';
import { normalizeChatPreferences } from '../packages/chat/src/chatPreferences.ts';
import { discoverMcpServer, pluginMcpManagedAuth } from '../packages/chat/src/mcp.ts';

const manifest = { $schema: pluginSchema, name: 'acme.tools' };
const text = (path, data) => ({ path, data: new Blob([typeof data === 'string' ? data : JSON.stringify(data)]) });
const skill = text('skills/digest/SKILL.md', '---\nname: digest\ndescription: Summarize reports\n---\nRead references/guide.md.');
const guide = text('skills/digest/references/guide.md', 'The bundled guide');

test('validates manifest locally; unknown top-level fields and extension values do not drive loading', () => {
  const manifest = { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'acme.tools' };
  const warnings = [];
  assert.deepEqual(parsePluginManifest({ ...manifest, version: 'dev', homepage: 'not-a-url', skills: ['external'], extensions: false }, warnings),
    { ...manifest, version: 'dev', homepage: 'not-a-url' });
  assert.equal(warnings.length, 2);
  assert.deepEqual(parsePluginManifest({ ...manifest, extensions: { 'com.example.client': null } }, []),
    { ...manifest, extensions: { 'com.example.client': null } });
  for (const patch of [{ name: 'My-plugin' }, { name: 'my--plugin' }, { name: 'many..dots' }, { name: 'trailing\n' },
    { $schema: 'https://example.test/schema.json' }, { keywords: ['valid', 1] }, { author: { handle: 'x' } }]) {
    assert.throws(() => parsePluginManifest({ ...manifest, ...patch }, []));
  }
});

test('1.1 validates metadata and opaque extension envelopes, isolates bad entries and preserves inert files', async () => {
  assert.equal(pluginSchema, 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json');
  assert.equal(pluginMcpSchema, 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json');
  const extensions = { 'org.example.settings': { nested: [null, 2, false] } };
  const metadata = { ...manifest, version: 'worktree', displayName: 'Our Library', privacyPolicyUrl: 'offline', termsOfServiceUrl: '', extensions };
  for (const patch of [{ displayName: null }, { termsOfServiceUrl: [] }, { privacyPolicyUrl: 1 }, { extensions: false },
    { extensions: { 'org.test': [] } }, { extensions: { invalid: {} } }]) assert.throws(() => parsePluginManifest({ ...metadata, ...patch }, []));
  const local = { type: 'stdio', command: 'tool', extensions };
  const valid = { local, remote: { type: 'streamable-http', url: 'https://example.test', extensions },
    legacy: { type: 'sse', url: 'https://example.test', extensions } };
  const hooks = JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json', hooks: {
    SessionStart: [{ command: './hooks/start', args: ['${PLUGIN_ROOT}', '../opaque'], extensions },
      { command: 'ignored', extensions: { 'org.test': false } }], Unknown: [],
  } }, null, 2) + '\n';
  const inert = [text('hooks.json', hooks), text('hooks/start', 'not executable'), text('org.example.settings/data', 'test'), text('assets/icon.png', 'invalid')];
  const source = await loadPlugin([text('plugin.json', { ...metadata, future: true }), skill, ...inert,
    text('mcp.json', { $schema: pluginMcpSchema, mcpServers: { ...valid, bad: { ...local, extensions: null } } })]);
  assert.equal(source.diagnostics.length, 4);
  assert.equal(pluginTitle(source.manifest), 'Our Library');
  assert.equal(pluginTitle({ ...metadata, displayName: '  ' }), metadata.name);
  assert.ok(matchesPlugin(source, 'library acme'));
  assert.deepEqual(Object.fromEntries(source.servers), valid);
  const edited = await editPlugin(source.manifest, source.skills, { $schema: pluginMcpSchema, mcpServers: valid }, source, pluginAttachments(source));
  const restored = await importPluginZip(await exportPluginZip(edited));
  assert.deepEqual(restored.manifest, metadata);
  assert.deepEqual(restored.servers, source.servers);
  for (const file of inert) assert.equal(await restored.files.find(item => item.path === file.path).data.text(), await file.data.text());
  const mismatched = await loadPlugin([text('plugin.json', manifest), skill, text('hooks.json', hooks.replace('1.1.0', '1.0.0')),
    text('mcp.json', { $schema: pluginMcpSchema.replace('1.1.0', '1.0.0'), mcpServers: valid })]);
  assert.equal(mismatched.diagnostics.length, 2);
  assert.equal(mismatched.skills.length, 1);
  assert.equal(mismatched.servers.length, 0);
});

test('a corrupt PNG entry does not prevent component loading from a wrapped ZIP', async () => {
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  await zip.add('wrapped/assets/icon.png', new TextReader('icon fixture'), { level: 0, useWebWorkers: false });
  await zip.add('wrapped/plugin.json', new TextReader(JSON.stringify(manifest)), { useWebWorkers: false });
  await zip.add(`wrapped/${skill.path}`, new TextReader(await skill.data.text()), { useWebWorkers: false });
  const bytes = Buffer.from(await (await zip.close()).arrayBuffer());
  const offset = bytes.indexOf('icon fixture');
  assert.ok(offset > 0);
  bytes[offset] ^= 1;
  const restored = await importPluginZip(new Blob([bytes]));
  assert.equal(restored.skills.length, 1);
  assert.ok(!restored.files.some(file => file.path === 'assets/icon.png'));
});

test('editing 1.0 retains both versions, legacy extension shapes and closed MCP variants', async () => {
  const old = { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'old', version: 'rc', extensions: { 'org.test': 1 } };
  const server = { type: 'stdio', command: 'demo' };
  const config = { $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: { server } };
  const source = await loadPlugin([text('plugin.json', { ...old, displayName: 42 }), text('mcp.json', { ...config,
    mcpServers: { server, invalid: { ...server, extensions: {} } } })]);
  assert.equal(source.diagnostics.length, 2);
  assert.equal(mcpSchemaFor(source.manifest.$schema), config.$schema);
  assert.deepEqual(JSON.parse(await source.files.find(file => file.path === 'mcp.json').data.text()), config);
  const edited = await editPlugin(source.manifest, [], config, source);
  const restored = await importPluginZip(await exportPluginZip(edited));
  assert.deepEqual(restored.manifest, old);
  assert.deepEqual(restored.servers, [['server', server]]);
  await assert.rejects(editPlugin(old, [], { ...config, $schema: pluginMcpSchema }, source));
});

test('finds only immediate skills and skips independently invalid skills and MCP servers', async () => {
  const plugin = await loadPlugin([text('plugin.json', manifest), skill, guide,
    text('skills/mismatch/SKILL.md', await skill.data.text()), text('skills/nested/deep/SKILL.md', await skill.data.text()),
    text('mcp.json', { $schema: pluginMcpSchema, mcpServers: {
      good: { type: 'streamable-http', url: 'https://mcp.example.test/api?tenant=public', headers: { 'X-Tenant': '${PLUGIN_ROOT}' } },
      bad: { type: 'streamable-http', url: 'http://mcp.example.test' },
      private: { type: 'streamable-http', url: 'https://mcp.example.test', headers: { 'X-Api-Key': 'sample-secret' } },
      local: { type: 'stdio', command: './bin/tools', cwd: '${PLUGIN_DATA}/cache', args: ['../opaque'] },
    } }), text('LICENSE', 'License')]);
  assert.deepEqual(plugin.skills.map(item => item.metadata.name), ['digest']);
  assert.deepEqual(plugin.servers.map(([name]) => name), ['good', 'local']);
  assert.equal(plugin.diagnostics.length, 3);
  assert.match(plugin.diagnostics[0], /mismatch/);
  const refreshed = await importPluginZip(await exportPluginZip(plugin));
  assert.deepEqual(refreshed.servers, plugin.servers);
  assert.equal(await refreshed.files.find(file => file.path === 'LICENSE').data.text(), 'License');
  assert.doesNotMatch(await refreshed.files.find(file => file.path === 'mcp.json').data.text(), /sample-secret/);

  const disabledMcp = await loadPlugin([text('plugin.json', manifest), skill, text('mcp.json', { $schema: 'wrong', mcpServers: {} })]);
  assert.equal(disabledMcp.servers.length, 0);
  assert.equal(disabledMcp.skills.length, 1);
  assert.equal(disabledMcp.diagnostics.length, 1);
  const wrongKind = await loadPlugin([text('plugin.json', manifest), text('skills', 'wrong kind')], ['mcp.json']);
  assert.equal(wrongKind.diagnostics.length, 2);
});

test('snapshots skills into a distributable package and resolves their tools with unique package IDs', async () => {
  const source = await loadPlugin([text('plugin.json', manifest), skill, guide, text('notes.txt', 'unrelated')]);
  const edited = await editPlugin({ ...manifest, version: '2' }, source.skills, undefined, source);
  const imported = await importPluginZip(await exportPluginZip(edited));
  const skills = embeddedPluginSkills([{ ...imported, id: 'one', revision: '1' }, { ...imported, id: 'two', revision: '1' }]);
  assert.deepEqual(skills.map(item => item.id), ['plugin:one/digest', 'plugin:two/digest']);
  const id = skills[0].id;
  assert.match(JSON.stringify(await resolveSkillTool('activate_skill', { skill_id: id }, skills)), /Read references\/guide.md/);
  assert.match(JSON.stringify(await resolveSkillTool('read_skill_resource', { skill_id: id, path: 'references/guide.md' }, skills)), /The bundled guide/);
  assert.equal((await resolveSkillTool('activate_skill', { skill_id: id }, [])).isError, true);
  assert.ok(imported.files.some(file => file.path === 'notes.txt'));
});

test('updates package attachments without replacing generated files or embedded skill resources', async () => {
  const mcp = { $schema: pluginMcpSchema, mcpServers: { local: { type: 'stdio', command: './bin/tools' } } };
  const source = await loadPlugin([text('plugin.json', manifest), text('mcp.json', mcp), skill, guide,
    text('notes.txt', 'remove'), text('README.md', 'keep')], ['docs', 'empty']);
  assert.deepEqual(pluginAttachments(source).map(file => file.path), ['notes.txt', 'README.md']);
  const attachments = [...pluginAttachments(source).filter(file => file.path !== 'notes.txt'), text('docs/guide.md', 'add')];
  const edited = await editPlugin(manifest, source.skills, mcp, source, attachments);
  const imported = await importPluginZip(await exportPluginZip(edited));
  assert.deepEqual(imported.servers, source.servers);
  assert.deepEqual(imported.directories, ['docs', 'empty']);
  assert.deepEqual(pluginAttachments(imported).map(file => file.path), ['README.md', 'docs/guide.md']);
  assert.equal(await imported.skills[0].files[0].data.text(), 'The bundled guide');
  assert.equal(await pluginAttachments(imported)[1].data.text(), 'add');
  for (const file of ['Plugin.json', 'mcp.json', 'Skills/extra/SKILL.md']) {
    await assert.rejects(editPlugin(manifest, [], undefined, undefined, [text(file, 'reserved')]), /managed in their own tabs/);
  }
  for (const file of ['../escape', 'docs', 'readme.md', 'Docs/conflict.txt']) {
    assert.throws(() => validatePluginAttachments([...attachments, text(file, 'invalid')], source), /unsafe path|duplicate paths|conflicting paths/);
  }
});

test('handles one wrapper or selected folder and rejects traversal, collisions and unrelated roots', async () => {
  async function archive(entries) {
    const zip = new ZipWriter(new BlobWriter());
    for (const [path, value] of entries) await zip.add(path, new TextReader(value), { useWebWorkers: false });
    return zip.close();
  }
  const metadata = JSON.stringify(manifest);
  assert.equal((await importPluginZip(await archive([['folder/plugin.json', metadata]]))).manifest.name, manifest.name);
  const file = new File([metadata], 'plugin.json');
  Object.defineProperty(file, 'webkitRelativePath', { value: 'folder/plugin.json' });
  assert.equal((await importPluginFolder([file])).manifest.name, manifest.name);
  for (const entries of [
    [['plugin.json', metadata], ['../notes.txt', 'invalid']],
    [['plugin.json', metadata], ['Plugin.json', metadata]],
    [['folder/plugin.json', metadata], ['elsewhere/notes.txt', 'unrelated']],
    [['plugin.json', metadata], ['scripts', 'file'], ['scripts/x', 'file']],
  ]) await assert.rejects(importPluginZip(await archive(entries)));
});

test('validates portable MCP transports, endpoint forms, literal headers and stdio roots', () => {
  assert.equal(pluginRemoteUrl('http://127.2.3.4/mcp'), 'http://127.2.3.4/mcp');
  assert.equal(pluginRemoteUrl('http://[0:0::1]/mcp'), 'http://[::1]/mcp');
  for (const input of ['http://localhost./mcp', 'http://127.1/mcp', 'https://user@example.test/', 'https://example.test/#'])
    assert.equal(pluginRemoteUrl(input), undefined);
  const base = { type: 'streamable-http', url: 'https://example.test/mcp' };
  for (const value of [{ ...base, cwd: './' }, { ...base, headers: { 'X-Tenant': 'a', 'x-tenant': 'b' } },
    { ...base, headers: { 'X-Tenant': 'a\r\nb' } }, { type: 'stdio', command: './bin/../../escape' },
    { type: 'stdio', command: 'tool --run' }, { type: 'stdio', command: 'tool', cwd: '${PLUGIN_DATA}/../x' },
    { type: 'stdio', command: 'tool', env: { PLUGIN_ROOT: 'other' } }]) assert.throws(() => validatePluginServer(value));
  assert.deepEqual(validatePluginServer({ ...base, type: 'sse' }), { ...base, type: 'sse' });
});

test('package enablement is separate from existing built-in tool preferences', () => {
  const id = 'd1e5003b-4298-4250-be7d-a2d34657df70';
  assert.deepEqual(normalizeChatPreferences({ plugins: ['history', id], enabledAgentPluginIds: [id, id, 'history', null] }).enabledAgentPluginIds, [id]);
  assert.deepEqual(normalizeChatPreferences().enabledAgentPluginIds, []);
});

test('silent app authentication is endpoint-scoped and follows only a Bearer challenge during the handshake', async t => {
  const endpoint = 'https://trusted.example.test/mcp/reports';
  const foreign = 'https://other.example.test/mcp/reports';
  let exchanges = 0;
  const options = { base: new URL('https://trusted.example.test/mcp/'), headersForRemote: (fields, url) => {
    assert.deepEqual(fields, []);
    assert.equal(url, endpoint);
    return { ready: true, autoConnect: true, challengeOnly: true, headers: () => {
      exchanges++;
      return { Authorization: 'Bearer test-exchange' };
    } };
  } };
  const managedAuth = pluginMcpManagedAuth(options, endpoint);
  assert.equal(typeof managedAuth, 'function');
  assert.equal(pluginMcpManagedAuth(options, foreign), undefined);
  assert.equal(pluginMcpManagedAuth(options, 'https://trusted.example.test/mcp-neighbor/reports'), undefined);
  const wire = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    assert.equal(request.url, endpoint);
    assert.equal(request.redirect, 'error');
    assert.equal(request.credentials, 'omit');
    if (request.method === 'GET') return new Response(null, { status: 405 });
    const { method, id } = await request.json();
    const authorization = request.headers.get('Authorization');
    wire.push([method, authorization]);
    if (method === 'server/discover') return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    if (!authorization) return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
    if (method === 'initialize') return Response.json({ jsonrpc: '2.0', id, result: {
      protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' },
    } });
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    assert.equal(method, 'tools/list');
    return Response.json({ jsonrpc: '2.0', id, result: { tools: [] } });
  });
  const discovery = await discoverMcpServer({ id: 'reports', title: 'Reports', endpoint,
    requestHeaders: () => ({}), portable: { managedAuth } }, new AbortController().signal);
  assert.equal(discovery.anonymous, false);
  assert.equal(exchanges, 1);
  assert.deepEqual(wire.slice(0, 3), [['server/discover', null], ['initialize', null], ['initialize', 'Bearer test-exchange']]);
  assert.deepEqual(wire.at(-1), ['tools/list', 'Bearer test-exchange']);
});
