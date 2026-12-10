import { useEffect, useMemo, useState } from 'react';
import { fetchMcpCatalog, filterMcpCatalog, mergeMcpCatalogs } from './mcp';
import type { McpCatalogServer, McpOptions } from './mcp';
type RegistryPage = Awaited<ReturnType<typeof fetchMcpCatalog>>;
type RegistryState = { url?: string; pages: RegistryPage[]; failed: boolean };

export const backgroundMcpLookupPageLimit = 8;

export function mcpArtworkUrls(server: McpCatalogServer | undefined, scheme: 'light' | 'dark') {
  const icons = server?.icons ?? [];
  return [...icons.filter(icon => icon.theme === scheme), ...icons.filter(icon => !icon.theme)].map(icon => icon.src);
}

function emptyRegistry(url?: string): RegistryState {
  return { url, pages: [], failed: false };
}

const emptyHosts: ReadonlyMap<string, RegistryPage | null> = new Map();

function useHostCatalogs(urls: readonly string[], enabled: boolean) {
  const [revision, refresh] = useState(0);
  const key = JSON.stringify(urls);
  const [state, setState] = useState({ key, revision, results: emptyHosts });
  const results = state.key === key && state.revision === revision ? state.results : emptyHosts;
  useEffect(() => {
    // The dependency uses the complete URL set so a fast host finishing doesn't abort a slower one.
    if (!enabled || key === '[]') return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]);
    function settle(url: string, page: RegistryPage | null) {
      if (!controller.signal.aborted) setState(current => ({ key, revision, results: new Map([
        ...(current.key === key && current.revision === revision ? current.results : emptyHosts), [url, page],
      ]) }));
    }
    for (const url of JSON.parse(key) as string[])
      void fetchMcpCatalog(new URL(url), signal).then(page => settle(url, page), () => settle(url, null));
    return () => controller.abort();
  }, [enabled, key, revision]);

  const servers = useMemo(() => (JSON.parse(key) as string[]).flatMap(url => results.get(url)?.servers ?? []), [key, results]);
  return {
    servers,
    loading: enabled && results.size < urls.length,
    failed: [...results.values()].some(page => page === null),
    refresh: () => refresh(version => version + 1),
  };
}

export function useMcpRegistry(options: McpOptions | undefined, opened: boolean,
  lookingUp?: readonly { endpoint: string }[], lookupPageLimit = Infinity) {
  const url = options?.registryUrl?.href;
  const hostUrls = [...new Set(options?.hostRegistryUrls?.map(host => host.href).filter(host => host !== url))];
  const hosts = useHostCatalogs(hostUrls, opened || !!lookingUp?.length);
  const [registry, setRegistry] = useState(() => emptyRegistry(url));
  const [requestedPages, setRequestedPages] = useState(1);
  const current = registry.url === url ? registry : emptyRegistry(url);
  if (current !== registry) {
    setRegistry(current);
    setRequestedPages(1);
  }

  const { pages, failed } = current;
  const filter = options?.filterRegistryRemote;
  const hostServers = useMemo(() => filterMcpCatalog(hosts.servers, filter), [hosts.servers, filter]);
  const byEndpoint = useMemo(() => {
    const matches = new Map<string, McpCatalogServer>();
    for (const server of mergeMcpCatalogs(hostServers, filterMcpCatalog(pages.flatMap(page => page.servers), filter))) {
      for (const { endpoint } of server.remotes) matches.set(endpoint, server);
    }
    return matches;
  }, [pages, filter, hostServers]);

  const cursor = pages.at(-1)?.cursor;
  const exhausted = pages.length > 0 && (!cursor || pages.findIndex(page => page.cursor === cursor) < pages.length - 1);
  const needsRegistryPage = opened && requestedPages > pages.length && !exhausted;
  const needsMatch = !!lookingUp?.some(({ endpoint }) => !byEndpoint.has(endpoint));
  const canFetch = !!url && !failed && !exhausted;
  const lookupPaging = canFetch && needsMatch && pages.length < lookupPageLimit;
  const lookupLoading = needsMatch && (lookupPaging || hosts.loading);
  const fetching = canFetch && (needsRegistryPage || lookupPaging);

  useEffect(() => {
    if (!fetching || !url) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]);
    void fetchMcpCatalog(new URL(url), signal, cursor).then(page => {
      if (!controller.signal.aborted) setRegistry({ url, pages: [...pages, page], failed: false });
    }, () => {
      if (!controller.signal.aborted) setRegistry({ url, pages, failed: true });
    });
    return () => controller.abort();
  }, [url, pages, cursor, fetching]);

  // Background lookup can go further than the pages the user has opened in the Registry tab.
  const visiblePages = Math.min(requestedPages, pages.length);
  const servers = useMemo(() => mergeMcpCatalogs(hostServers,
    filterMcpCatalog(pages.slice(0, visiblePages).flatMap(page => page.servers), filter)), [pages, visiblePages, filter, hostServers]);

  return {
    servers, byEndpoint, configured: !!url || hostUrls.length > 0, lookupLoading, lookupFailed: failed || hosts.failed,
    loading: opened && hosts.loading || needsRegistryPage && fetching,
    error: needsRegistryPage && failed || opened && hosts.failed && !hosts.loading && !servers.length && !fetching,
    hasMore: visiblePages < pages.length || (pages.length > 0 && !exhausted),
    loadMore() {
      setRequestedPages(visiblePages + 1);
      if (failed && visiblePages === pages.length) setRegistry({ ...current, failed: false });
    },
    refresh() {
      setRegistry(emptyRegistry(url));
      setRequestedPages(1);
      hosts.refresh();
    },
  };
}
