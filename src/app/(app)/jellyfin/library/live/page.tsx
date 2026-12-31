'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { jsonFetcher } from '@/lib/query-fetch';
import { queryKeys } from '@/lib/query-keys';
import { JellyfinLinkPage } from '@/components/jellyfin-streaming/jellyfin-link-prompt';
import { WatchTopBar } from '@/components/jellyfin-streaming/watch-top-bar';
import { CatalogRail } from '@/components/jellyfin-streaming/catalog-rail';
import { useJellyfinPlaybackState } from '@/components/jellyfin-streaming/playback-provider';
import { jellyfinPosterUrl } from '@/lib/jellyfin-playback/image';
import { PageSpinner } from '@/components/ui/page-spinner';
import { ErrorState } from '@/components/ui/error-state';
import { FadeInImage } from '@/components/media/fade-in-image';
import type { LiveTvResponse } from '@/types/jellyfin-streaming';
import type { JellyfinItem } from '@/types/jellyfin';
import { formatTime } from '@/lib/date-format';

function formatGuideTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return formatTime(date);
}

const REFRESH_MS = 5 * 60_000;

function onNow(program: { StartDate?: string; EndDate?: string } | undefined, now: number): boolean {
  if (!program) return false;
  const start = Date.parse(program.StartDate ?? '');
  const end = Date.parse(program.EndDate ?? '');
  return !(start > now) && !(end <= now);
}

/** The current time, moving on every half minute and when the app is reopened. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return now;
}

export default function LiveTvPage() {
  const playback = useJellyfinPlaybackState();
  const clock = useNow();
  const query = useQuery({
    queryKey: queryKeys.jellyfinLive(),
    queryFn: jsonFetcher<LiveTvResponse>('/api/jellyfin/catalog/live'),
    // The guide moves on while the page is open. Not asked for in the background.
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
  });

  const programByChannel = useMemo(() => {
    const map = new Map<string, JellyfinItem[]>();
    for (const program of query.data?.programs ?? []) {
      const channelId = program.ChannelId;
      if (!channelId) continue;
      const list = map.get(channelId) ?? [];
      list.push(program);
      map.set(channelId, list);
    }
    return map;
  }, [query.data?.programs]);

  if (query.isPending && !query.data) return <PageSpinner />;
  if (query.isError && !query.data) return <ErrorState message="Couldn't load Live TV." onRetry={() => void query.refetch()} />;
  if (query.data?.linked === false) return <JellyfinLinkPage title="Live TV" />;

  const channels = query.data?.channels ?? [];
  const recordings = query.data?.recordings ?? [];

  return (
    <div className="hpr-watch-page-enter space-y-6 py-4 pb-28">
      <div className="space-y-3">
        <h1 className="sr-only">Live TV</h1>
        <WatchTopBar />
        {channels.length > 0 && (
          <p className="text-xs text-muted-foreground">{channels.length} {channels.length === 1 ? 'channel' : 'channels'}</p>
        )}
      </div>
      {channels.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {query.data?.liveTvAccess === false
            ? 'Live TV is not enabled for your Jellyfin account.'
            : 'No Live TV tuners are configured on this Jellyfin server.'}
        </p>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {channels.map((channel) => {
          const guide = programByChannel.get(channel.Id) ?? [];
          const now = guide.find((program) => onNow(program, clock))
            ?? (onNow(channel.CurrentProgram, clock) ? channel.CurrentProgram : undefined);
          const next = guide.find((program) => Date.parse(program.StartDate ?? '') > clock);
          return (
            <button
              key={channel.Id}
              type="button"
              onClick={() => void playback.playItem(channel)}
              className="flex items-center gap-3 rounded-lg border bg-card p-2 text-left hover:bg-accent"
            >
              <div className="relative size-14 shrink-0 overflow-hidden rounded bg-muted">
                {jellyfinPosterUrl(channel, 120) && (
                  <FadeInImage src={jellyfinPosterUrl(channel, 120)!} alt="" fill sizes="56px" unoptimized className="object-cover" />
                )}
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{channel.Name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {now?.Name ? `${formatGuideTime(now.StartDate)} ${now.Name}` : 'Live channel'}
                </p>
                {next?.Name && (
                  <p className="truncate text-[11px] text-muted-foreground">
                    Next {formatGuideTime(next.StartDate)} · {next.Name}
                  </p>
                )}
              </div>
            </button>
          );
        })}
      </div>
      {recordings.length > 0 && (
        <CatalogRail title="Recordings" items={recordings} onPlay={(item) => void playback.playItem(item)} />
      )}
    </div>
  );
}
