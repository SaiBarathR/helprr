'use client';

import { useQuery } from '@tanstack/react-query';
import { ApiError, withInstanceQuery } from '@/lib/query-fetch';

const MAX_NAMED = 3;
const CHECK_TIMEOUT_MS = 10_000;

/**
 * Which other torrents use the files a delete would take, asked afresh each time `enabled`
 * turns on. `instanceId` is the qBittorrent they are in, or "all" when that isn't known.
 */
export function useSharedFiles(hashes: string[], instanceId: string | undefined, enabled: boolean) {
  const query = useQuery({
    queryKey: ['torrents', 'shared-files', instanceId ?? 'default', hashes],
    queryFn: async ({ signal }) => {
      const controller = new AbortController();
      const stop = () => controller.abort();
      signal.addEventListener('abort', stop);
      const timer = setTimeout(stop, CHECK_TIMEOUT_MS);
      try {
        const res = await fetch(withInstanceQuery('/api/qbittorrent/shared-files', instanceId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hashes }),
          signal: controller.signal,
        });
        if (!res.ok) throw new ApiError(res.status, 'Failed to compare torrent files');
        return (await res.json()) as { names: string[]; complete: boolean };
      } finally {
        clearTimeout(timer);
      }
    },
    enabled: enabled && hashes.length > 0,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    // Offline it fails and says so, rather than waiting without a word.
    networkMode: 'always',
    refetchOnWindowFocus: false,
  });
  return {
    // A look still under way when the files are to be kept after all holds nothing up.
    checking: enabled && query.isFetching,
    failed: query.isError || query.data?.complete === false,
    names: query.data?.names ?? [],
  };
}

/** Says so before a delete takes files other torrents use. The delete stays the person's choice. */
export function SharedFilesWarning({ shared }: { shared: ReturnType<typeof useSharedFiles> }) {
  const { checking, failed, names } = shared;
  if (checking) return <p role="status" className="text-xs text-muted-foreground">Checking whether other torrents use these files…</p>;
  const unsure = failed && (
    <p role="status" className="text-xs text-amber-600 dark:text-amber-500">
      Helprr couldn&apos;t check whether {names.length > 0 ? 'more' : 'other'} torrents use these files. Any that do will lose them.
    </p>
  );
  if (names.length === 0) return unsure || null;
  const more = names.length - MAX_NAMED;
  return (
    <>
    <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs">
      <p className="font-medium text-red-400 light:text-red-800">
        {names.length === 1 ? 'Another torrent uses these files and will lose them:' : `${names.length} other torrents use these files and will lose them:`}
      </p>
      <ul className="mt-1.5 list-disc space-y-1 pl-4">
        {names.slice(0, MAX_NAMED).map((name, index) => <li key={index} className="break-words [overflow-wrap:anywhere]">{name}</li>)}
        {more > 0 && <li>and {more} more</li>}
      </ul>
    </div>
    {unsure}
    </>
  );
}
