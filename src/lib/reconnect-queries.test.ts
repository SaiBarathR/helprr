import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { refreshAfterReconnect, refreshAfterRestart } from './reconnect-queries';
describe('reconnect scheduling', () => {
  it('starts foreground reads first and bounds the burst', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const started: string[] = [];
    const releases: Array<() => void> = [];
    const unsubscribers = ['other1','other2','other3','other4','radarr','me'].map((name) => {
      client.setQueryData([name], []);
      const observer = new QueryObserver(client, { queryKey: [name], queryFn: async () => { started.push(name); await new Promise<void>((resolve) => releases.push(resolve)); return []; }, staleTime: Infinity });
      return observer.subscribe(() => {});
    });
    await client.invalidateQueries({ refetchType: 'none' });
    const controller = new AbortController();
    const pending = refreshAfterReconnect(client, '/movies', controller.signal);
    await vi.waitFor(() => expect(started).toHaveLength(4));
    expect(started.slice(0, 2).sort()).toEqual(['me', 'radarr']);
    controller.abort();
    releases.forEach((release) => release());
    await pending;
    expect(started).toHaveLength(4);
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    client.clear();
  });

  it('skips a query that asks not to be re-run on reconnect', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const started: string[] = [];
    const unsubscribers = [['release-search', false], ['radarr', undefined]].map(([name, refetchOnReconnect]) => {
      client.setQueryData([name], []);
      const observer = new QueryObserver(client, {
        queryKey: [name],
        queryFn: async () => { started.push(String(name)); return []; },
        staleTime: Infinity,
        meta: refetchOnReconnect === false ? { refetchOnReconnect: false } : undefined,
      });
      return observer.subscribe(() => {});
    });
    await client.invalidateQueries({ refetchType: 'none' });
    await refreshAfterReconnect(client, '/movies', new AbortController().signal);
    expect(started).toEqual(['radarr']);
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    client.clear();
  });

  it('asks again for fresh-looking data after a restart, but not for data kept for good', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const started: string[] = [];
    const unsubscribers = ([['release-search', 60_000, false], ['radarr', 60_000], ['layouts', Infinity]] as const).map(([name, staleTime, refetchOnReconnect]) => {
      client.setQueryData([name], []);
      const observer = new QueryObserver(client, {
        queryKey: [name],
        queryFn: async () => { started.push(name); return []; },
        staleTime,
        meta: refetchOnReconnect === false ? { refetchOnReconnect: false } : undefined,
      });
      return observer.subscribe(() => {});
    });
    await refreshAfterRestart(client, '/movies');
    expect(started).toEqual(['radarr']);
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    client.clear();
  });
});
