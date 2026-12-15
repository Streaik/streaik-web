import type { InstalledPlugin } from './agentPlugins.ts';

// Whole-plugin overrides are only needed for agent attachments, which are on by default.
export type ClientPluginOverrides = Record<string, false | string[]>;
export const pluginItemKey = (kind: 'mcp' | 'skill', name: string) => `${kind}:${name}`;

export function normalizeClientPluginOverrides(value: unknown): ClientPluginOverrides | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const entries = Object.entries(value).flatMap(([id, items]): [string, false | string[]][] => {
    if (!/^(?:[\da-f-]{36}|agent:[^:]+:[\da-f]{64})$/.test(id)) return [];
    if (items === false) return [[id, false]];
    if (!Array.isArray(items)) return [];
    const disabled = [...new Set(items.filter((item): item is string => typeof item === 'string' && /^(?:mcp|skill):[\s\S]{0,512}$/.test(item)))];
    return disabled.length ? [[id, disabled]] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function setClientPluginOverride(overrides: ClientPluginOverrides | undefined, id: string, value: false | string[] | undefined) {
  const next = { ...overrides };
  if (value === undefined) delete next[id];
  else next[id] = value;
  return Object.keys(next).length ? next : undefined;
}

export function projectClientPlugin(plugin: InstalledPlugin, override: false | string[] | undefined) {
  if (override === false) return { state: 'off' } as const;
  if (!override?.length) return { state: 'on', plugin } as const;
  const disabled = new Set(override);
  const skills = plugin.skills.filter(skill => !disabled.has(pluginItemKey('skill', skill.metadata.name)));
  const servers = plugin.servers.filter(([name]) => !disabled.has(pluginItemKey('mcp', name)));
  return skills.length === plugin.skills.length && servers.length === plugin.servers.length
    ? { state: 'on', plugin } as const
    : { state: 'partial', plugin: { ...plugin, skills, servers } } as const;
}
