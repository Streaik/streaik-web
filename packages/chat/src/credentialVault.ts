import { isObject, parseMcpCredentials } from './mcpConfiguration.ts';
import type { StoredMcpCredentials } from './mcpConfiguration.ts';

const encoder = new TextEncoder();
const iterations = 600_000;
const version = 2;
const maxVaultLength = 2_000_000;
type Bytes = Uint8Array<ArrayBuffer>;
type Cipher = { salt: Bytes; key: CryptoKey };
function encode(value: Bytes) {
  let binary = '';
  for (let start = 0; start < value.length; start += 0x8000) binary += String.fromCharCode(...value.subarray(start, start + 0x8000));
  return btoa(binary);
}
const decode = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
const associatedData = (scope: string, revision: number) => encoder.encode(
  `streaik/${revision === 1 ? 'provider-keys' : 'credential-vault'}/${revision}\n${scope}`);

export type ProviderKeys = Partial<Record<string, string>>;
export type ProviderSettings = Partial<Record<string, Record<string, string>>>;
export type VaultData = { providers: ProviderKeys; providerSettings?: ProviderSettings; mcp: Record<string, StoredMcpCredentials> };
export type VaultEncrypter = (data: VaultData) => Promise<string>;

export function validProviderId(id: string) {
  return /^[a-z0-9_-]+$/.test(id) && id !== 'echo';
}

export function activeKeyProviderId(id: string) {
  return validProviderId(id) && id !== 'xai' && id !== 'spacexai';
}

export function validProviderKey(value: string) {
  return value.length <= 4096 && /^[!-~]+$/.test(value);
}

export function validProviderSettings(value: Record<string, unknown>): value is Record<string, string> {
  return Object.entries(value).every(([name, setting]) => /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) &&
    typeof setting === 'string' && setting.trim() === setting && /^[ -~]{1,256}$/.test(setting) && !setting.includes(','));
}

async function derive(passphrase: string, salt: Bytes): Promise<Cipher> {
  const material = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations, salt }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { salt, key };
}

async function seal(cipher: Cipher, data: VaultData, scope: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: associatedData(scope, version) },
    cipher.key, encoder.encode(JSON.stringify(data)));
  const raw = JSON.stringify({ version, salt: encode(cipher.salt), iv: encode(iv), ciphertext: encode(new Uint8Array(encrypted)) });
  if (raw.length > maxVaultLength) throw new Error('Vault is too large.');
  return raw;
}

function encryptWith(cipher: Cipher, scope: string): VaultEncrypter {
  return data => seal(cipher, data, scope);
}

export async function createVault(passphrase: string, scope: string) {
  if (passphrase.length < 12 || passphrase.length > 256) throw new Error('Use a password of 12–256 characters.');
  return encryptWith(await derive(passphrase, crypto.getRandomValues(new Uint8Array(16))), scope);
}

export async function unlockVault(raw: string, passphrase: string, scope: string) {
  // Refuse malformed or unexpectedly large values before deriving a key.
  if (!raw || raw.length > maxVaultLength || passphrase.length > 256) throw new Error('Invalid vault.');
  const record = JSON.parse(raw);
  if ((record?.version !== 1 && record?.version !== version) || typeof record.salt !== 'string' || typeof record.iv !== 'string' ||
      typeof record.ciphertext !== 'string') throw new Error('Invalid vault.');
  const salt = decode(record.salt), iv = decode(record.iv), ciphertext = decode(record.ciphertext);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) throw new Error('Invalid vault.');
  const cipher = await derive(passphrase, salt);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: associatedData(scope, record.version) }, cipher.key, ciphertext);
  const decoded: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  if (!isObject(decoded)) throw new Error('Invalid vault.');
  const providers = record.version === 1 ? decoded : decoded.providers;
  const mcp = record.version === 1 ? {} : decoded.mcp;
  if (!isObject(providers) || !isObject(mcp)) throw new Error('Invalid vault.');
  const entries: [string, string][] = [];
  for (const [id, key] of Object.entries(providers)) {
    if (!validProviderId(id) || typeof key !== 'string' || !validProviderKey(key)) throw new Error('Invalid vault.');
    if (activeKeyProviderId(id)) entries.push([id, key]);
  }
  const servers = Object.entries(mcp).map(([id, value]) => {
    const credentials = parseMcpCredentials(value);
    if (!id.startsWith('[') || id.length > 16384 || !credentials) throw new Error('Invalid vault.');
    return [id, credentials] as const;
  });
  const savedSettings = record.version !== 1 ? decoded.providerSettings : undefined;
  if (savedSettings !== undefined && !isObject(savedSettings)) throw new Error('Invalid vault.');
  const providerSettings = Object.fromEntries(entries.flatMap(([id]) => {
    const value = savedSettings && Object.hasOwn(savedSettings, id) ? savedSettings[id] : undefined;
    if (value === undefined) return [];
    if (!isObject(value) || !validProviderSettings(value)) throw new Error('Invalid vault.');
    return [[id, value]];
  }));
  // Ignore retired entries without reassigning credentials or rewriting the vault on unlock.
  return { data: { providers: Object.fromEntries(entries), mcp: Object.fromEntries(servers),
      ...(Object.keys(providerSettings).length > 0 && { providerSettings }) },
    encrypt: encryptWith(cipher, scope) };
}
