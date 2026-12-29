import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudContentStorage } from '../packages/chat/src/cloudContentStorage.ts';
import { worldOutput, worldTool } from '../packages/chat/src/worldActivity.ts';
import { readTranscript, transcriptionDetails } from '../packages/gateway/src/transcriptions.ts';

const config = { base: new URL('https://content.example.test/prefix'), headers: async () => ({ Authorization: 'Bearer content-test' }) };

function contentApi() {
  const documents = new Map();
  let revision = 0;
  const send = async (url, init) => {
    assert.equal(url.origin, config.base.origin);
    assert.equal(init.headers.get('Authorization'), 'Bearer content-test');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    const [, prefix, version, kind, id] = url.pathname.split('/');
    assert.equal(prefix, 'prefix');
    assert.equal(version, 'v1');
    const records = documents.get(kind) ?? new Map();
    documents.set(kind, records);
    if (init.method === 'GET') {
      if (!id) return url.searchParams.get('cursor') === 'opaque +/'
        ? Response.json({ items: [...records.keys()].map(id => ({ id })), nextCursor: null })
        : Response.json({ items: [], nextCursor: 'opaque +/' });
      const record = records.get(id);
      return record ? Response.json(record.doc, { headers: { ETag: record.tag } }) : new Response(null, { status: 404 });
    }
    const doc = init.body && JSON.parse(init.body);
    if (doc) assert.equal(init.headers.get('Content-Type'), 'application/json');
    if (init.method === 'POST') {
      if (records.has(doc.id)) return new Response(null, { status: 409 });
      const tag = `"${++revision}"`;
      records.set(doc.id, { doc, tag });
      return Response.json(doc, { status: 201, headers: { ETag: tag } });
    }
    const record = records.get(id);
    if (!record) return new Response(null, { status: 404 });
    if (init.headers.get('If-Match') !== record.tag) return new Response(null, { status: 412 });
    if (init.method === 'DELETE') {
      records.delete(id);
      return new Response(null, { status: 204 });
    }
    assert.equal(init.method, 'PUT');
    assert.equal(doc.id, id);
    const tag = `"${++revision}"`;
    records.set(id, { doc, tag });
    return new Response(null, { status: 204, headers: { ETag: tag } });
  };
  return { send, documents };
}

