'use client';

import { useState } from 'react';
import { useMutation, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';
import { useMe, hasCapability } from '@/components/permission-provider';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { ContextAction } from '@/components/ui/quick-context-menu';
import { isOfflineError, OFFLINE_MESSAGE } from '@/lib/network-error';
import { markedByHand } from './feed-cache';
import type { ArchiveFile, FileGroupPage } from './file-types';
import { useCreatorPlatform, type CreatorPlatform } from './platform';
import { readVideoStates, type VideoStates } from './use-video-states';

const VIDEOS_PER_REQUEST = 100;

/** A video as marking sees it, whichever list it came from. No Jellyfin item when the viewer cannot open it. */
export interface MarkTarget {
  id: string;
  jellyfinItemId: string | null;
  seen: boolean;
  watched: boolean;
}

export const fileTarget = (file: ArchiveFile): MarkTarget => ({
  id: file.videoId,
  jellyfinItemId: file.hiddenInJellyfin ? null : file.jellyfinItemId,
  seen: file.seen,
  watched: file.watchedAt !== null,
});

interface MarkRequest {
  value: boolean;
  /** Played state in Jellyfin, and seen in Helprr. */
  watched: MarkTarget[];
  /** Seen in Helprr alone. */
  seen: MarkTarget[];
}

interface MarkResult {
  id: string;
  watched?: boolean;
  seen: boolean;
}

interface MarkOutcome {
  results: MarkResult[];
  /** Videos in a request that got no answer, and why. */
  unsent: { count: number; reason: string } | null;
}

async function sendMarks(platform: CreatorPlatform, { value, watched, seen }: MarkRequest): Promise<MarkOutcome> {
  const outcome: MarkOutcome = { results: [], unsent: null };
  const all = [...watched.map(({ id }) => ({ id, watched: true })), ...seen.map(({ id }) => ({ id, watched: false }))];
  for (let start = 0; start < all.length; start += VIDEOS_PER_REQUEST) {
    const part = all.slice(start, start + VIDEOS_PER_REQUEST);
    try {
      const res = await fetch(`${platform.api}/videos/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          value,
          watched: part.filter((item) => item.watched).map((item) => item.id),
          seen: part.filter((item) => !item.watched).map((item) => item.id),
        }),
      });
      const data = await res.json().catch(() => null) as { results?: MarkResult[]; error?: string } | null;
      if (!res.ok || !data?.results) throw new Error(data?.error || 'Helprr did not answer');
      outcome.results.push(...data.results);
    } catch (error) {
      outcome.unsent = { count: (outcome.unsent?.count ?? 0) + part.length, reason: isOfflineError(error) ? OFFLINE_MESSAGE.toLowerCase() : (error as Error).message };
    }
  }
  return outcome;
}

/** Says watched only for what Jellyfin took, and names whatever half did not work. */
export function markMessage({ results, unsent }: MarkOutcome, value: boolean): { ok: boolean; text: string } {
  const count = (test: (result: MarkResult) => boolean) => results.filter(test).length;
  const watched = count((result) => result.watched === true);
  const seen = count((result) => result.watched === undefined && result.seen);
  const [watchedWord, seenWord] = value ? ['watched', 'seen'] : ['unwatched', 'unseen'];

  const refused = count((result) => result.watched === false);
  const halfSaved = count((result) => result.watched === true && !result.seen);
  const unsaved = count((result) => result.watched === undefined && !result.seen);
  const problems = [
    refused > 0 && `Jellyfin could not update ${refused}, so ${refused === 1 ? 'it was' : 'they were'} left as before`,
    halfSaved > 0 && `${halfSaved} changed in Jellyfin, but Helprr could not save ${halfSaved === 1 ? 'it' : 'them'} as ${seenWord}`,
    unsaved > 0 && `${unsaved} could not be marked ${seenWord}`,
    unsent && `${unsent.count} could not be changed: ${unsent.reason}`,
  ].filter(Boolean);

  const single = problems.length === 0 && watched + seen === 1;
  const done = single
    ? `Marked ${watched ? `as ${watchedWord}` : seenWord}`
    : [watched > 0 && `${watched} marked as ${watchedWord}`, seen > 0 && `${seen} marked ${seenWord}`].filter(Boolean).join(', ');
  return { ok: problems.length === 0, text: [done, ...problems].filter(Boolean).join('. ') };
}

type Change = { seen?: boolean; watched?: boolean };

/** Every cached place that shows what was seen or watched. */
const markedQueries = (platform: CreatorPlatform) => ['files', 'file', 'video-states'].map((name) => ({ queryKey: [platform.id, name] }));

function patchMarks(queryClient: QueryClient, platform: CreatorPlatform, changes: Map<string, Change>) {
  const patchFile = (file: ArchiveFile): ArchiveFile => {
    const change = changes.get(file.videoId);
    if (!change) return file;
    return {
      ...file,
      ...(change.seen !== undefined && { seen: change.seen }),
      ...(change.watched !== undefined && { watchedAt: change.watched ? file.watchedAt ?? new Date().toISOString() : null }),
    };
  };
  const [files, file, states] = markedQueries(platform);
  // Library pages are the plain list or the list by channel.
  queryClient.setQueriesData<InfiniteData<{ files: ArchiveFile[] } | FileGroupPage>>(files, (data) => data && {
    ...data,
    pages: data.pages.map((page) => ('groups' in page
      ? { ...page, groups: page.groups.map((group) => ({ ...group, files: group.files.map(patchFile) })) }
      : { ...page, files: page.files.map(patchFile) })),
  });
  queryClient.setQueriesData<ArchiveFile>(file, (data) => data && patchFile(data));
  queryClient.setQueriesData<VideoStates>(states, (data) => data && Object.fromEntries(
    Object.entries(data).map(([id, state]) => [id, { ...state, ...changes.get(id) }]),
  ));
}

interface Asking {
  targets: MarkTarget[];
  clearing: number;
  days: number;
  onStart?: () => void;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * Marking videos, the same everywhere: a video in the viewer's Jellyfin is marked watched there
 * and seen here; any other video, or viewer, only gets Helprr's own seen.
 */
export function useMarkVideos() {
  const platform = useCreatorPlatform();
  const queryClient = useQueryClient();
  const me = useMe();
  const usesJellyfin = me?.jellyfinLinked === true && hasCapability(me, 'jellyfin.watchedState');
  const [asking, setAsking] = useState<Asking | null>(null);

  const canWatch = (target: MarkTarget) => usesJellyfin && target.jellyfinItemId !== null;
  const isMarked = (target: MarkTarget) => (canWatch(target) ? target.watched : target.seen);

  const mark = useMutation({
    mutationKey: [platform.id, 'mark'],
    mutationFn: (request: MarkRequest) => sendMarks(platform, request),
    onMutate: async ({ value, watched, seen }) => {
      await Promise.all(markedQueries(platform).map((query) => queryClient.cancelQueries(query)));
      patchMarks(queryClient, platform, new Map([
        ...watched.map(({ id }): [string, Change] => [id, { seen: value, watched: value }]),
        ...seen.map(({ id }): [string, Change] => [id, { seen: value }]),
      ]));
    },
    onSuccess: (outcome, { value, watched, seen }) => {
      const { ok, text } = markMessage(outcome, value);
      markedByHand(queryClient, platform.id, outcome.results.filter((result) => result.seen).map((result) => result.id), value);
      if (ok) {
        toast.success(text);
        return;
      }
      // Only what was not saved goes back, so anything else changed meanwhile stays.
      const results = new Map(outcome.results.map((result) => [result.id, result]));
      patchMarks(queryClient, platform, new Map([
        ...watched.map((target): [string, Change] => [target.id, {
          ...(!results.get(target.id)?.watched && { watched: target.watched }),
          ...(!results.get(target.id)?.seen && { seen: target.seen }),
        }]),
        ...seen.filter((target) => !results.get(target.id)?.seen).map((target): [string, Change] => [target.id, { seen: target.seen }]),
      ]));
      toast.error(text);
    },
    onSettled: (_outcome, _error, { watched }) => {
      // Read again after the last mark only, or an answer from before a newer one would undo it on screen.
      if (queryClient.isMutating({ mutationKey: [platform.id, 'mark'] }) <= 1) void queryClient.invalidateQueries({ queryKey: [platform.id] });
      if (watched.length > 0) void queryClient.invalidateQueries({ queryKey: ['jellyfin'] });
    },
  });

  const start = (targets: MarkTarget[], value: boolean, onStart?: () => void) => {
    mark.mutate({
      value,
      watched: targets.filter(canWatch),
      seen: targets.filter((target) => !canWatch(target)),
    });
    onStart?.();
  };

  /** Watching can start a cleanup rule's countdown, so a bulk mark says so first. */
  const markMany = useMutation({
    mutationFn: async ({ targets }: { targets: MarkTarget[]; onStart?: () => void }) => {
      const ids = targets.filter(canWatch).map((target) => target.id);
      const days: number[] = [];
      for (let from = 0; from < ids.length; from += VIDEOS_PER_REQUEST) {
        const states = await readVideoStates(platform, ids.slice(from, from + VIDEOS_PER_REQUEST), { cleanup: true });
        days.push(...Object.values(states).flatMap((state) => (state.watched ? [] : state.clearsAfterDays ?? [])));
      }
      return days;
    },
    onSuccess: (days, { targets, onStart }) => {
      if (days.length > 0) setAsking({ targets, clearing: days.length, days: Math.min(...days), onStart });
      else start(targets, true, onStart);
    },
    onError: (error) => toast.error(error.message),
  });

  const bulkLabel = (targets: MarkTarget[], value: boolean) => {
    const watched = targets.filter(canWatch).length;
    const seen = targets.length - watched;
    const [watchedWord, seenWord] = value ? ['watched', 'seen'] : ['unwatched', 'unseen'];
    if (seen === 0) return `Mark ${watched} as ${watchedWord}`;
    if (watched === 0) return `Mark ${seen} ${seenWord}`;
    return `Mark ${watched} as ${watchedWord}, ${seen} ${seenWord}`;
  };

  return {
    canWatch,
    /** One video's menu row: whichever way round it is not yet. */
    actionFor: (target: MarkTarget): ContextAction => {
      const value = !isMarked(target);
      const label = canWatch(target)
        ? (value ? 'Mark as watched' : 'Mark as unwatched')
        : (value ? 'Mark seen' : 'Mark unseen');
      return {
        id: canWatch(target) ? 'watched' : 'seen',
        label,
        icon: value ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />,
        onSelect: () => start([target], value),
      };
    },
    /** A selection's rows. `onStart` runs once marking really starts, not while it is still asking. */
    bulkActionsFor: (targets: MarkTarget[], onStart?: () => void): ContextAction[] => [
      ...(targets.some((target) => !isMarked(target)) ? [{
        id: 'mark',
        label: bulkLabel(targets, true),
        icon: <Eye className="h-4 w-4" />,
        pending: markMany.isPending,
        onSelect: () => (targets.some(canWatch) ? markMany.mutate({ targets, onStart }) : start(targets, true, onStart)),
      }] : []),
      ...(targets.some(isMarked) ? [{
        id: 'unmark',
        label: bulkLabel(targets, false),
        icon: <EyeOff className="h-4 w-4" />,
        onSelect: () => start(targets, false, onStart),
      }] : []),
    ],
    dialog: (
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => { if (!open) setAsking(null); }}
        title={asking ? `${bulkLabel(asking.targets, true)}?` : ''}
        description={asking
          ? `Your cleanup rules can then delete ${asking.clearing === asking.targets.length ? (asking.clearing === 1 ? 'it' : 'them') : `${asking.clearing} of them`} ${asking.days === 0 ? 'right away' : `after ${plural(asking.days, 'day')}`}.`
          : undefined}
        confirmLabel="Mark"
        onConfirm={() => {
          if (asking) start(asking.targets, true, asking.onStart);
          setAsking(null);
        }}
      />
    ),
  };
}

export type MarkVideos = ReturnType<typeof useMarkVideos>;
