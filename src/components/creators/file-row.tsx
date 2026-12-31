'use client';

import { Tv } from 'lucide-react';
import { differenceInCalendarDays, format, formatDistanceToNowStrict } from 'date-fns';
import Link from '@/components/ui/app-link';
import { FadeInImage } from '@/components/media/fade-in-image';
import { SelectionCheck } from '@/components/media/selection-check';
import { Badge } from '@/components/ui/badge';
import { QuickContextMenu } from '@/components/ui/quick-context-menu';
import { SwipeRow } from '@/components/ui/swipe-row';
import { formatBytes } from '@/lib/format';
import { toCachedImageSrc } from '@/lib/image';
import { cn } from '@/lib/utils';
import { ActionsMenu } from './actions-menu';
import { codecLabel, jobLabel, savedPercent, type DeletedFile, DELETION_CAUSES, type ArchiveFile } from './file-types';
import { fileQuality, formatDuration } from './types';
import { fileTarget } from './use-mark-videos';
import type { FileActions } from './use-file-actions';
import { IMAGE_CHIP, type VideoSelection } from './video-card';
import { useCreatorPlatform } from './platform';

const BADGE = 'shrink-0 px-1.5 py-0 text-[10px]';
const GOOD = 'bg-green-500/15 text-green-400';
const WARN = 'bg-amber-500/15 text-amber-400';
const ACTIVE = 'bg-primary/10 text-primary';

function keptFor(deleteAfter: string | null): string {
  if (!deleteAfter) return 'Original kept';
  const days = differenceInCalendarDays(new Date(deleteAfter), new Date());
  return days > 0 ? `Original kept ${days}d` : 'Original goes today';
}

export function FileBadges({ file, cleanupDue, showSeen }: {
  file: ArchiveFile;
  cleanupDue?: boolean;
  /** Where marking only reaches Helprr, so there is no Watched to show. */
  showSeen?: boolean;
}) {
  const { id: platform } = useCreatorPlatform();
  const percent = savedPercent(file);
  return (
    <>
      {file.activeJob && <Badge variant="secondary" className={cn(BADGE, ACTIVE)}>{jobLabel(file.activeJob)}</Badge>}
      {file.reencodedAt ? (
        <Badge variant="secondary" className={cn(BADGE, GOOD)}>{percent === null ? 'Re-encoded' : `Saved ${percent}%`}</Badge>
      ) : file.reencodeSkippedAt ? (
        <Badge variant="secondary" className={BADGE}>Not worth re-encoding</Badge>
      ) : platform === 'twitch' && file.activeJob?.kind !== 'REENCODE' && file.videoCodec !== 'hevc' && (
        <Badge variant="secondary" className={BADGE}>Not re-encoded</Badge>
      )}
      {file.originalKept && <Badge variant="secondary" className={cn(BADGE, WARN)}>{keptFor(file.originalDeleteAfter)}</Badge>}
      {file.keepForever && <Badge variant="secondary" className={cn(BADGE, ACTIVE)}>Keep forever</Badge>}
      {cleanupDue && <Badge variant="secondary" className={cn(BADGE, WARN)}>Cleanup due</Badge>}
      {file.clearsAt && !file.keepForever && <Badge variant="secondary" className={cn(BADGE, WARN)}>Clears {format(new Date(file.clearsAt), 'd MMM')}</Badge>}
      {file.watchedAt
        ? <Badge variant="secondary" className={BADGE}>Watched</Badge>
        : showSeen && file.seen && <Badge variant="secondary" className={BADGE}>Seen</Badge>}
      {!file.jellyfinItemId && <Badge variant="secondary" className={cn(BADGE, WARN)}>Not in Jellyfin</Badge>}
    </>
  );
}

