export type ChatCoordinates = { latitude: number; longitude: number; accuracy: number };
export type GeolocationIssue = 'denied' | 'unavailable' | 'timeout';
export type GeolocationResult = { location: ChatCoordinates } | { issue: GeolocationIssue };

export function readChatGeolocation(signal: AbortSignal, geolocation = globalThis.navigator?.geolocation, timeout = 5_000): Promise<GeolocationResult | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  if (!geolocation) return Promise.resolve({ issue: 'unavailable' });
  return new Promise(resolve => {
    let settled = false;
    function finish(result: GeolocationResult | undefined) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal.removeEventListener('abort', abort);
      resolve(result);
    }
    function abort() { finish(undefined); }
    // The Geolocation API's timeout does not include time spent awaiting permission.
    const deadline = setTimeout(() => finish({ issue: 'timeout' }), timeout);
    signal.addEventListener('abort', abort, { once: true });
    try {
      geolocation.getCurrentPosition(({ coords: { latitude, longitude, accuracy } }) => {
        const valid = Number.isFinite(latitude) && Math.abs(latitude) <= 90 && Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
          Number.isFinite(accuracy) && accuracy >= 0;
        finish(valid ? { location: { latitude, longitude, accuracy } } : { issue: 'unavailable' });
      }, ({ code }) => finish({ issue: code === 1 ? 'denied' : code === 3 ? 'timeout' : 'unavailable' }), { maximumAge: 0, timeout });
    } catch {
      finish({ issue: 'unavailable' });
    }
  });
}
