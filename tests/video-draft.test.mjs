import assert from 'node:assert/strict';
import test from 'node:test';
import { canUseAsVideoImage, setVideoAttachmentRole, videoMedia } from '../packages/chat/src/videoDraft.ts';
import { videoBatchSizes, videoOptionsForModel } from '../packages/chat/src/videoPreferences.ts';

test('video draft roles are exclusive and produce only the corresponding media fields', async () => {
  const reference = { id: 1, name: 'clip.mp4', mediaType: 'video/mp4', file: new File([Uint8Array.of(1, 2)], 'clip.mp4') };
  const first = { id: 2, name: 'first.png', mediaType: 'image/png', file: new File([Uint8Array.of(3, 4, 5)], 'first.png'), role: 'image' };
  const last = { id: 3, name: 'last.png', mediaType: 'image/png', url: 'https://example.com/last.png' };
  const primary = { id: 4, name: 'primary.png', mediaType: 'image/png', url: 'https://example.com/primary.png' };
  const attachments = setVideoAttachmentRole(setVideoAttachmentRole(setVideoAttachmentRole([reference, first, last, primary], 4, 'image'), 2, 'first_frame'), 3, 'last_frame');
  assert.equal(canUseAsVideoImage(reference), false);
  assert.equal(canUseAsVideoImage(last), true);
  assert.deepEqual(await videoMedia(attachments, new AbortController().signal), {
    image: { type: 'url', url: primary.url },
    inputReferences: [{ type: 'file', mediaType: 'video/mp4', data: 'AQI=' }],
    frameImages: [{ frameType: 'first_frame', image: { type: 'file', mediaType: 'image/png', data: 'AwQF' } },
      { frameType: 'last_frame', image: { type: 'url', url: last.url } }],
  });
  await assert.rejects(videoMedia(attachments, AbortSignal.abort()), { name: 'AbortError' });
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