export function FileRow({ file, actions, cleanupDue, showCreator = true, selection, onSelect }: {
  file: ArchiveFile;
  actions: FileActions;
  cleanupDue?: boolean;
  /** Off under a channel's own header, which already names it. */
  showCreator?: boolean;
  /** Set while selecting: a tap then picks the row instead of opening it. */
  selection?: VideoSelection;
  /** Offered in the menus: starts selecting with this file. */
  onSelect?: () => void;
}) {
  const platform = useCreatorPlatform();
  const thumbnail = toCachedImageSrc(file.thumbnailUrl, undefined, { width: 320 });
  const meta = [showCreator ? file.creator.displayName : null, formatBytes(file.sizeBytes), fileQuality(file), codecLabel(file.videoCodec)]
    .filter(Boolean).join(' · ');
  // On the picture: beside the other labels it does not fit a phone's width and makes the row taller.
  const seen = file.seen && !file.watchedAt && !actions.marks.canWatch(fileTarget(file));
  const body = (
    <>
      <span className="relative block aspect-video w-28 shrink-0 overflow-hidden rounded-lg bg-muted sm:w-36">
        {thumbnail ? (
          <FadeInImage src={thumbnail} alt="" fill sizes="144px" className="object-cover" unoptimized />
        ) : (
          <span className="absolute inset-0 flex items-center justify-center text-muted-foreground"><Tv className="h-5 w-5" /></span>
        )}
        {seen && <span className={cn(IMAGE_CHIP, 'absolute right-1 top-1')}>Seen</span>}
        <span className={cn(IMAGE_CHIP, 'absolute bottom-1 right-1 tabular-nums')}>{formatDuration(file.durationSeconds)}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-medium leading-snug">{file.title}</span>
        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{meta}</span>
        <span className="mt-1 flex flex-wrap gap-1">
          <FileBadges file={file} cleanupDue={cleanupDue} />
        </span>
      </span>
    </>
  );

  if (selection) {
    return (
      <button
        type="button"
        aria-pressed={selection.selected}
        aria-label={`${selection.selected ? 'Deselect' : 'Select'} ${file.title}`}
        onClick={selection.onToggle}
        className="flex w-full select-none items-center gap-3 px-3 py-2.5 text-left active:bg-foreground/5"
      >
        <SelectionCheck selected={selection.selected} className="shrink-0" />
        {body}
      </button>
    );
  }

  const groups = actions.groupsFor(file, onSelect);
  return (
    <SwipeRow contentClassName="bg-card" {...actions.swipeFor(file)}>
      <div className="flex items-center">
        <QuickContextMenu label={`${file.title} actions`} groups={groups}>
          <Link href={`${platform.base}/library/${file.id}`} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-3 active:bg-foreground/5">
            {body}
          </Link>
        </QuickContextMenu>
        <ActionsMenu
          label={`Actions for ${file.title}`}
          groups={groups}
          className="flex h-11 w-9 shrink-0 items-center justify-center text-muted-foreground"
        />
      </div>
    </SwipeRow>
  );
}

export function DeletedRow({ row }: { row: DeletedFile }) {
  const platform = useCreatorPlatform();
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-medium leading-snug">{row.title}</span>
        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
          {row.streamer} · {formatDistanceToNowStrict(new Date(row.createdAt), { addSuffix: true })}
        </span>
        <span className="mt-1 flex flex-wrap gap-1">
          <Badge variant="secondary" className={BADGE}>{row.kind === 'ORIGINAL' ? 'Original' : 'Video'}</Badge>
          <Badge variant="secondary" className={BADGE}>
            {row.detail ? `Rule: ${row.detail}` : row.deletedBy ? `${DELETION_CAUSES[row.cause]}, ${row.deletedBy}` : DELETION_CAUSES[row.cause]}
          </Badge>
        </span>
      </span>
      <span className="shrink-0 text-right">
        <span className="block text-sm font-medium tabular-nums">{row.freedBytes > 0 ? formatBytes(row.freedBytes) : '—'}</span>
        <span className="block text-[10px] text-muted-foreground">freed</span>
      </span>
    </>
  );
  const className = 'flex items-center gap-3 px-3 py-2.5';
  return row.videoId
    ? <Link href={`${platform.videoPath}/${row.videoId}`} className={cn(className, 'active:bg-foreground/5')}>{body}</Link>
    : <div className={className}>{body}</div>;
}
