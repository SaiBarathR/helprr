'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useQueries, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useBadgeActions } from '@/components/layout/badge-provider';
import { useCreatorPlatform, type CreatorPlatform } from './platform';
import type { CreatorVideoItem } from './types';

/** What the viewer has done with a video: seen is Helprr's own, watched is played in their Jellyfin. */
export interface VideoState {
  seen: boolean;
  watched: boolean;
  hiddenInJellyfin?: true;
  clearsAfterDays?: number;
}
export type VideoStates = Record<string, VideoState>;

/** A page of videos, so that loading more asks only about the new ones. */
const VIDEOS_PER_READ = 30;

export async function readVideoStates(platform: CreatorPlatform, ids: string[], options: { cleanup?: boolean; signal?: AbortSignal } = {}): Promise<VideoStates> {
  const res = await fetch(`${platform.api}/videos/state?${options.cleanup ? 'cleanup=1&' : ''}ids=${ids.join(',')}`, { signal: options.signal });
  if (!res.ok) throw new Error('Could not read what you have watched');
  return ((await res.json()) as { states?: VideoStates }).states ?? {};
}

/** Not part of the video lists: only some of them know what was seen, and none knows what was watched. */
export function useVideoStates(videos: CreatorVideoItem[]): VideoStates {
  const platform = useCreatorPlatform();
  const ids = [...new Set(videos.map((video) => video.id))];
  const reads: string[][] = [];
  for (let start = 0; start < ids.length; start += VIDEOS_PER_READ) reads.push(ids.slice(start, start + VIDEOS_PER_READ));
  const combine = useCallback(
    (results: Array<UseQueryResult<VideoStates>>): VideoStates => Object.assign({}, ...results.map((result) => result.data)),
    [],
  );
  return useQueries({
    queries: reads.map((read) => ({
      queryKey: [platform.id, 'video-states', read.join(',')],
      queryFn: ({ signal }: { signal: AbortSignal }) => readVideoStates(platform, read, { signal }),
    })),
    combine,
  });
}

/** Opening a video's page marks it seen, once: marking it unseen there has to last. */
export function useSeenOnOpen(platform: CreatorPlatform['id'], video: { id: string; seenRecorded: boolean } | undefined) {
  const queryClient = useQueryClient();
  const { refreshBadges } = useBadgeActions();
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!video || opened.current === video.id) return;
    opened.current = video.id;
    if (video.seenRecorded) return;
    void fetch(`/api/${platform}/videos/${video.id}/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seen: true }),
    }).then(() => {
      void queryClient.invalidateQueries({ queryKey: [platform, 'feed'] });
      void queryClient.invalidateQueries({ queryKey: [platform, 'video-states'] });
      refreshBadges();
    });
  }, [platform, video, queryClient, refreshBadges]);
}