test('only one cloud client claims an occurrence and a late claim cannot recreate deleted history', async () => {
  const { send } = contentApi();
  const first = createCloudContentStorage(config, send).conversations;
  const second = createCloudContentStorage(config, send).conversations;
  const chat = { id: 'timer', messages: [{ id: 'opening', role: 'user', parts: [{ type: 'text', text: 'Run this' }] }],
    metadata: { schedule: 'Hourly|2026-03-22T02:30|UTC', model: 'test' } };
  assert.equal(await first.add(chat), true);
  const [copy] = await second.list();
  const claimed = { ...chat, metadata: { ...chat.metadata, scheduleLast: Date.parse('2026-03-22T02:30Z') } };
  const outcomes = await Promise.allSettled([first.updateSchedule(chat, claimed), second.updateSchedule(copy, claimed)]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.deepEqual(await first.list(), [claimed]);
  await first.remove(chat.id);
  await assert.rejects(first.updateSchedule(chat, claimed), /changed/);
  assert.deepEqual(await second.list(), []);
});

test('cloud conversation writes preserve UI records, page across summaries, and reject stale changes', async () => {
  const { send } = contentApi();
  const first = createCloudContentStorage(config, send).conversations;
  const second = createCloudContentStorage(config, send).conversations;
  const conversation = { id: 'chat-1', metadata: { pinned: true, custom: ['preserve'] }, messages: [
    { id: 'message-1', role: 'user', parts: [{ type: 'file', url: 'data:text/plain;base64,SGk=', mediaType: 'text/plain' }] },
    { id: 'message-2', role: 'assistant', parts: [{ type: 'data-example', data: { extra: true } }] },
  ] };
  await first.save(conversation);
  assert.equal(await second.add(conversation), false);
  assert.deepEqual(await second.list(), [conversation]);
  const changed = { ...conversation, metadata: { ...conversation.metadata, pinned: false } };
  await first.save(changed);
  await assert.rejects(second.remove(conversation.id), /changed/);
  await assert.rejects(second.save(conversation), /changed/);
  assert.deepEqual(await second.list(), [changed]);
  await second.remove(conversation.id);
  assert.deepEqual(await first.list(), []);
});

test('cloud history follows advancing cursors through empty and overlapping pages', async () => {
  const pages = new Map([
    [null, { items: [{ id: 'a' }], nextCursor: 'page-2' }],
    ['page-2', { items: [], nextCursor: 'page-3' }],
    ['page-3', { items: [{ id: 'a' }, { id: 'b' }], nextCursor: null }],
  ]);
  const details = [];
  const { conversations } = createCloudContentStorage(config, async url => {
    const id = /\/conversations\/([^/]+)$/.exec(url.pathname)?.[1];
    if (id) {
      details.push(id);
      return Response.json({ id, messages: [] });
    }
    const cursor = url.searchParams.get('cursor');
    assert.ok(pages.has(cursor), `Unexpected listing request for ${cursor}`);
    const page = pages.get(cursor);
    pages.delete(cursor);
    return Response.json(page);
  });

  assert.deepEqual((await conversations.list()).map(({ id }) => id), ['a', 'b']);
  assert.deepEqual(details, ['a', 'b']);
  assert.equal(pages.size, 0);
});

test('cloud world replay uses only the existing conversation document', async () => {
  const { send, documents } = contentApi();
  const conversation = { id: 'world-chat', messages: [{ id: 'world-message', role: 'assistant', parts: [
    { type: 'dynamic-tool', toolName: worldTool, toolCallId: 'world-call', state: 'output-available', input: { prompt: 'A garden.' },
      output: worldOutput('completed', [], [
        { type: 'audio', mimeType: 'audio/webm', data: 'dGVzdA==' },
        { type: 'resource', resource: { uri: 'streaik://world/world-call/recording', mimeType: 'video/webm', blob: 'dGVzdA==' } },
      ], 1234) },
  ] }] };
  await createCloudContentStorage(config, send).conversations.save(conversation);
  assert.deepEqual(await createCloudContentStorage(config, send).conversations.list(), [conversation]);
  assert.deepEqual([...documents.keys()], ['conversations']);
});

test('cloud listing rejects a cursor cycle before requesting the same page again', async () => {
  const cursors = new Map([[null, 'a'], ['a', 'b'], ['b', 'a']]);
  const { conversations } = createCloudContentStorage(config, async url => {
    const cursor = url.searchParams.get('cursor');
    assert.ok(cursors.has(cursor), `Repeated listing request for ${cursor}`);
    const nextCursor = cursors.get(cursor);
    cursors.delete(cursor);
    return Response.json({ items: [], nextCursor });
  });

  await assert.rejects(conversations.list(), /pagination did not advance/);
  assert.equal(cursors.size, 0);
});

for (const empty of [false, true]) {
  test(`cloud listing stops on ${empty ? 'empty' : 'duplicate-only'} pages even when every cursor changes`, async () => {
    let listRequests = 0;
    let detailRequests = 0;
    const record = { id: 'same', messages: [] };
    const { conversations } = createCloudContentStorage(config, async url => {
      if (url.pathname.endsWith('/same')) {
        detailRequests++;
        return Response.json(record);
      }
      assert.ok(++listRequests <= 12, 'Listing should stop without fetching more pages');
      return Response.json({
        items: empty && listRequests > 1 ? [] : [{ id: record.id }],
        nextCursor: `new-opaque-cursor-${listRequests}`,
      });
    });

    await assert.rejects(conversations.list(), /pagination did not advance/);
    assert.equal(detailRequests, 1);
  });
}

test('cloud persists image strings and round-trips inline audio, transcripts and video blobs', async t => {
  t.mock.method(globalThis, 'fetch', fetch); // Only inline data URLs are decoded with the global fetch.
  const { documents, send } = contentApi();
  const originalFileReader = globalThis.FileReader;
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
      this.onload();
    }
  };
  t.after(() => {
    if (originalFileReader) globalThis.FileReader = originalFileReader;
    else delete globalThis.FileReader;
  });
  const first = createCloudContentStorage(config, send);
  const second = createCloudContentStorage(config, send);
  const audio = new Blob([new Uint8Array([0, 255, 1])], { type: 'audio/wav' });
  const speechResponse = { audio: { base64: 'AP8B', mediaType: 'audio/wav', format: 'wav' }, warnings: [{ type: 'other' }],
    response: { modelId: 'test', timestamp: '2026-12-11T12:00:00Z', headers: { 'x-request-id': 'speech-1' }, body: { success: true } },
    request: { body: '{"voice":"test"}' }, providerMetadata: { example: { native: [1, null] } } };
  const speech = { id: 'speech-1', title: 'Read me', model: 'test', timestamp: speechResponse.response.timestamp, audio, speechResponse };
  const transcript = { id: 'transcript-1', name: 'Meeting', model: 'test', timestamp: 2, transcript: { text: 'Notes' }, audio };
  const textOnly = { ...transcript, id: 'transcript-2', audio: undefined };
  const image = { id: 'image-1', imageResponse: { images: ['data:image/png;base64,AA=='], timestamp: 3, model: 'test' } };
  const pending = { id: 'video-1', model: 'test', prompt: 'Test', startedAt: 4, status: 'pending', operation: 'operation-1' };
  const videoBlob = new Blob(['video bytes'], { type: 'video/mp4' });
  const videos = [{ type: 'file', blob: videoBlob }, { type: 'url', url: 'https://media.example.test/video' }];
  await first.speech.save(speech);
  await first.transcriptions.save(transcript);
  await first.transcriptions.save(textOnly);
  await first.images.save(image);
  await first.videos.save(pending);
  assert.deepEqual(await second.videos.list(), [pending]);
  const { operation: _, ...details } = pending;
  await second.videos.save({ ...details, status: 'completed', videos });

  assert.deepEqual(documents.get('speech').get(speech.id).doc.speechResponse, speechResponse);
  assert.equal(documents.get('speech').get(speech.id).doc.audio, undefined);
  assert.deepEqual((await second.speech.list())[0].speechResponse, speechResponse);
  assert.equal(documents.get('transcriptions').get(textOnly.id).doc.audio, undefined);
  assert.match(documents.get('videos').get(pending.id).doc.videos[0].blob, /^data:video\/mp4;base64,/);
  assert.deepEqual(await second.images.list(), [image]);
  for (const item of [(await second.speech.list())[0], (await second.transcriptions.list())[0]]) {
    assert.equal(item.audio.type, 'audio/wav');
    assert.deepEqual(await item.audio.arrayBuffer(), await audio.arrayBuffer());
  }
  assert.equal((await second.transcriptions.list())[1].audio, undefined);
  const [completed] = await first.videos.list();
  assert.equal(completed.status, 'completed');
  assert.equal(completed.videos[0].blob.type, 'video/mp4');
  assert.equal(await completed.videos[0].blob.text(), 'video bytes');
  assert.deepEqual(completed.videos[1], videos[1]);
  await second.speech.remove(speech.id);
  await second.transcriptions.remove(transcript.id);
  assert.equal((await first.speech.list()).length, 0);
  assert.equal((await first.transcriptions.list()).length, 1);
  for (const [uri] of globalThis.fetch.mock.calls.map(call => call.arguments)) assert.match(uri, /^data:/);
});

