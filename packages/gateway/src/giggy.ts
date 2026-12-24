export const giggyUuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const giggySttSocket = 'wss://api.giggy.ai/v1/audio/transcriptions';
export const giggyTtsSocket = (voice: string) => `wss://api.giggy.ai/v1/text-to-speech/${voice}/stream-input`;
export const giggyProtocols = (token: string) => ['giggy-auth', `giggy-token.${token}`];

export function validGiggyToken(token: unknown, expiry: unknown): token is string {
  const now = Date.now() / 1000;
  return typeof token === 'string' && !token.startsWith('giggy_sk_') && /^[!#$%&'*+.^_`|~\w-]{1,4096}$/.test(token) &&
    typeof expiry === 'number' && Number.isSafeInteger(expiry) && expiry > now && expiry <= now + 65;
}
