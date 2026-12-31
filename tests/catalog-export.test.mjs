import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js';
import { modelCatalogRows, readModelCatalog } from '../packages/gateway/src/index.ts';
import { agentsZip, pluginsZip, skillsZip } from '../packages/chat/src/catalogArchives.ts';
import { catalogCsv } from '../packages/chat/src/portableData.ts';
import { importAgentFile } from '../packages/chat/src/agentFileImport.ts';
import { importPluginZip, loadPlugin, pluginSchema, pluginMcpSchema } from '../packages/chat/src/agentPlugins.ts';
import { packagePlugin } from '../packages/chat/src/chatHostedPlugins.ts';
import { importSkillZip } from '../packages/chat/src/skillBundles.ts';

async function files(blob) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  const output = new Map();
  try {
    for (const entry of await reader.getEntries()) if (!entry.directory) {
      assert.ok(!output.has(entry.filename));
      output.set(entry.filename, await entry.getData(new BlobWriter()));
    }
    return output;
  } finally { await reader.close(); }
}

test('CSV uses the source rows for this load, not normalized, merged or translated cards', async () => {
  const catalog = readModelCatalog({ data: [
    { id: 'a/b', type: 'real-time', context_window: 0, name: 'Ä,"B"\nC', apiKey: 'secret' },
    { id: 'a/b', type: 'real-time', pricing: { input: 0.1 }, enabled: false },
    { id: 'a/b', type: 'language', tags: ['voice'], max_tokens: 200 },
  ] });
  assert.equal(catalog.length, 2);
  const next = readModelCatalog({ data: [{ id: 'a/new' }] });
  assert.equal(modelCatalogRows(next).length, 1);
  assert.equal(await catalogCsv(modelCatalogRows(catalog)).text(),
    'id,type,context_window,name,pricing,enabled,tags,max_tokens\r\n' +
    'a/b,real-time,0,"Ä,""B""\nC",,,,\r\na/b,real-time,,,"{""input"":0.1}",false,,\r\na/b,language,,,,,"[""voice""]",200\r\n');
});

test('agent files are unique, portable raw definitions, without credentials or library keys', async () => {
  const definition = { name: 'A/B', description: 'demo', instructions: 'overridden', model: { id: 'demo/chat' },
    future: { enabled: true, headers: { Authorization: 'secret', 'X-Tenant': 'ok' }, url: 'https://user:secret@example.com/?token=secret' } };
  const archive = await files(await agentsZip([{ source: 'sample', overridden: true, definition },
    { source: 'local', definition: { ...definition, name: 'a:b' } }]));
  assert.deepEqual([...archive.keys()], ['A_B.json', 'a_b-2.json']);
  for (const file of archive.values()) {
    const text = await file.text();
    assert.doesNotMatch(text, /secret|overridden":|"source"/);
    const agent = importAgentFile(text);
    assert.equal(agent.instructions, 'overridden');
    assert.deepEqual(agent.future.headers, { 'X-Tenant': 'ok' });
  }
  assert.equal(definition.future.headers.Authorization, 'secret');
});

test('default skill and installed plugin keep their full folder layout and binary resources', async () => {
  const bytes = new Uint8Array([0, 255, 13, 10]);
  const version = { version: 1, metadata: { name: 'digest', description: 'Read this', license: 'MIT' }, instructions: 'Use the guide.',
    files: [{ path: 'assets/icon.png', data: new Blob([bytes]) }, { path: 'references/guide.md', data: new Blob(['guide']) }] };
  const skill = await importSkillZip(await skillsZip([{ defaultVersion: 1, enabled: false, versions: [version, { ...version, version: 2, instructions: 'later' }] }]));
  assert.equal(skill.instructions, version.instructions);
  assert.equal(skill.metadata.license, 'MIT');
  const json = (path, value) => ({ path, data: new Blob([JSON.stringify(value)]) });
  const plugin = await loadPlugin([json('plugin.json', { $schema: pluginSchema, name: 'digest.tools' }),
    json('mcp.json', { $schema: pluginMcpSchema, mcpServers: {} }), json('hooks.json', { hooks: {} }),
    ...skill.files, { path: 'skills/digest/SKILL.md', data: new Blob(['---\nname: digest\ndescription: Read this\n---\nInstructions']) },
    { path: 'org.example.notes/file.bin', data: new Blob([bytes]) }]);
  const archive = await files(await pluginsZip([plugin]));
  const restored = await loadPlugin([...archive].map(([path, data]) => ({ path: path.slice('digest.tools/'.length), data })));
  assert.equal(restored.manifest.$schema, pluginSchema);
  assert.equal(restored.skills[0].metadata.name, 'digest');
  for (const path of ['hooks.json', 'mcp.json', 'references/guide.md']) assert.ok(archive.has(`digest.tools/${path}`));
  for (const path of ['assets/icon.png', 'org.example.notes/file.bin'])
    assert.deepEqual(new Uint8Array(await archive.get(`digest.tools/${path}`).arrayBuffer()), bytes);
});

test('agent export cleans credentials inside an attached plugin without changing the saved archive', async () => {
  const plugin = await loadPlugin([
    { path: 'plugin.json', data: new Blob([JSON.stringify({ $schema: pluginSchema, name: 'embedded' })]) },
    { path: 'mcp.json', data: new Blob([JSON.stringify({ $schema: pluginMcpSchema, mcpServers: {
      demo: { type: 'stdio', command: 'demo', env: { SESSION: 'Bearer sensitive', REGION: 'ok' } },
    } })]) },
  ]);
  const original = await packagePlugin(plugin);
  const definition = { name: 'Example', description: 'Demo', instructions: 'Use tools', tools: [{ type: 'plugins', plugins: [original] }] };
  const archive = await files(await agentsZip([{ definition }]));
  const agent = importAgentFile(await archive.get('Example.json').text());
  const data = agent.tools[0].plugins[0].data;
  assert.notEqual(data, original.data);
  const restored = await importPluginZip(new Blob([Buffer.from(data, 'base64')]));
  assert.deepEqual(restored.servers[0][1].env, { REGION: 'ok' });
});
