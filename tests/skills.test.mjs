import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { createGateway } from '../packages/gateway/src/index.ts';
import { buildSkillMarkdown, exportSkillZip, importSkillZip, parseSkillMarkdown, saveSkillVersion } from '../packages/chat/src/skillBundles.ts';
import { resolveSkillTool, skillSystemBlock, skillTools } from '../packages/chat/src/skillTools.ts';
import { activeChatTools, filterLocalToolReplay } from '../packages/chat/src/localPlugins.ts';

test('authenticated upload destinations come from the gateway and only older routes fall back to models', async () => {
  const base = new URL('https://gateway.example/gateway/');
  for (const [status, payload, expected] of [
    [200, { providers: ['azure'] }, ['azure']],
    [200, { providers: [] }, []],
    [404, {}, ['openai']],
    [401, {}, undefined],
  ]) {
    const calls = [];
    const gateway = createGateway(base, () => ({ Authorization: 'Bearer fixture-entra' }), async (url, init) => {
      assert.equal(init.headers.get('authorization'), 'Bearer fixture-entra');
      assert.equal(init.headers.get('x-streaik-provider'), null);
      const path = new URL(url).pathname;
      calls.push(path);
      return path.endsWith('/v1/models') ? Response.json({ data: [{ id: 'openai/chat' }] }) : Response.json(payload, { status });
    });
    if (expected) assert.deepEqual(await gateway.listSkillUploadTargets(), { auth: 'provider-header', providers: expected });
    else await assert.rejects(() => gateway.listSkillUploadTargets(), { httpStatus: 401 });
    assert.deepEqual(calls, ['/gateway/api/skills/upload-targets', ...(status === 404 ? ['/gateway/v1/models'] : [])]);
  }
});

const bundle = {
  metadata: { name: 'daily-notes', description: 'Summarize meeting notes: tailor the examples.', compatibility: 'Streaik', license: 'MIT',
    metadata: { version: '1.0' }, 'allowed-tools': 'Read' },
  instructions: '# Summarize the notes\n\nUse references/guide.md.',
  files: [{ path: 'references/guide.md', data: new Blob(['reference payload']) }],
};

test('Agent Skills round-trip frontmatter and resources and reject invalid YAML and archive paths', async () => {
  assert.deepEqual(parseSkillMarkdown(buildSkillMarkdown(bundle)), { metadata: bundle.metadata, instructions: bundle.instructions });
  const imported = await importSkillZip(await exportSkillZip(bundle));
  assert.deepEqual(imported.metadata, bundle.metadata);
  assert.equal(imported.instructions, bundle.instructions);
  assert.equal(imported.files[0].path, 'references/guide.md');
  assert.equal(await imported.files[0].data.text(), 'reference payload');
  assert.throws(() => parseSkillMarkdown('---\nname: double--hyphen\ndescription: Text\n---'), /lowercase/);
  assert.throws(() => parseSkillMarkdown('---\nname: daily-notes\nname: duplicate\ndescription: Text\n---'), /invalid YAML/);
  for (const [root, reason] of [['renamed', /match its name/], ['daily-notes/..', /safe path|unsafe filename/i]]) {
    const writer = new ZipWriter(new BlobWriter());
    await writer.add(`${root}/SKILL.md`, new TextReader(buildSkillMarkdown(bundle)), { useWebWorkers: false });
    await assert.rejects(importSkillZip(await writer.close()), reason);
  }
  const initial = saveSkillVersion([], bundle);
  assert.throws(() => saveSkillVersion(initial, bundle), /already exists/);
  const next = saveSkillVersion(initial, { ...bundle, instructions: 'Second version' }, initial[0].id);
  assert.equal(next[0].defaultVersion, 2);
  assert.equal(next[0].versions[0].instructions, bundle.instructions);
});

