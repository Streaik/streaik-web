const checkpoint = 'streaik-retry-token';
const maxRetries = 3;
const waitBudgetMs = 65_000;

export type ChatRetryProgress = (status: 429 | 503 | undefined) => void;
export type ChatRetryOptions = { checkpoint: boolean; onWait?: ChatRetryProgress };

export function retryAfterMs(headers: Headers) {
  const number = (value: string | null) => value !== null && /^\d+$/.test(value) ? Number(value) : undefined;
  const milliseconds = number(headers.get('retry-after-ms'));
  if (milliseconds !== undefined) return milliseconds;
  const after = headers.get('retry-after');
  const seconds = number(after);
  if (seconds !== undefined) return seconds * 1000;
  const date = after?.endsWith(' GMT') ? Date.parse(after) : NaN;
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function wait(ms: number, signal?: AbortSignal | null) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

// Only prepared gateway chat POSTs use this loop. Never retry a network error or a successful response/stream.
export async function sendGatewayChat(send: (headers: Headers) => Promise<Response>, headers: Headers,
  options: ChatRetryOptions, signal?: AbortSignal | null) {
  let remaining = waitBudgetMs;
  if (options.checkpoint) headers.set(checkpoint, '1');
  for (let retries = 0; ; retries++) {
    signal?.throwIfAborted();
    const response = await send(new Headers(headers));
    const { status } = response;
    if (retries === maxRetries || (status !== 429 && status !== 503) || response.headers.get('x-should-retry') !== 'true') return response;
    const ms = retryAfterMs(response.headers) ?? 1000 * 2 ** retries + Math.floor(Math.random() * 250);
    if (ms > remaining) return response;
    if (options.checkpoint) {
      // Fail closed if a proxy or CORS policy hid a required session checkpoint.
      const token = response.headers.get(checkpoint);
      if (!token) return response;
      headers.set(checkpoint, token);
    }
    void response.body?.cancel().catch(() => {});
    remaining -= ms;
    options.onWait?.(status);
    try { await wait(ms, signal); }
    finally { options.onWait?.(undefined); }
  }
}
