import { useLayoutEffect, useMemo, useReducer } from 'react';
import { activeKeyProviderId, createVault, unlockVault, validProviderKey, validProviderSettings } from './credentialVault';
import type { ProviderKeys, ProviderSettings, VaultData, VaultEncrypter } from './credentialVault';
import type { StoredMcpCredentials } from './mcpConfiguration';

export const vaultUnlockFailure = 'Could not unlock the vault. Check your password.';
const emptyData = (): VaultData => ({ providers: {}, mcp: {} });
type VaultSession = { state: 'session' } | { state: 'locked' } | { state: 'unlocked'; encrypt: VaultEncrypter; raw: string };

export function useCredentialVault(scope: string | undefined, storageKey: string | undefined) {
  const [, render] = useReducer(value => value + 1, 0);
  const vault = useMemo(() => {
    const stored = (): VaultSession => {
      try { if (storageKey && localStorage.getItem(storageKey) !== null) return { state: 'locked' }; }
      catch { /* Storage is unavailable. Creating a vault will report the error. */ }
      return { state: 'session' };
    };
    let session = stored();
    let data = emptyData();
    let notice = '';
    let busy = false;
    let providerRevision = 0;
    let generation = 0;
    let active = true;

    function forget(next: VaultSession = stored()) {
      generation++;
      session = next;
      data = emptyData();
      providerRevision++;
      notice = '';
    }

    async function run(action: (current: () => boolean) => Promise<boolean>, failure: string) {
      if (!active || !scope || !storageKey || busy) return false;
      const start = generation;
      const current = () => active && generation === start;
      busy = true; notice = ''; render();
      try { return await action(current); }
      catch { if (current()) notice = failure; return false; }
      finally { busy = false; if (active) render(); }
    }

    async function persist(next: VaultData, current: () => boolean, commit?: () => void) {
      if (session.state !== 'unlocked' || !storageKey) return false;
      const { raw, encrypt } = session;
      const encrypted = await encrypt(next);
      if (!current()) return false;
      if (localStorage.getItem(storageKey) !== raw) {
        forget(); notice = 'The vault changed in another tab. Unlock it again.';
        return false;
      }
      localStorage.setItem(storageKey, encrypted);
      try { commit?.(); }
      catch (error) {
        // Keep server metadata and encrypted credentials consistent if the metadata write fails.
        try { localStorage.setItem(storageKey, raw); } catch { forget(); }
        throw error;
      }
      session = { state: 'unlocked', encrypt, raw: encrypted };
      data = next;
      return true;
    }

    return {
      get state() { return session.state; },
      get busy() { return busy; },
      get notice() { return notice; },
      get providerRevision() { return providerRevision; },
      providerKeys: (): ProviderKeys => active ? data.providers : {},
      providerSettings: (): ProviderSettings => active ? data.providerSettings ?? {} : {},
      getMcp: (binding: string) => active && session.state === 'unlocked' && Object.hasOwn(data.mcp, binding) ? data.mcp[binding] : undefined,
      changeMcp(binding: string, value?: StoredMcpCredentials, commit?: () => void) {
        if (session.state !== 'unlocked') return Promise.resolve(false);
        return run(async current => {
          const mcp = { ...data.mcp };
          if (value) mcp[binding] = value;
          else delete mcp[binding];
          return persist({ ...data, mcp }, current, commit);
        }, 'Could not update the encrypted vault. MCP credentials were not changed.');
      },
      changeProvider(id: string, value?: string, settings?: Record<string, string>) {
        if (session.state === 'locked' || !activeKeyProviderId(id)) return Promise.resolve(false);
        if (value !== undefined && !validProviderKey(value)) {
          notice = 'Enter a nonempty provider key without spaces.'; render(); return Promise.resolve(false);
        }
        if (settings && !validProviderSettings(settings)) {
          notice = 'Enter a value for each required provider field without commas.'; render(); return Promise.resolve(false);
        }
        return run(async current => {
          const providers = { ...data.providers };
          const providerSettings = { ...data.providerSettings };
          if (value === undefined) delete providers[id];
          else Object.defineProperty(providers, id, { value, enumerable: true, configurable: true });
          if (value === undefined) delete providerSettings[id];
          else if (settings && Object.keys(settings).length)
            Object.defineProperty(providerSettings, id, { value: { ...settings }, enumerable: true, configurable: true });
          const next = { ...data, providers, providerSettings };
          if (session.state === 'unlocked' && !await persist(next, current)) return false;
          data = next; providerRevision++;
          notice = value === undefined ? 'Provider key removed.' : 'Provider key saved.';
          return true;
        }, 'Could not update the encrypted vault. Provider keys were not changed.');
      },
      enable(password: string, repeat: FormDataEntryValue | null) {
        if (session.state !== 'session') return Promise.resolve(false);
        if (password.length < 12 || password !== repeat) {
          notice = 'Enter a matching password of at least 12 characters.'; render(); return Promise.resolve(false);
        }
        return run(async current => {
          const encrypt = await createVault(password, scope!);
          const raw = await encrypt(data);
          if (!current()) return false;
          if (localStorage.getItem(storageKey!) !== null) {
            forget({ state: 'locked' }); notice = 'An existing vault was found. Unlock it first.'; return false;
          }
          localStorage.setItem(storageKey!, raw);
          session = { state: 'unlocked', encrypt, raw };
          return true;
        }, 'Could not enable encrypted storage. Use HTTPS or localhost and allow browser storage.');
      },
      unlock(password: string, signal?: AbortSignal) {
        if (session.state !== 'locked') return Promise.resolve(false);
        return run(async current => {
          const raw = localStorage.getItem(storageKey!);
          if (!raw) throw new Error('Missing vault.');
          const unlocked = await unlockVault(raw, password, scope!);
          if (signal?.aborted || !current()) return false;
          if (localStorage.getItem(storageKey!) !== raw) {
            forget(); notice = 'The vault changed in another tab. Unlock it again.'; return false;
          }
          data = unlocked.data; providerRevision++;
          session = { state: 'unlocked', encrypt: unlocked.encrypt, raw };
          return true;
        }, vaultUnlockFailure);
      },
      lock() { if (session.state === 'unlocked') { forget({ state: 'locked' }); render(); } },
      erase: () => run(async () => {
        localStorage.removeItem(storageKey!);
        forget({ state: 'session' }); notice = 'Encrypted vault erased.';
        return true;
      }, 'Could not erase the vault.'),
      forget() { forget(); render(); },
      attach() {
        active = true;
        function changed(event: StorageEvent) {
          if (event.key !== storageKey && event.key !== null) return;
          const next = stored();
          if (session.state === 'session' && next.state === 'session') return;
          forget(next); render();
        }
        if (storageKey) window.addEventListener('storage', changed);
        return () => {
          if (storageKey) window.removeEventListener('storage', changed);
          active = false; forget();
        };
      },
    };
  }, [scope, storageKey]);
  useLayoutEffect(() => vault.attach(), [vault]);
  return vault;
}

export type CredentialVault = ReturnType<typeof useCredentialVault>;