test('the catalog discloses exact IDs and metadata, and the tools reveal contents on demand', async () => {
  const skills = saveSkillVersion([], bundle);
  const id = skills[0].id;
  const context = skillSystemBlock(skills);
  assert.deepEqual(context, { skills: [{ name: bundle.metadata.name, skill_id: id, description: bundle.metadata.description }] });
  assert.equal(skillSystemBlock([{ ...skills[0], enabled: false }]), undefined);
  assert.doesNotMatch(JSON.stringify(context), /Summarize the notes|references\/guide\.md|reference payload/);
  assert.equal(skillSystemBlock([{ ...skills[0], enabled: false }]), undefined);
  assert.deepEqual(skillTools.map(({ name, inputSchema }) => [name, inputSchema.required]), [
    ['activate_skill', ['skill_id']], ['read_skill_resource', ['skill_id', 'path']],
  ]);
  const active = await resolveSkillTool('activate_skill', { skill_id: id }, skills);
  assert.equal(active.structuredContent.skill.instructions, bundle.instructions);
  assert.match(active.content[0].text, /^<skill_content/);
  assert.doesNotMatch(active.content[0].text, /reference payload/);
  const file = await resolveSkillTool('read_skill_resource', { skill_id: id, path: bundle.files[0].path }, skills);
  assert.equal(file.structuredContent.skillResource.text, 'reference payload');
  assert.match(file.content[0].text, /^<skill_resource/);
  assert.equal((await resolveSkillTool('read_skill_resource', { skill_id: id, path: '../keys' }, skills)).isError, true);
  assert.equal((await resolveSkillTool('activate_skill', { skill_id: bundle.metadata.name }, skills)).isError, true);
  assert.equal((await resolveSkillTool('activate_skill', { skill_id: id }, [])).isError, true);
  const route = { mode: 'gateway', endpoint: '/api/chat' };
  assert.deepEqual(activeChatTools(route, [], false, [], true).map(({ definition }) => definition.name), ['activate_skill', 'read_skill_resource']);
  assert.deepEqual(activeChatTools({ mode: 'direct', endpoint: '/v1/responses' }, [], false, [], true).map(({ definition }) => definition.name), ['activate_skill', 'read_skill_resource']);
  const completion = [{ id: 'm', role: 'assistant', parts: [{ type: 'dynamic-tool', toolName: 'activate_skill', toolCallId: 'a',
    state: 'output-available', input: { skill_id: id }, output: active, approval: { id: 'review', approved: true } }] }];
  assert.deepEqual(filterLocalToolReplay(completion, skillTools, true, new Set([id])), completion);
  assert.deepEqual(filterLocalToolReplay(completion, skillTools, true, new Set()), []);
});

test('remote skill content is fetched only on activation, validated, and reused within the turn', async () => {
  const id = 'openai/skill_remote';
  const skill = { id, name: bundle.metadata.name, description: bundle.metadata.description };
  const zip = await exportSkillZip(bundle);
  const args = { skill_id: id, path: 'references/guide.md' };
  const calls = [];
  const remote = { skills: [{ ...skill, load: async signal => { calls.push([id, signal]); return zip; } }], bundles: new Map() };
  const controller = new AbortController();
  const { signal } = controller;
  const local = saveSkillVersion([], { ...bundle, metadata: { ...bundle.metadata, name: 'local-notes' } });
  const { skills } = skillSystemBlock(local, [skill]);
  assert.deepEqual(skills, [
    { name: 'local-notes', skill_id: local[0].id, description: bundle.metadata.description },
    { name: skill.name, skill_id: id, description: skill.description },
  ]);
  assert.doesNotMatch(JSON.stringify(skills), /Summarize the notes|reference payload/);
  assert.equal((await resolveSkillTool('activate_skill', { skill_id: 'openai/not-enabled' }, local, remote, signal)).isError, true);
  assert.match((await resolveSkillTool('read_skill_resource', args, local, remote, signal)).content[0].text, /Call activate_skill/);
  assert.deepEqual(calls, []);

  const activated = await resolveSkillTool('activate_skill', args, local, remote, signal);
  assert.equal(activated.structuredContent.skill.id, id);
  assert.equal(activated.structuredContent.skill.instructions, bundle.instructions);
  const resource = await resolveSkillTool('read_skill_resource', args, local, remote, signal);
  assert.equal(resource.structuredContent.skillResource.text, 'reference payload');
  await resolveSkillTool('activate_skill', args, local, remote, signal);
  assert.deepEqual(calls, [[id, signal]]);

  const invalid = { skills: [{ ...skill, load: () => new Blob(['not a ZIP']) }], bundles: new Map() };
  assert.equal((await resolveSkillTool('activate_skill', args, [], invalid)).isError, true);
  assert.equal(invalid.bundles.size, 0);
  const interrupted = { skills: [{ ...skill, load: () => { controller.abort(); return zip; } }], bundles: new Map() };
  await assert.rejects(resolveSkillTool('activate_skill', args, [], interrupted, signal), { name: 'AbortError' });
  assert.equal(interrupted.bundles.size, 0);
});

test('uploads use the selected provider and gateway paths remain under the configured base', async () => {
  const selected = [], calls = [];
  const gateway = createGateway(new URL('https://gateway.example/base/'), request => {
    selected.push(request);
    return { authorization: 'Bearer fixture' };
  }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/content')) return new Response('ZIP', { headers: { 'content-type': 'application/zip' } });
    if (init.method === 'POST') return Response.json({ id: 'openai/skill_2' });
    return Response.json({ data: [], has_more: false });
  });
  await gateway.listSkills({ after: 'openai/skill_1', order: 'asc', limit: 10 });
  await gateway.listSkillVersions('openai/with space');
  assert.equal(await (await gateway.downloadSkill('openai/with space', '1')).text(), 'ZIP');
  const targets = { auth: 'provider-header', providers: ['openai'] };
  assert.equal((await gateway.uploadSkill('openai', new Blob(['ZIP']), targets)).id, 'openai/skill_2');
  assert.deepEqual(calls.map(({ url }) => url), [
    'https://gateway.example/base/v1/skills?after=openai%2Fskill_1&limit=10&order=asc',
    'https://gateway.example/base/v1/skills/openai/with%20space/versions',
    'https://gateway.example/base/v1/skills/openai/with%20space/versions/1/content',
    'https://gateway.example/base/v1/skills',
  ]);
  assert.equal(calls.at(-1).init.headers.get('x-streaik-provider'), 'openai');
  assert.equal(calls.at(-1).init.headers.get('authorization'), 'Bearer fixture');
  assert.equal(await calls.at(-1).init.body.get('files').text(), 'ZIP');
  assert.deepEqual(selected.at(-1), { kind: 'skill', provider: 'openai' });
  await assert.rejects(gateway.downloadSkill('openai/..'), /invalid provider skill/i);
  await assert.rejects(gateway.uploadSkill('unknown', new Blob(['ZIP']), targets), /available/);
  assert.equal(calls.length, 4);
});

