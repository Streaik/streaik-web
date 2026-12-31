import { GatewayError } from './index.ts';

const whissleBase = 'https://aws-gateway-backend.whissle.ai/bot';
const telenowSocket = 'wss://api.telenow.ai/ws/web-agent';
const hamsaOrigin = 'https://api.tryhamsa.com';
const pyaiSocket = 'wss://api.pyai.com/v1/omni';
const suisseSocket = 'wss://api.suisse-speech.ch/v1/agent/stream';
export type ProviderVoice = 'orbitali' | 'phonic' | 'fourhz' | 'voicelab' | 'opperai' | 'fishaudio' | 'palabraai' | 'cartesia' | 'smallestai' | 'whissle' | 'telenow' | 'hamsa' | 'pyai' | 'suissespeech' | 'retellai' | 'db60' | 'superagentslabs';
const uuid = (id: string) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) && /[1-9a-f]/i.test(id);
export const providerVoiceForModel = (id: string): ProviderVoice | undefined => {
  if (id.startsWith('orbitali/agents/') && uuid(id.slice('orbitali/agents/'.length))) return 'orbitali';
  if (/^phonic\/(?:phonic-(?:1\.1|1|0\.5)|agents\/(?!\.{1,2}\/)[\w%~.-]+\/(?!\.{1,2}$)[\w%~.-]+)$/.test(id)) return 'phonic';
  if (id === 'fourhz/AmphionLive-Pro/light' || id === 'fourhz/AmphionLive-Pro/thinking') return 'fourhz';
  if (id === 'voicelab/lison-v2-live') return 'voicelab';
  if (/^superagentslabs\/agents\/[A-Za-z0-9_-]{1,256}$/.test(id)) return 'superagentslabs';
  if (id.startsWith('db60/agents/') && uuid(id.slice('db60/agents/'.length))) return 'db60';
  if (/^retellai\/voice\/[A-Za-z0-9_-]{1,200}$/.test(id)) return 'retellai';
  if (id === 'suissespeech/voice-agent-realtime') return 'suissespeech';
  if (/^pyai\/omni(?:\/[A-Za-z0-9_-]{1,256})?$/.test(id)) return 'pyai';
  if (/^hamsa\/agents\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return 'hamsa';
  if (/^telenow\/agents\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return 'telenow';
  if (/^whissle\/agents\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return 'whissle';
  if (/^fishaudio\/agents\/[\w.-]{1,256}$/.test(id)) return 'fishaudio';
  if (/^opperai\/[\w.-]+\/[\w./:-]+$/.test(id) && id.length <= 512) return 'opperai';
  if (id === 'palabraai/s2s') return 'palabraai';
  if (/^cartesia\/agents\/[\w-]{1,256}$/.test(id)) return 'cartesia';
  if (/^smallestai\/[\w.-]{1,256}$/.test(id) && !/^smallestai\/(?:\.{1,2}|pulse(?:-2|-pro)?|lightning_v3\.1(?:_pro)?|electron)$/i.test(id)) return 'smallestai';
};

type FishJoin = { transport: 'livekit'; session_id: string; token: string; livekit_url: string; expires_at: string; max_duration_seconds: number };
export type ProviderVoiceCredential = { provider: 'opperai'; url: string; protocols: string[] }
  | { provider: 'phonic'; url: string; token: string }
  | { provider: 'palabraai' | 'cartesia' | 'smallestai'; url: string } | { provider: 'fishaudio'; session: FishJoin }
  | { provider: 'whissle'; url: string; token: string }
  | { provider: 'orbitali'; url: string; joinBy: number }
  | { provider: 'telenow'; url: string; sessionId: string; joinBy: number }
  | { provider: 'db60'; url: string; joinBy: number }
  | { provider: 'voicelab'; url: string; token: string }
  | { provider: 'fourhz'; url: string; token: string; engine: string }
  | { provider: 'superagentslabs'; url: string; joinBy: number }
  | { provider: 'hamsa'; token: string }
  | { provider: 'retellai'; callId: string; accessToken: string; transport: 'gateway'; iceServers: RTCIceServer[] }
  | { provider: 'pyai'; url: string; protocols: [string, string] }
  | { provider: 'suissespeech'; url: string; protocols: [string, string] };
const object = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};

export function readProviderVoiceCredential(provider: ProviderVoice, payload: unknown, model?: string): ProviderVoiceCredential {
  const { value, expires_at, url, providerMetadata, token, expiresAt: joinBy } = object(payload);
  const invalid = () => new GatewayError('The gateway returned an invalid or expired voice credential.');
  if (provider === 'phonic') {
    if (!model || providerVoiceForModel(model) !== provider || url !== 'wss://api.phonic.ai/v1/sts/ws' || typeof token !== 'string'
      || !/^ph_session_[\w.-]{1,4085}$/.test(token) || typeof joinBy !== 'number' || !Number.isSafeInteger(joinBy)
      || joinBy <= Date.now() / 1000 || joinBy > Date.now() / 1000 + 65) throw invalid();
    return { provider, url, token };
  }
  if (provider === 'fourhz') {
    if (!model || providerVoiceForModel(model) !== provider || typeof token !== 'string' || !/^\S{1,8192}$/.test(token) ||
        typeof joinBy !== 'number' || !Number.isSafeInteger(joinBy) || joinBy <= Date.now() / 1000) throw invalid();
    const engine = model.split('/')[2];
    const endpoint = `wss://api.fourhz.ai/v1/agent/realtime?model=AmphionLive-Pro&engine=${engine}&audio=binary`;
    if (url !== endpoint) throw invalid();
    return { provider, url: endpoint, token, engine };
  }
  if (provider === 'voicelab') {
    if (model !== 'voicelab/lison-v2-live' || url !== 'wss://api.voicelab.uz/v1/agents/live' || typeof token !== 'string' ||
        !/^[!-~]{1,8192}$/.test(token) || token.startsWith('vlk_') || typeof joinBy !== 'number' || !Number.isSafeInteger(joinBy) || joinBy <= Date.now() / 1000) throw invalid();
    return { provider, url, token };
  }
  if (provider === 'superagentslabs') {
    if (!model || providerVoiceForModel(model) !== provider || url !== 'wss://api.superagentslabs.co/v1/convai/conversation' ||
        typeof token !== 'string' || !token.startsWith(url + '?') || token.length > 8192 || /[\s#]/.test(token) ||
        typeof joinBy !== 'number' || !Number.isSafeInteger(joinBy) || joinBy <= Date.now() / 1000) throw invalid();
    const query = new URL(token).searchParams;
    if (query.getAll('agent_id').length !== 1 || query.get('agent_id') !== model.split('/')[2] ||
        ![...query].some(([name, value]) => name !== 'agent_id' && value) ||
        [...query.keys()].some(name => /^(?:key|(?:xi[-_]?)?api[-_]?key|authorization)$/i.test(name))) throw invalid();
    return { provider, url: token, joinBy };
  }
  if (provider === 'db60') {
    const prefix = 'wss://api.60db.ai/ws/agents/stream/';
    const now = Date.now() / 1000;
    if (!model || providerVoiceForModel(model) !== provider || typeof url !== 'string' || !url.startsWith(prefix) || !uuid(url.slice(prefix.length)) ||
        typeof token !== 'string' || !/^[a-zA-Z0-9._~=\-]{1,2048}$/.test(token) || /^sk_/i.test(token) ||
        typeof joinBy !== 'number' || !Number.isSafeInteger(joinBy) || joinBy <= now || joinBy > now + 55) throw invalid();
    return { provider, url: `${url}?token=${token}`, joinBy };
  }
  if (provider === 'retellai') {
    const { call_id: callId, transport, ice_servers: servers } = object(object(providerMetadata).retellai);
    if (url !== 'https://api.retellai.com' || !model || providerVoiceForModel(model) !== provider ||
        typeof token !== 'string' || !/^\S+$/.test(token) || typeof joinBy !== 'number' || !Number.isSafeInteger(joinBy) ||
        joinBy <= Date.now() / 1000 || typeof callId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(callId) ||
        transport !== 'gateway' || !Array.isArray(servers)) throw invalid();
    const iceServers = servers.map(server => {
      const { urls, username, credential } = object(server);
      const list = typeof urls === 'string' ? [urls] : urls;
      if (!Array.isArray(list) || !list.length || !list.every(s => typeof s === 'string' && /^(?:stun|turn)s?:\S+$/i.test(s)) ||
          (username != null && typeof username !== 'string') || (credential != null && typeof credential !== 'string')) throw invalid();
      return { urls: typeof urls === 'string' ? urls : list, username: username ?? undefined, credential: credential ?? undefined };
    });
    return { provider, callId, accessToken: token, transport, iceServers };
  }
  if (provider === 'suissespeech') {
    const now = Date.now() / 1000;
    if (url !== suisseSocket || !model || providerVoiceForModel(model) !== provider || typeof token !== 'string' ||
        !/^sat_[A-Za-z0-9_-]{32}$/.test(token) || typeof joinBy !== 'number' || !Number.isSafeInteger(joinBy) ||
        joinBy <= now || joinBy > now + 65) throw invalid();
    return { provider, url, protocols: ['suisse.v1', `key.${token}`] };
  }
  if (provider === 'pyai') {
    const now = Date.now() / 1000;
    if ((url !== pyaiSocket && url !== `${pyaiSocket}?format=pcm16&rate=24000`) || !model || providerVoiceForModel(model) !== provider ||
        typeof token !== 'string' || !/^pyai_live_sess_[A-Za-z0-9_-]{1,4082}$/.test(token) ||
        typeof joinBy !== 'number' || !Number.isSafeInteger(joinBy) || joinBy <= now || joinBy > now + 60) throw invalid();
    return { provider, url, protocols: ['pyai.v1', `pyai-key.${token}`] };
  }
  if (provider === 'hamsa') {
    if (url !== hamsaOrigin || !model || providerVoiceForModel(model) !== provider || typeof token !== 'string' ||
        !/^ct_[!-~]{1,4093}$/.test(token) || typeof joinBy !== 'number' || !Number.isSafeInteger(joinBy) ||
        joinBy <= Date.now() / 1000) throw invalid();
    return { provider, token };
  }
  if (provider === 'orbitali') {
    if (!model || providerVoiceForModel(model) !== provider || typeof url !== 'string' || /[\s#\\]/.test(url) ||
        typeof token !== 'string' || !token || token.startsWith('orb_live_') || typeof joinBy !== 'number' ||
        !Number.isSafeInteger(joinBy) || joinBy <= Date.now() / 1000 || joinBy > Date.now() / 1000 + 65) throw invalid();
    let target: URL;
    try { target = new URL(url); } catch { throw invalid(); }
    if (target.protocol !== 'wss:' || !target.hostname.endsWith('.orbitali.ai') || target.port || target.username || target.password ||
        target.searchParams.getAll('token').length !== 1 || target.searchParams.get('token') !== token) throw invalid();
    return { provider, url, joinBy };
  }
  if (provider === 'telenow') {
    const sessionId = token;
    if (url !== telenowSocket || !model || providerVoiceForModel(model) !== provider || typeof sessionId !== 'string' ||
        !/^[!-~]{1,256}$/.test(sessionId) || /^vai_live_/i.test(sessionId) || typeof joinBy !== 'number' ||
        !Number.isSafeInteger(joinBy) || joinBy <= Date.now() / 1000) throw invalid();
    return { provider, url, sessionId, joinBy };
  }
  if (typeof value !== 'string' || !/^\S{1,8192}$/.test(value) || typeof expires_at !== 'number' ||
      !Number.isSafeInteger(expires_at) || expires_at <= Date.now() / 1000) throw invalid();

  // The upstream ticket authenticates the documented fixed Opper endpoint via a subprotocol.
  if (provider === 'opperai') {
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(value)) throw invalid();
    return { provider, url: 'wss://api.opper.ai/v3/realtime', protocols: [`opper-ticket.${value}`] };
  }
  if (typeof url !== 'string') throw invalid();
  if (provider === 'whissle') {
    if (url !== whissleBase || !model || providerVoiceForModel(model) !== provider || !/^[!-~]{1,4096}$/.test(value) || /^w[sp]k_/i.test(value)) throw invalid();
    return { provider, url, token: value };
  }
  if (provider === 'cartesia' || provider === 'smallestai') {
    if (!model || providerVoiceForModel(model) !== provider || !/^[!-~]{1,4096}$/.test(value)) throw invalid();
    if (provider === 'cartesia') {
      const base = `wss://api.cartesia.ai/v1/agents/websocket/${model.slice('cartesia/agents/'.length)}?cartesia_version=2026-08-14`;
      if (url !== base) throw invalid();
      const target = new URL(base);
      target.searchParams.set('access_token', value);
      return { provider, url: target.href };
    }
    const base = 'wss://api.smallest.ai/atoms/v1/agent/connect';
    if (!/^wct_[\w.-]+$/.test(value) || url !== `${base}?token=${encodeURIComponent(value)}`) throw invalid();
    return { provider, url: `${url}&input_audio_format=pcm_16000` };
  }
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
  const { transport, session_id, token: fishToken, livekit_url, expires_at: expiry, max_duration_seconds } = native;
  if (!target.hostname.endsWith('.livekit.cloud') && !target.hostname.endsWith('.fish.audio') && !target.hostname.endsWith('.fishaudio.com')) throw invalid();
  if (transport !== 'livekit' || fishToken !== value || livekit_url !== url || typeof session_id !== 'string' || !session_id || session_id.length > 256 ||
      typeof expiry !== 'string' || !Number.isFinite(Date.parse(expiry)) || Math.floor(Date.parse(expiry) / 1000) !== expires_at ||
      typeof max_duration_seconds !== 'number' || !Number.isSafeInteger(max_duration_seconds) || max_duration_seconds <= 0) throw invalid();
  return { provider, session: { transport, session_id, token: fishToken, livekit_url, expires_at: expiry, max_duration_seconds } };
}