test('cloud failures are surfaced and aborting a read while acquiring headers prevents the request', async () => {
  const denied = createCloudContentStorage(config, async () => new Response(null, { status: 403 }));
  await assert.rejects(denied.conversations.list(), /Cloud storage access was denied/);
  const controller = new AbortController();
  let release;
  const headers = () => new Promise(resolve => { release = resolve; });
  const pending = createCloudContentStorage({ ...config, headers }, () => assert.fail('Unexpected request'));
  const read = pending.images.list(controller.signal);
  controller.abort();
  release({ Authorization: 'Bearer unused' });
  await assert.rejects(read, { name: 'AbortError' });
});

test('cloud transcripts keep provider usage and words from current and older responses', async () => {
  const { send } = contentApi();
  const { transcriptions } = createCloudContentStorage(config, send);
  const words = [{ word: 'hello', start: 0, end: 0.5 }];
  const usage = { type: 'duration', counts: { seconds: 0, raw: [null, false, '01'] } };
  const wire = { text: 'hello', words, usage };
  for (const [id, transcript] of [
    ['new-gateway', readTranscript(wire)],
    ['new-native', readTranscript(wire, true, 'example/model')],
    ['legacy-native', { text: 'hello', segments: [], transcriptionResponse: { response: { body: wire } } }],
  ]) await transcriptions.save({ id, name: id, model: 'example/model', timestamp: 0, transcript });

  const reopened = await createCloudContentStorage(config, send).transcriptions.list();
  assert.equal(reopened.length, 3);
  for (const { id, transcript } of reopened) {
    assert.deepEqual(transcriptionDetails(transcript), { words, usage });
    if (id.startsWith('new-')) assert.deepEqual(transcript.usage, usage);
  }
  assert.deepEqual(transcriptionDetails(readTranscript({ text: '', words: [], usage: null })), { words: undefined, usage: undefined });
});
