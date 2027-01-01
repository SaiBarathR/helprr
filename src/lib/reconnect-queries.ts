import type { QueryClient } from '@tanstack/react-query';

/**
 * The server answers again after a restart (no `online` event): what is on screen
 * may be a saved copy however new it looks, so it counts as stale first. Not data
 * that is loaded once and kept (staleTime Infinity).
 */
export async function refreshAfterRestart(client: QueryClient, pathname: string): Promise<void> {
  await client.invalidateQueries({
    type: 'active',
    refetchType: 'none',
    predicate: (query) => query.meta?.refetchOnReconnect !== false
      && !query.observers.some((observer) => observer.options.staleTime === Infinity),
  });
  await refreshAfterReconnect(client, pathname, new AbortController().signal);
}

/**
 * "Retry" on the saved-data notice: reads everything on screen again. Not a query marked
 * meta.refetchOnReconnect: false: that is a form with unsaved changes, which new data would
 * replace, or an interactive search, which asks every indexer.
 */
export async function retrySavedData(client: QueryClient): Promise<void> {
  await client.invalidateQueries({ refetchType: 'active', predicate: (query) => query.meta?.refetchOnReconnect !== false });
}

export async function refreshAfterReconnect(client: QueryClient, pathname: string, signal: AbortSignal): Promise<void> {
  const route = pathname.split('/')[1];
  const foreground = ({ movies: 'radarr', series: 'sonarr', music: 'lidarr', torrents: 'torrents', jellyfin: 'jellyfin', anime: 'anime' } as Record<string, string>)[route] ?? route;
  // A query marked meta.refetchOnReconnect: false (an interactive search,
  // which asks every indexer) is never re-run behind the user.
  const queries = client.getQueryCache().findAll({
    type: 'active',
    stale: true,
    predicate: (query) => query.meta?.refetchOnReconnect !== false,
  });
  queries.sort((a, b) => Number(b.queryKey[0] === foreground || b.queryKey[0] === 'me') - Number(a.queryKey[0] === foreground || a.queryKey[0] === 'me'));
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, queries.length) }, async () => {
    while (cursor < queries.length && !signal.aborted) {
      const query = queries[cursor++];
      await client.refetchQueries({ queryKey: query.queryKey, exact: true, type: 'active' }, { cancelRefetch: false });
      if (cursor < queries.length && !signal.aborted) await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, 150);
        signal.addEventListener('abort', done, { once: true });
      });
    }
  }));
}
