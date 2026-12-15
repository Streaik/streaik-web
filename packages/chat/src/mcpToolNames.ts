// Keep this policy in sync with Streaik.Tools.McpToolNames. Only declarations use these aliases.
export type McpToolNameCandidate = { server: string; name: string; serverHint: string; digest: string };

export const mcpToolNameKey = (server: string, name: string) => `${server.length}:${server}${name}`;

export async function mcpToolNameDigest(source: string, name: string) {
  // The endpoint survives moving the same connection between direct registration and a package.
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(mcpToolNameKey(source, name)));
  return Array.from(new Uint8Array(hash, 0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
}

const maxLength = 64;
const valid = (name: string) => /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name) && !/[^A-Za-z0-9_-]/.test(name) && !name.startsWith('streaik_');
const clean = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, '_');
const base = (name: string) => {
  const value = clean(name).replace(/^_+|_+$/g, '');
  return !value ? 'tool' : (/^[A-Za-z_]/.test(value) && !value.startsWith('streaik_') ? value : `tool_${value}`).slice(0, maxLength);
};
const hint = (label: string) => clean(label.slice(label.lastIndexOf('/') + 1).replace(
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32}/gi, '',
)).replace(/^[_-]+|[_-]+$/g, '').slice(0, 24);
const append = (stem: string, suffix: string) => stem.slice(0, maxLength - suffix.length) + suffix;
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function allocateMcpToolNames(candidates: readonly McpToolNameCandidate[], reserved: Iterable<string> = []) {
  const pending = new Map<string, McpToolNameCandidate>();
  for (const item of [...candidates].sort((a, b) => compare(a.server, b.server) || compare(a.name, b.name) || compare(a.serverHint, b.serverHint))) {
    const key = mcpToolNameKey(item.server, item.name);
    if (!pending.has(key)) pending.set(key, item);
  }
  const used = new Set(reserved);
  const result = new Map<string, string>();
  function claim(getName: (item: McpToolNameCandidate) => string | undefined) {
    const groups = new Map<string, string | undefined>();
    for (const [key, item] of pending) if (!result.has(key)) {
      const name = getName(item);
      if (name) groups.set(name, groups.has(name) ? undefined : key);
    }
    for (const [name, key] of groups) if (key !== undefined && !used.has(name)) {
      used.add(name);
      result.set(key, name);
    }
  }
  claim(item => valid(item.name) ? item.name : undefined);
  claim(item => base(item.name));
  claim(item => hint(item.serverHint) ? append(base(item.name), `_${hint(item.serverHint)}`) : undefined);
  for (const [key, item] of pending) if (!result.has(key)) {
    const label = hint(item.serverHint);
    const stem = label ? append(base(item.name), `_${label}`) : base(item.name);
    let alias = append(stem, `_${item.digest}`);
    for (let index = 2; used.has(alias); index++) alias = append(stem, `_${item.digest}_${index}`);
    used.add(alias);
    result.set(key, alias);
  }
  return result;
}
