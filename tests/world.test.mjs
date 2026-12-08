import assert from 'node:assert/strict';
import test from 'node:test';
import { pickChatCatalogModels, readModelCatalog, realtimeProtocolForModel } from '../packages/gateway/src/index.ts';
import { readWorldCredential } from '../packages/gateway/src/world.ts';
import { remainingWorldInlineBytes, withoutWorldActivities, worldMedia, worldOutput, worldTool } from '../packages/chat/src/worldActivity.ts';
import { worldErrorCode, worldErrorMessage } from '../packages/chat/src/worldError.ts';
import { startWorldRun } from '../packages/chat/src/worldRun.ts';

test('catalog keeps Genie out of text routing, without changing Google voice or transcription', () => {
  const catalog = readModelCatalog({ data: [
    { id: 'google/genie-4', type: 'language', tags: ['real-time'] },
    { id: 'google/gemini-3.5-transcribe-live', type: 'transcription', tags: ['realtime'] },
    { id: 'google/gemini-2.5-flash-native-audio-preview', type: 'audio', tags: ['realtime'] },
    { id: 'google/gemini-2.5-flash', type: 'language' },
  ] });
  const protocol = id => realtimeProtocolForModel(catalog.find(model => model.id === `google/${id}`));
  assert.equal(protocol('genie-4'), 'world');
  assert.equal(protocol('gemini-3.5-transcribe-live'), undefined);
  assert.equal(protocol('gemini-2.5-flash-native-audio-preview'), 'google');
  assert.deepEqual(pickChatCatalogModels(catalog).map(({ id }) => id), ['google/gemini-2.5-flash']);
});

test('the standard token envelope accepts only a scoped token and pinned Google resource URL', () => {
  const valid = { token: 'auth_tokens/temporary', url: 'https://generativelanguage.googleapis.com/v1beta/interactions/test_1' };
  assert.deepEqual(readWorldCredential(valid), { interaction: 'test_1', token: valid.token });
  for (const payload of [
    { ...valid, token: 'long-lived-key' }, { ...valid, url: `${valid.url}?other=1` },
    { ...valid, url: valid.url.replace('googleapis.com', 'googleapis.com.invalid') },
    { ...valid, url: `${valid.url}/auth_tokens` }, { ...valid, expiresAt: 1 },
  ]) assert.equal(readWorldCredential(payload), undefined);
});

test('inline MCP media and action log survive conversation JSON; outbound history drops only the synthetic part', () => {
  const user = { id: 'seed', role: 'user', parts: [{ type: 'text', text: 'Paint a garden.' }] };
  const output = worldOutput('completed', [{ atMs: 3000, action: 'key_click', key: 'arrow_left' }], [
    { type: 'audio', mimeType: 'audio/webm', data: 'dGVzdA==' },
    { type: 'resource', resource: { uri: 'streaik://world/fixture/recording', mimeType: 'video/webm', blob: 'dGVzdA==' } },
  ]);
  const assistant = { id: 'world', role: 'assistant', parts: [
    { type: 'dynamic-tool', toolName: worldTool, toolCallId: 'world', state: 'output-available', output },
  ] };
  const doc = JSON.parse(JSON.stringify({ id: 'conversation', messages: [user, assistant] }));
  assert.deepEqual(doc.messages[1].parts[0].output, output);
  assert.equal(worldMedia(doc.messages[1].parts[0].output).audio.data, 'dGVzdA==');
  assert.equal(remainingWorldInlineBytes(doc.messages), remainingWorldInlineBytes([]) - 16);
  assert.deepEqual(withoutWorldActivities(doc.messages), [user]);
});

function fixture({ acknowledge = true } = {}) {
  const ready = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const event = Promise.withResolvers();
  const sent = [];
  const session = {
    transport: { setVideoElement() {} },
    async *receive() { const terminal = await event.promise; if (terminal) yield { event_type: terminal }; },
    async send(value) { sent.push(value); },
    async complete() { sent.push('complete'); if (acknowledge) event.resolve('interaction.completed'); },
    async cancel() { sent.push('cancel'); },
    detach() { sent.push('detach'); },
  };
  const run = startWorldRun({ id: 'test', prompt: 'A garden.', budget: 0, connect: async () => session,
    phase: phase => { if (phase === 'active') ready.resolve(); }, update() {}, report() {}, finish: finished.resolve });
  return { run, sent, ready: ready.promise, finished: finished.promise, event };
}

test('world setup is sent once; movement and server-acknowledged stop are replayable and idempotent', async () => {
  const { run, ready, finished, sent } = fixture();
  await ready;
  run.key('key_down', 'arrow_left');
  run.key('key_down', 'arrow_left');
  assert.equal(run.steer('Make it rain.'), true);
  assert.equal(run.steer('An overlapping impulse.'), false);
  const stop = run.stop();
  assert.equal(run.stop(), stop);
  await stop;
  const output = await finished;
  assert.deepEqual(sent, [
    { event_type: 'world_setup', world_prompt: { text: 'A garden.' } },
    { event_type: 'user_action', action: 'key_down', input: 'arrow_left' }, 'Make it rain.',
    { event_type: 'user_action', action: 'key_up', input: 'arrow_left' }, 'complete', 'detach',
  ]);
  assert.equal(output.structuredContent.world.outcome, 'completed');
  assert.deepEqual(output.structuredContent.world.actions.map(action => action.action), ['key_down', 'text', 'key_up']);
});

test('a lost transport never masquerades as provider acknowledgement', async () => {
  const { finished, event, ready, sent } = fixture({ acknowledge: false });
  await ready;
  event.resolve(undefined);
  const { outcome, issue, stopUnconfirmed } = (await finished).structuredContent.world;
  assert.deepEqual({ outcome, issue, stopUnconfirmed }, { outcome: 'failed', issue: 'transport', stopUnconfirmed: true });
  assert.deepEqual(sent.map(event => event?.event_type ?? event), ['world_setup', 'detach']);
});

test('stopping before the handshake prevents any world setup even if the handshake wins the race', async () => {
  const pending = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const detached = Promise.withResolvers();
  const run = startWorldRun({ id: 'test', prompt: 'Never generate.', budget: 0, connect: () => pending.promise,
    phase() {}, update() {}, report() {}, finish: finished.resolve });
  await run.stop();
  pending.resolve({ send: () => assert.fail('world setup must never be sent'), async cancel() {}, detach: detached.resolve });
  await detached.promise;
  assert.equal((await finished.promise).structuredContent.world.outcome, 'interrupted');
});

test('transient Google errors retain actionable text but redact credentials and links and bound their length', () => {
  const code = worldErrorCode('invalid_argument');
  assert.equal(worldErrorCode('arbitrary-provider-string'), undefined);
  assert.equal(worldErrorCode(0), undefined);
  const detail = worldErrorMessage('Choose an original setting.\nAuthorization: Bearer example-secret; auth_tokens/scoped-secret https://example.com/path?key=hidden-secret', code);
  assert.match(detail, /^INVALID_ARGUMENT: Choose an original setting\./);
  assert.doesNotMatch(detail, /example-secret|scoped-secret|hidden-secret|https:/);
  assert.ok(worldErrorMessage('a'.repeat(500)).length <= 361);
  assert.equal(worldErrorMessage('a'.repeat(8193), code), 'INVALID_ARGUMENT');
});
