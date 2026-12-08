import { GatewayError } from './index.ts';

export type ProviderVoice = 'opperai' | 'fishaudio' | 'palabraai';
export const providerVoiceForModel = (id: string): ProviderVoice | undefined => {
  if (/^fishaudio\/agents\/[\w.-]{1,256}$/.test(id)) return 'fishaudio';
  if (/^opperai\/[\w.-]+\/[\w./:-]+$/.test(id) && id.length <= 512) return 'opperai';
  if (id === 'palabraai/s2s') return 'palabraai';
};

type FishJoin = { transport: 'livekit'; session_id: string; token: string; livekit_url: string; expires_at: string; max_duration_seconds: number };
export type ProviderVoiceCredential = { provider: 'opperai'; url: string; protocols: string[] }
  | { provider: 'palabraai'; url: string } | { provider: 'fishaudio'; session: FishJoin };
const object = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};

export function readProviderVoiceCredential(provider: ProviderVoice, payload: unknown): ProviderVoiceCredential {
  const { value, expires_at, url, providerMetadata } = object(payload);
  const invalid = () => new GatewayError('The gateway returned an invalid or expired voice credential.');
  if (typeof value !== 'string' || !/^\S{1,8192}$/.test(value) || typeof expires_at !== 'number' ||
      !Number.isSafeInteger(expires_at) || expires_at <= Date.now() / 1000) throw invalid();

  // The upstream ticket authenticates the documented fixed Opper endpoint via a subprotocol.
  if (provider === 'opperai') {
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(value)) throw invalid();
    return { provider, url: 'wss://api.opper.ai/v3/realtime', protocols: [`opper-ticket.${value}`] };
  }
  if (typeof url !== 'string') throw invalid();
  let target: URL;
  try { target = new URL(url); } catch { throw invalid(); }
  if (target.protocol !== 'wss:' || target.username || target.password || target.port || target.hash || target.search) throw invalid();
  if (provider === 'palabraai') {
    if (target.hostname !== 'streaming.palabra.ai' || !/^\/streaming-api\/[\w-]{1,128}\/v1\/speech-to-speech\/stream$/.test(target.pathname)) throw invalid();
    const metadata = object(object(providerMetadata).palabraai);
    if (metadata.intent !== 's2s' || metadata.connection_type !== 'ws') throw invalid();
    target.searchParams.set('token', value);
    return { provider, url: target.href };
  }
  const native = object(object(providerMetadata).fishaudio);
  const { transport, session_id, token, livekit_url, expires_at: expiry, max_duration_seconds } = native;
  if (!target.hostname.endsWith('.livekit.cloud') && !target.hostname.endsWith('.fish.audio') && !target.hostname.endsWith('.fishaudio.com')) throw invalid();
  if (transport !== 'livekit' || token !== value || livekit_url !== url || typeof session_id !== 'string' || !session_id || session_id.length > 256 ||
      typeof expiry !== 'string' || !Number.isFinite(Date.parse(expiry)) || Math.floor(Date.parse(expiry) / 1000) !== expires_at ||
      typeof max_duration_seconds !== 'number' || !Number.isSafeInteger(max_duration_seconds) || max_duration_seconds <= 0) throw invalid();
  return { provider, session: { transport, session_id, token, livekit_url, expires_at: expiry, max_duration_seconds } };
}
