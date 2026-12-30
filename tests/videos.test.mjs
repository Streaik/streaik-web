import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, GatewayError } from '../packages/gateway/src/index.ts';

test('video start and status use the configured gateway and only the matching provider credentials', async () => {
  const calls = [];
  const credentialRequests = [];
  const operation = 'google/CfDJ8_a-b';
  const jobs = [{ operation }, { status: 'pending' }, { status: 'completed', videos: [
    { type: 'url', url: 'https://video.example/clip.mp4?signature=example', mediaType: 'video/mp4' },
    { type: 'base64', data: 'AQID', mediaType: 'video/mp4' },
    { type: 'binary', data: 'BAUG', mediaType: 'video/webm' },
    { type: 'binary', data: [7, 8, 9], mediaType: 'video/webm' },
    { type: 'url', url: 'javascript:alert(1)', mediaType: 'video/mp4' },
  ] }];
  const gateway = createGateway(new URL('https://gateway.example/tenant/'), request => {
    credentialRequests.push(request);
    return { 'X-Google-Key': 'fixture-key' };
  }, async (...args) => {
    calls.push(new Request(...args));
    return Response.json(jobs.shift());
  });
  const request = { model: 'google/veo-3.1-generate', prompt: 'A paper boat on a pond' };
  assert.equal(await gateway.startVideo(request), operation);
  assert.deepEqual(await gateway.getVideoStatus(operation), { status: 'pending' });
  const result = await gateway.getVideoStatus(operation);
  assert.equal(result.status, 'completed');
  assert.equal(result.videos.length, 4);
  assert.deepEqual(result.videos[0], { type: 'url', url: 'https://video.example/clip.mp4?signature=example' });
  assert.deepEqual(await Promise.all(result.videos.slice(1).map(async ({ blob }) => [blob.type, [...new Uint8Array(await blob.arrayBuffer())]])), [
    ['video/mp4', [1, 2, 3]], ['video/webm', [4, 5, 6]], ['video/webm', [7, 8, 9]],
  ]);
  assert.deepEqual(calls.map(({ url, method }) => [url, method]), [
    ['https://gateway.example/tenant/api/videos', 'POST'],
    ['https://gateway.example/tenant/api/videos/google/CfDJ8_a-b', 'GET'],
    ['https://gateway.example/tenant/api/videos/google/CfDJ8_a-b', 'GET'],
  ]);
  assert.deepEqual(await calls[0].json(), request);
  for (const call of calls) {
    assert.equal(call.headers.get('X-Google-Key'), 'fixture-key');
    assert.equal(call.credentials, 'omit');
    assert.equal(call.redirect, 'error');
  }
  assert.deepEqual(credentialRequests, Array.from({ length: 3 }, () => ({ kind: 'video', provider: 'google' })));
});

test('the video gateway forwards settings, primary images, references, and frame roles', async () => {
  const calls = [];
  const gateway = createGateway(new URL('https://gateway.example/'), () => ({}), async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return Response.json({ operation: 'google/job' });
  });
  const image = { type: 'file', mediaType: 'image/png', data: 'AQID' };
  const request = { model: 'google/veo', prompt: 'Move', resolution: '1920x1080', aspectRatio: '16:9', seed: 0, duration: 5.5, fps: 29.97,
    n: 2, generateAudio: false, providerOptions: { google: { negativePrompt: 'letters' } }, image,
    inputReferences: [{ type: 'url', url: 'https://media.example/clip.mp4?signature=abc' }, { type: 'file', mediaType: 'video/mp4', data: 'BAUG' }],
    frameImages: [{ frameType: 'last_frame', image: { type: 'url', url: 'https://media.example/frame.jpg' } }],
  };
  await gateway.startVideo({ ...request, maxVideosPerCall: 1, draft: 'client only' });
  assert.deepEqual(calls, [request]);
  await assert.rejects(gateway.startVideo({ ...request, image: { type: 'url', url: 'https://user:secret@media.example/frame.jpg' } }), /HTTP or HTTPS URL without credentials/);
  assert.equal(calls.length, 1);
});

test('video submission and pending status respect Gateway retry hints without resubmitting', async () => {
  const operation = 'rendergrid/operation';
  const responses = [Response.json({ operation }, { headers: { 'Retry-After': '5' } }),
    Response.json({ status: 'pending' }, { headers: { 'Retry-After': '19' } })];
  const gateway = createGateway(new URL('https://gateway.example/'), () => ({}), async () => responses.shift());
  let firstDelay;
  assert.equal(await gateway.startVideo({ model: 'rendergrid/seedance-2.5', prompt: 'A pond' }, undefined,
    ms => { firstDelay = ms; }), operation);
  assert.equal(firstDelay, 5000);
  assert.deepEqual(await gateway.getVideoStatus(operation), { status: 'pending', pollAfterMs: 19000 });
});

test('video job references cannot redirect requests or switch providers', async () => {
  let credentialCalls = 0;
  const gateway = createGateway(new URL('https://gateway.example/'), () => { credentialCalls++; return {}; },
    async () => Response.json({ operation: 'openrouter/other-provider-token' }));
  await assert.rejects(gateway.startVideo({ model: 'google/veo', prompt: 'A pond' }), /invalid video job/);
  for (const operation of ['google/../models', 'google/%2e%2e', 'https://example.com/operation', 'google/job?target=elsewhere', 'google/job\n']) {
    await assert.rejects(gateway.getVideoStatus(operation), /invalid operation reference/);
  }
  assert.equal(credentialCalls, 1);
});

test('provider failure, missing media, and an expired reference are distinguishable from pending', async () => {
  const responses = [Response.json({ status: 'error', error: 'Generation stopped upstream.' }),
    Response.json({ status: 'completed', videos: [] }), new Response(null, { status: 404 })];
  const gateway = createGateway(new URL('https://gateway.example/'), () => ({}), async () => responses.shift());
  const operation = 'google/operation';
  assert.deepEqual(await gateway.getVideoStatus(operation), { status: 'error', error: 'Generation stopped upstream.' });
  assert.deepEqual(await gateway.getVideoStatus(operation), { status: 'error', error: 'The gateway returned no playable video.' });
  await assert.rejects(gateway.getVideoStatus(operation), error => error instanceof GatewayError && error.httpStatus === 404);
});

test('Zebracat video stays pending while distinguishing a pause from a polling hint', async () => {
  const phases = [{ phase: 'needs_input', poll_after_s: null }, { phase: 'plan_ready', poll_after_s: null },
    { phase: 'plan_ready', poll_after_s: 2.5 }, { phase: 'rendering', poll_after_s: 5 }];
  const gateway = createGateway(new URL('https://gateway.example/'), () => ({}), async () => Response.json({
    status: 'pending', providerMetadata: { zebracat: phases.shift() },
  }));
  const operation = 'zebracat/operation';
  assert.deepEqual(await gateway.getVideoStatus(operation), { status: 'pending', waitingForAction: true });
  assert.deepEqual(await gateway.getVideoStatus(operation), { status: 'pending', waitingForAction: true });
  assert.deepEqual(await gateway.getVideoStatus(operation), { status: 'pending', pollAfterMs: 2500 });
  assert.deepEqual(await gateway.getVideoStatus(operation), { status: 'pending', pollAfterMs: 5000 });
});
