import type { InteractionWebRTCConnection } from '@google/genai';

export const genieWorldModel = 'google/genie-4';

export function readWorldCredential(payload: unknown) {
  if (!payload || typeof payload !== 'object') return;
  const { token, url, expiresAt } = payload as Record<string, unknown>;
  if (typeof token !== 'string' || !/^auth_tokens\/[A-Za-z0-9._~+=-]{1,4084}$/.test(token) ||
    typeof url !== 'string' || (expiresAt != null && (typeof expiresAt !== 'number' ||
      !Number.isFinite(expiresAt) || expiresAt <= Date.now() / 1000))) return;
  const interaction = /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/interactions\/([A-Za-z0-9._-]{1,512})$/.exec(url)?.[1];
  if (!interaction || interaction === '.' || interaction === '..') return;
  return { interaction, token };
}

export async function connectGoogleWorld({ interaction, token }: NonNullable<ReturnType<typeof readWorldCredential>>,
  signal: AbortSignal): Promise<InteractionWebRTCConnection> {
  const { GoogleGenAI, InteractionWebRTCTransport } = await import('@google/genai');
  signal.throwIfAborted();
  const ai = new GoogleGenAI({ apiKey: token, apiVersion: 'v1beta' });
  const transport = new InteractionWebRTCTransport();
  const abort = () => transport.close();
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await ai.interactions.connect(interaction, { transport, api_version: 'v1beta' }, { timeout_ms: 20_000 });
  } finally { signal.removeEventListener('abort', abort); }
}