test('a configured BYOK destination can be tried without discovery and surfaces the gateway capability error', async () => {
  const calls = [];
  const gateway = createGateway(new URL('https://gateway.example/'), request => {
    assert.deepEqual(request, { kind: 'skill', provider: 'anthropic' });
    return { 'x-anthropic-key': 'fixture-anthropic-key' };
  }, async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.get('x-anthropic-key'), 'fixture-anthropic-key');
    assert.equal(init.headers.get('x-streaik-provider'), null);
    assert.equal(init.headers.get('x-openai-key'), null);
    return Response.json({ error: { message: 'The selected provider does not accept skill uploads.' } }, { status: 404 });
  });
  await assert.rejects(gateway.uploadSkill('anthropic', new Blob(['ZIP']), { auth: 'provider-key', providers: ['anthropic', 'openai'] }),
    /does not accept skill uploads/);
  assert.deepEqual(calls, ['https://gateway.example/v1/skills']);
});

test('skill management uses one encoded qualified ID, the owning provider credential, and the compatibility payloads', async () => {
  const calls = [];
  const id = 'other-provider/skill with space';
  const version = '2 beta';
  const item = { id, default_version: version };
  const versionItem = { id: 'opaque-version-id', skill_id: id, version };
  const controller = new AbortController();
  let denyDeletion = true;
  const gateway = createGateway(new URL('https://gateway.example/base/'), request => {
    assert.deepEqual(request, { kind: 'skill', provider: 'other-provider' });
    return { 'x-other-provider-key': 'scoped-test-key' };
  }, async (url, init) => {
    assert.equal(init.headers.get('x-other-provider-key'), 'scoped-test-key');
    assert.equal(init.headers.get('x-openai-key'), null);
    assert.equal(init.headers.get('x-streaik-provider'), null);
    assert.equal(init.signal, controller.signal);
    assert.equal(init.redirect, 'error');
    calls.push([init.method ?? 'GET', url]);
    if (init.method === 'POST' && url.endsWith('/versions')) {
      assert.equal(init.headers.get('content-type'), null);
      assert.equal(init.body.get('files').name, 'skill.zip');
      assert.equal(await init.body.get('files').text(), 'ZIP');
      assert.equal(init.body.get('default'), 'false');
      return Response.json(versionItem);
    }
    if (init.method === 'POST') {
      assert.equal(init.headers.get('content-type'), 'application/json');
      assert.deepEqual(JSON.parse(init.body), { default_version: version });
    }
    if (init.method === 'DELETE') return Response.json({ id, deleted: !denyDeletion, version });
    return Response.json(url.endsWith('/2%20beta') ? versionItem : item);
  });
  const { signal } = controller;
  assert.deepEqual(await gateway.getSkill(id, signal), item);
  assert.deepEqual(await gateway.createSkillVersion(id, new Blob(['ZIP']), false, signal), versionItem);
  assert.deepEqual(await gateway.getSkillVersion(id, version, signal), versionItem);
  assert.deepEqual(await gateway.updateSkillDefaultVersion(id, version, signal), item);
  await assert.rejects(gateway.deleteSkillVersion(id, version, signal), /did not confirm the version deletion/);
  await assert.rejects(gateway.deleteSkill(id, signal), /did not confirm the skill deletion/);
  denyDeletion = false;
  assert.equal((await gateway.deleteSkillVersion(id, version, signal)).deleted, true);
  assert.equal((await gateway.deleteSkill(id, signal)).deleted, true);
  await assert.rejects(gateway.createSkillVersion(id, new Blob(), false, signal), /1 byte and 16 MiB/);
  await assert.rejects(gateway.getSkill('other-provider/unsafe%2Fid', signal), /Invalid provider skill ID/);
  await assert.rejects(gateway.updateSkillDefaultVersion(id, '../1', signal), /Invalid skill version/);
  controller.abort();
  await assert.rejects(gateway.deleteSkill(id, signal), { name: 'AbortError' });
  const path = 'https://gateway.example/base/v1/skills/other-provider%2Fskill%20with%20space';
  assert.deepEqual(calls, [
    ['GET', path], ['POST', `${path}/versions`], ['GET', `${path}/versions/2%20beta`], ['POST', path],
    ['DELETE', `${path}/versions/2%20beta`], ['DELETE', path], ['DELETE', `${path}/versions/2%20beta`], ['DELETE', path],
  ]);
});
