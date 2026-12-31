'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, ChevronUp, Loader2 } from 'lucide-react';
import { SelectionCheck } from '@/components/media/selection-check';
import Link from '@/components/ui/app-link';
import { formatBytes } from '@/lib/format';
import { CreatorAvatar } from './creator-avatar';
import { FileRow } from './file-row';
import type { ArchiveFile, FileGroup } from './file-types';
import { uniqueRows } from './feed-cache';
import { useCreatorPlatform } from './platform';
import type { FileActions } from './use-file-actions';
import type { FileSelection } from './use-file-selection';

interface FilePage {
  files: ArchiveFile[];
  total: number;
  page: number;
  pageSize: number;
}

const ALL_PAGE_SIZE = 30;
const hasMore = (last: FilePage) => last.page * last.pageSize < last.total;
const BUTTON = 'flex min-h-11 w-full items-center justify-center gap-1 text-sm text-primary active:bg-foreground/5 disabled:opacity-60';

interface FileGroupsProps {
  groups: FileGroup[];
  params: string;
  actions: FileActions;
  cleanupDue: Set<string>;
  selection: FileSelection;
  /** Every row a channel now shows once it is opened, so a selection can reach them; null when it closes. */
  onOpened: (creatorId: string, files: ArchiveFile[] | null) => void;
}

/** One channel: its header, its newest files as Library rows, and the rest opened in place. */
function FileGroupSection({ group, params, actions, cleanupDue, selection, onOpened }: { group: FileGroup } & Omit<FileGroupsProps, 'groups'>) {
  const platform = useCreatorPlatform();
  const [open, setOpen] = useState(false);
  const { creator, total, totalBytes } = group;
  const scope = new URLSearchParams(params);
  scope.set('streamer', creator.id);
  scope.set('pageSize', String(ALL_PAGE_SIZE));
  // Under 'files', so keep forever and refreshes reach these rows as they reach the list.
  const all = useInfiniteQuery({
    queryKey: [platform.id, 'files', scope.toString()],
    queryFn: async ({ pageParam, signal }) => {
      const res = await fetch(`${platform.api}/files?${scope}&page=${pageParam}`, { signal });
      if (!res.ok) throw new Error('Failed to load the library');
      return (await res.json()) as FilePage;
    },
    initialPageParam: 1,
    getNextPageParam: (last: FilePage) => (hasMore(last) ? last.page + 1 : undefined),
    refetchInterval: (query) => (query.state.data?.pages.some((page) => page.files.some((file) => file.activeJob)) ? 3_000 : false),
    refetchIntervalInBackground: false,
    enabled: open,
  });
  const opened = useMemo(() => (open && all.data ? uniqueRows(all.data.pages.flatMap((page) => page.files), (file) => file.id) : null), [open, all.data]);
  const files = opened ?? group.files;
  const more = total > group.files.length;
  useEffect(() => {
    onOpened(creator.id, opened);
    return () => onOpened(creator.id, null);
  }, [onOpened, creator.id, opened]);

  const [gathering, setGathering] = useState(false);
  // Leaving selection while a channel loads drops it, or its videos would still be picked next time.
  const wanted = useRef(false);
  useEffect(() => {
    if (!selection.active) wanted.current = false;
  }, [selection.active]);
  const wholeSelected = files.length >= total && files.every((file) => selection.selectionFor(file)?.selected);
  /** Loads the rest first: selecting a channel means every video in it, not the few on screen. */
  const toggleChannel = async () => {
    if (wholeSelected) {
      selection.setMany(files.map((file) => file.id), false);
      return;
    }
    if (files.length >= total) {
      selection.setMany(files.map((file) => file.id), true);
      return;
    }
    wanted.current = true;
    setGathering(true);
    setOpen(true);
    let result = await all.refetch();
    while (!result.isError && result.data && hasMore(result.data.pages.at(-1)!)) result = await all.fetchNextPage();
    setGathering(false);
    if (!wanted.current) return;
    if (result.isError || !result.data) toast.error(`Couldn't load every video from ${creator.displayName}, so none were selected`);
    else selection.setMany(result.data.pages.flatMap((page) => page.files.map((file) => file.id)), true);
  };

  const heading = (
    <>
      <CreatorAvatar url={creator.profileImageUrl} size={30} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold leading-tight">{creator.displayName}</span>
        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
          {total} {total === 1 ? 'video' : 'videos'} · {formatBytes(totalBytes)}
        </span>
      </span>
    </>
  );

  return (
    <section aria-label={creator.displayName}>
      {selection.active ? (
        <button
          type="button"
          aria-pressed={wholeSelected}
          aria-label={`${wholeSelected ? 'Deselect' : 'Select'} all ${total} from ${creator.displayName}`}
          disabled={gathering}
          onClick={() => void toggleChannel()}
          className="mb-2 flex min-h-11 w-full select-none items-center gap-2.5 px-3 text-left"
        >
          {gathering ? <Loader2 className="h-5 w-5 shrink-0 animate-spin text-muted-foreground" /> : <SelectionCheck selected={wholeSelected} className="shrink-0" />}
          {heading}
          <span className="shrink-0 text-xs text-primary">{wholeSelected ? 'Clear' : `Select all ${total}`}</span>
        </button>
      ) : (
        <Link href={`${platform.creatorsPath}/${creator.id}`} className="press-feedback mb-2 flex min-h-11 items-center gap-2.5 px-1">
          {heading}
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </Link>
      )}
      <div className="divide-y divide-border/50 overflow-hidden rounded-xl bg-card">
        {files.map((file) => (
          <FileRow
            key={file.id}
            file={file}
            actions={actions}
            cleanupDue={cleanupDue.has(file.id)}
            showCreator={false}
            selection={selection.selectionFor(file)}
            onSelect={selection.startWith(file)}
          />
        ))}
        {open && all.hasNextPage && (
          <button type="button" className={BUTTON} disabled={all.isFetchingNextPage} onClick={() => void all.fetchNextPage()}>
            {all.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" />}
            Show more
          </button>
        )}
        {more && (
          <button type="button" aria-expanded={open} className={BUTTON} disabled={open && all.isLoading} onClick={() => setOpen((value) => !value)}>
            {open && all.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {open ? <>Show less<ChevronUp className="h-4 w-4" /></> : <>Show all {total}<ChevronDown className="h-4 w-4" /></>}
          </button>
        )}
      </div>
    </section>
  );
}

/** The Library by channel. The order follows the Library's sort. */
export function FileGroups({ groups, ...props }: FileGroupsProps) {
  return (
    <div className="space-y-5">
      {groups.map((group) => (
        <FileGroupSection key={group.creator.id} group={group} {...props} />
      ))}
    </div>
  );
}
