import { Switch } from '@streaik/themes';
import { useEffect, useMemo, useRef, useState } from 'react';
import { importPluginZip, matchesPlugin, pluginTitle } from './agentPlugins';
import type { AgentPlugin, InstalledPlugin } from './agentPlugins';
import { attachPluginArchive, isPluginArchive } from './chatHostedPlugins';
import type { JsonObject, JsonValue } from './agentDefinition';
import type { AgentPluginsPatch } from './agentPluginTools';
import { ChatExecutionField } from './ChatExecutionField';
import { useAppTranslation } from './i18n';

const empty: readonly JsonValue[] = [];
const archives = (tool?: JsonObject): readonly JsonValue[] => Array.isArray(tool?.plugins) ? tool.plugins : empty;

export function AgentPluginFields({ active, tools, installed, onBusyChange, onChange }: {
  active: boolean; tools: readonly JsonObject[]; installed: readonly InstalledPlugin[]; onBusyChange: (value: boolean) => void;
  onChange: (patch: AgentPluginsPatch, slot?: number) => void;
}) {
  const { t } = useAppTranslation();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [packages, setPackages] = useState(() => new Map<JsonValue, AgentPlugin | undefined>());
  const mounted = useRef(false);
  const packing = useRef(false);
  const entries = useMemo(() => tools.flatMap((tool, slot) => archives(tool).map((entry, index) => ({ entry, slot, index }))), [tools]);
  const inspecting = entries.some(({ entry }) => !packages.has(entry));

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!active || !inspecting) return;
    let cancelled = false;
    void Promise.all(entries.filter(({ entry }) => !packages.has(entry)).map(async ({ entry }) => {
      try {
        if (isPluginArchive(entry)) return [entry, await importPluginZip(new Blob([Uint8Array.from(atob(entry.data), c => c.charCodeAt(0))]))] as const;
      } catch { /* Keep unreadable snapshots removable without discarding them on save. */ }
      return [entry, undefined] as const;
    })).then(results => { if (!cancelled) setPackages(current => new Map([...current, ...results])); });
    return () => { cancelled = true; };
  }, [active, entries, inspecting, packages]);

  async function attach(plugin: InstalledPlugin) {
    if (packing.current) return;
    packing.current = true;
    setError('');
    setBusy(true);
    onBusyChange(true);
    try {
      const archive = await attachPluginArchive(plugin, entries.map(({ entry }) => entry).filter(isPluginArchive));
      if (mounted.current) {
        setPackages(current => new Map(current).set(archive, plugin));
        onChange({ plugins: [...archives(tools[0]), archive] });
      }
    } catch (issue) {
      if (mounted.current) setError(issue instanceof Error ? issue.message : 'Could not attach this plugin.');
    } finally {
      packing.current = false;
      if (mounted.current) { setBusy(false); onBusyChange(false); }
    }
  }

  if (!active) return null;
  const execution = tools.every(tool => tool.execution === tools[0]?.execution) ? tools[0]?.execution : undefined;
  const unsupported = tools.some(tool => tool.plugins != null && !Array.isArray(tool.plugins));
  const disabled = inspecting || busy || unsupported;
  const saved = entries.map(({ entry, slot, index }, position) => ({ slot, index, position, plugin: packages.get(entry) }));
  const installedRows = installed.filter(plugin => !saved.some(row => row.plugin?.manifest.name === plugin.manifest.name));
  const matches = (plugin: AgentPlugin | undefined) => !plugin || matchesPlugin(plugin, query.trim());
  const savedRows = saved.filter(row => matches(row.plugin));
  const availableRows = installedRows.filter(matches);
  const row = (key: string, name: string, selected: boolean, change: () => void) => <div className="agent-skill-row" key={key}>
    <div className="chat-tool-switches"><Switch label={name} checked={selected} disabled={disabled} onCheckedChange={checked => {
      setError('');
      if (checked !== selected) change();
    }} /></div>
  </div>;
  return <>
    <div className="agent-skills-toolbar">
      <ChatExecutionField value={execution === 'server' ? 'hosted' : execution === 'client' ? 'client' : undefined}
        disabled={disabled} onChange={mode => onChange({ execution: mode === 'hosted' ? 'server' : mode === 'client' ? 'client' : undefined })} />
      <input type="search" className="ui-input agent-input" aria-label={t('Search plugins')} placeholder={t('Search...')}
        value={query} onChange={event => setQuery(event.currentTarget.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} />
    </div>
    <section className="agent-field-group" aria-label={t('Plugins')}>
      {busy && <p role="status">{t('Preparing plugin archive…')}</p>}
      {unsupported ? <p>{t('This agent has an unsupported plugins format.')}</p> : inspecting ? <p role="status">{t('Loading…')}</p> : <>
        {savedRows.map(({ slot, index, position, plugin }) => row(`saved:${slot}:${index}`,
          plugin ? pluginTitle(plugin.manifest) : t('Saved plugin {{number}}', { number: position + 1 }), true,
          () => onChange({ plugins: archives(tools[slot]).filter((_, i) => i !== index) }, slot)))}
        {availableRows.map(plugin => row(plugin.id, pluginTitle(plugin.manifest), false, () => void attach(plugin)))}
        {!savedRows.length && !availableRows.length && <p>{t(query.trim() ? 'No matching plugins.' : 'No plugins installed.')}</p>}
      </>}
      {error && <p className="chat-error" role="alert">{t(error)}</p>}
    </section>
  </>;
}
