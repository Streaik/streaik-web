import { useEffect, useState } from 'react';
import type { HostedPlugin } from '@streaik/gateway';
import { importPluginZip } from './agentPlugins';
import type { InstalledPlugin } from './agentPlugins';

const empty: InstalledPlugin[] = [];

export function useEmbeddedAgentPlugins(archives: readonly HostedPlugin[]) {
  const [loaded, setLoaded] = useState<{ archives: readonly HostedPlugin[]; plugins: InstalledPlugin[] }>();
  useEffect(() => {
    if (!archives.length) return;
    const controller = new AbortController();
    void (async () => {
      const plugins: InstalledPlugin[] = [];
      for (const archive of archives) {
        if (controller.signal.aborted) return;
        try {
          const binary = atob(archive.data);
          const bytes = Uint8Array.from(binary, value => value.charCodeAt(0));
          const plugin = await importPluginZip(new Blob([bytes]), controller.signal);
          const binding = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
          const revision = Array.from(binding, value => value.toString(16).padStart(2, '0')).join('');
          plugins.push({ ...plugin, id: `agent:${plugin.manifest.name}:${revision}`, revision });
        } catch { /* Skip invalid archives without affecting other plugins. */ }
      }
      if (!controller.signal.aborted) setLoaded({ archives, plugins });
    })();
    return () => controller.abort();
  }, [archives]);
  return { plugins: loaded?.archives === archives ? loaded.plugins : empty, loading: archives.length > 0 && loaded?.archives !== archives };
}
