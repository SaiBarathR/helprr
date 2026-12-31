'use client';

import { useQueries } from '@tanstack/react-query';
import { jsonFetcher } from '@/lib/query-fetch';
import type { DownloadClient } from '@/types';

const CHECK_TIMEOUT_MS = 10_000;
const APP = { SONARR: 'Sonarr', RADARR: 'Radarr', LIDARR: 'Lidarr' } as const;
const API = { SONARR: 'sonarr', RADARR: 'radarr', LIDARR: 'lidarr' } as const;
const names = new Intl.ListFormat('en', { type: 'conjunction' });

/** Where a torrent is: the app that queued it, and the name that app gives its download client. */
export interface ArrDownload {
  service: keyof typeof APP;
  instanceId?: string | null;
  instanceLabel?: string;
  client?: string | null;
}

/** What an app does with the data on these clients; not `sure` when its settings couldn't be read. */
interface ArrDeletes {
  app: string;
  clients: string[];
  sure: boolean;
}

/**
 * Arr takes a blocklisted download out of its client by itself when Remove Completed and Remove
 * Failed are both on, whatever the person chose. Asked afresh each time `enabled` turns on.
 */
export function useArrDeletesData(downloads: ArrDownload[], enabled: boolean) {
  const instances = [...new Map(downloads.map((download) => [`${download.service}:${download.instanceId ?? ''}`, download])).values()];
  const queries = useQueries({
    queries: instances.map(({ service, instanceId }) => ({
      queryKey: ['arr-deletes-data', service, instanceId ?? null],
      queryFn: () => jsonFetcher<DownloadClient[]>(`/api/${API[service]}/downloadclient`, instanceId ?? undefined)({ signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) }),
      enabled,
      retry: false,
      staleTime: 0,
      gcTime: 0,
      networkMode: 'always' as const,
      refetchOnWindowFocus: false,
    })),
  });
  const checking = enabled && queries.some((query) => query.isFetching);

  const deletes: ArrDeletes[] = [];
  if (!checking) {
    for (const { service, instanceId, instanceLabel, client } of downloads) {
      const query = queries[instances.findIndex((entry) => entry.service === service && (entry.instanceId ?? '') === (instanceId ?? ''))];
      // Not asked yet. An answer stays while the choice is carried out.
      if (!query.isFetched) continue;
      const settings = query.data?.find((entry) => entry.name === client);
      if (settings && !(settings.removeCompletedDownloads === true && settings.removeFailedDownloads === true)) continue;
      const app = APP[service];
      // Two instances often call their clients the same.
      const several = instances.filter((entry) => entry.service === service).length > 1;
      const name = `${client ?? 'the download client'}${several && instanceLabel ? ` (${instanceLabel})` : ''}`;
      const known = deletes.find((entry) => entry.app === app && entry.sure === !!settings);
      if (!known) deletes.push({ app, clients: [name], sure: !!settings });
      else if (!known.clients.includes(name)) known.clients.push(name);
    }
  }
  return { checking, apps: [...new Set(downloads.map(({ service }) => APP[service]))], deletes };
}

/** Says so before a blocklist takes data the person chose to keep. The choice stays theirs. */
export function ArrDeletesDataWarning({ state, several = false }: {
  state: ReturnType<typeof useArrDeletesData>;
  /** The choice covers more than one torrent. */
  several?: boolean;
}) {
  if (state.checking) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Checking whether {names.format(state.apps)} {state.apps.length > 1 ? 'delete the data themselves' : 'deletes the data itself'}…
      </p>
    );
  }
  return state.deletes.map(({ app: by, clients, sure }) => (sure ? (
    <p key={`${by}-sure`} role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-red-400 light:text-red-800">
      If {several ? 'a' : 'the'} torrent has finished seeding, {by} deletes it and its data when it blocklists the release: Remove Completed and Remove Failed are both on for {names.format(clients)}.
    </p>
  ) : (
    <p key={`${by}-unsure`} role="status" className="text-xs text-amber-600 dark:text-amber-500">
      Helprr couldn&apos;t check whether {by} deletes the data itself. It does for a torrent that has finished seeding when Remove Completed and Remove Failed are both on for {names.format(clients)}.
    </p>
  )));
}
