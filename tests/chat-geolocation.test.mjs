import assert from 'node:assert/strict';
import test from 'node:test';
import { readChatGeolocation } from '../packages/chat/src/chatGeolocation.ts';

const coordinates = { latitude: 52.25, longitude: 5.125, accuracy: 30 };

test('location lookups request a fresh fix and return only latitude, longitude, and accuracy', async () => {
  const geolocation = { getCurrentPosition(success, _, options) {
    assert.deepEqual(options, { maximumAge: 0, timeout: 5_000 });
    success({ coords: { ...coordinates, altitude: 100, heading: 45, speed: 6 } });
  } };
  assert.deepEqual(await readChatGeolocation(new AbortController().signal, geolocation), { location: coordinates });
});

test('location failures are non-blocking and the deadline includes a pending permission prompt', async () => {
  const signal = new AbortController().signal;
  assert.deepEqual(await readChatGeolocation(signal, null), { issue: 'unavailable' });
  for (const [code, issue] of [[1, 'denied'], [2, 'unavailable'], [3, 'timeout']]) {
    assert.deepEqual(await readChatGeolocation(signal, { getCurrentPosition: (_, error) => error({ code }) }), { issue });
  }
  assert.deepEqual(await readChatGeolocation(signal, { getCurrentPosition: success => success({ coords: { ...coordinates, accuracy: NaN } }) }),
    { issue: 'unavailable' });
  let late;
  const pending = readChatGeolocation(signal, { getCurrentPosition: success => { late = success; } }, 5);
  assert.deepEqual(await pending, { issue: 'timeout' });
  late({ coords: coordinates });
  assert.deepEqual(await pending, { issue: 'timeout' });
});

test('revoked consent or a cancelled turn ignores queued browser callbacks', async () => {
  let late;
  const geolocation = { getCurrentPosition(success) { late = success; } };
  const consent = new AbortController();
  const request = new AbortController();
  const pending = readChatGeolocation(AbortSignal.any([consent.signal, request.signal]), geolocation);
  request.abort();
  late({ coords: coordinates });
  assert.equal(await pending, undefined);
  consent.abort();
  late = undefined;
  assert.equal(await readChatGeolocation(consent.signal, geolocation), undefined);
  assert.equal(late, undefined);
});
