import assert from 'node:assert/strict';
import test from 'node:test';
import { videoMedia, videoMediaBytes } from '../packages/chat/src/videoDraft.ts';
import { videoBatchSizes, videoOptionsForModel } from '../packages/chat/src/videoPreferences.ts';

test('composer attachments stay references while the frame files produce ordered frame entries', async () => {
  const reference = { id: 1, name: 'clip.mp4', mediaType: 'video/mp4', file: new File([Uint8Array.of(1, 2)], 'clip.mp4') };
  const link = { id: 2, name: 'still.png', mediaType: 'image/png', url: 'https://example.com/still.png' };
  const first = { mediaType: 'image/png', file: new File([Uint8Array.of(3, 4, 5)], 'first.png') };
  const last = { mediaType: 'image/png', file: new File([Uint8Array.of(6, 7, 8)], 'last.png') };
  const attachments = [reference, link];
  const frames = { last_frame: last, first_frame: first };
  assert.equal(videoMediaBytes(attachments, frames), 8);
  assert.deepEqual(await videoMedia(attachments, frames, new AbortController().signal), {
    inputReferences: [{ type: 'file', mediaType: 'video/mp4', data: 'AQI=' }, { type: 'url', url: link.url }],
    frameImages: [{ frameType: 'first_frame', image: { type: 'file', mediaType: 'image/png', data: 'AwQF' } },
      { frameType: 'last_frame', image: { type: 'file', mediaType: 'image/png', data: 'BgcI' } }],
  });
  await assert.rejects(videoMedia(attachments, frames, AbortSignal.abort()), { name: 'AbortError' });
});

test('resolution preferences send dimensions, not legacy display labels', () => {
  const options = resolution => videoOptionsForModel('google', { resolution, byProvider: {} });
  assert.deepEqual(options('720p'), { resolution: '1280x720' });
  assert.deepEqual(options('4K'), { resolution: '3840x2160' });
  assert.deepEqual(options('2160p'), { resolution: '3840x2160' });
  assert.deepEqual(options('720X1280'), { resolution: '720x1280' });
  assert.deepEqual(options('0x1080'), {});
});

test('video batching is bounded and provider settings are scoped to the selected provider', () => {
  assert.deepEqual(videoBatchSizes(), [undefined]);
  assert.deepEqual(videoBatchSizes(5), [5]);
  assert.deepEqual(videoBatchSizes(5, 2), [2, 2, 1]);
  assert.deepEqual(videoBatchSizes(1, 10), [1]);
  assert.deepEqual(videoBatchSizes(999, 1), [undefined]);
  assert.deepEqual(videoBatchSizes(5, 0), [5]);
  assert.deepEqual(videoOptionsForModel('google', {
    n: 5, maxVideosPerCall: 2, generateAudio: false, byProvider: { google: { negativePrompt: 'letters' }, runway: { sample: true } },
  }), { n: 5, generateAudio: false, providerOptions: { google: { negativePrompt: 'letters' } } });
});
