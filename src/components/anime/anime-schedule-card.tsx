'use client';

import { FadeInImage } from '@/components/media/fade-in-image';
import Link from '@/components/ui/app-link';
import { Check, Star } from 'lucide-react';
import { ScheduledAlertButton } from '@/components/scheduled-alerts/scheduled-alert-dialog';
import { isProtectedApiImageSrc, toCachedImageSrc } from '@/lib/image';
import type { AniListScheduleEntry } from '@/types/anilist';
import type { DiscoverLibraryStatus } from '@/types';
import { formatTime as formatDisplayTime } from '@/lib/date-format';

interface AnimeScheduleCardProps {
  entry: AniListScheduleEntry & { library?: DiscoverLibraryStatus };
  now: number;
}

function formatTime(unixSeconds: number): string {
  return formatDisplayTime(unixSeconds * 1000);
}

function formatFormatLabel(format: string | null): string | null {
  if (!format) return null;
  if (format === 'TV') return 'TV';
  if (format === 'TV_SHORT') return 'Short';
  return format.replace(/_/g, ' ');
}

export function AnimeScheduleCard({ entry, now }: AnimeScheduleCardProps) {
  const { media, episode, airingAt, library } = entry;
  const past = airingAt < now;
  const cover = media.coverImage
    ? toCachedImageSrc(media.coverImage, 'anilist') || media.coverImage
    : null;
  const formatLabel = formatFormatLabel(media.format);
  const studio = media.studios[0] ?? null;
  const inLibrary = library?.exists ?? false;
  const rating = media.averageScore ?? media.meanScore;
  const hasRating = rating != null && rating > 0;
  const totalEpisodes = media.episodes;
  const duration = media.duration && media.duration > 0 ? media.duration : null;

  return (
    <div className="relative">
      <Link
        href={`/anime/${media.id}`}
        className="group relative flex gap-3 rounded-lg border border-border/40 bg-card/40 p-2 transition-all hover:border-amber-500/40 hover:bg-card/70"
      >
      <div className="relative aspect-[4/5] w-16 sm:w-[72px] shrink-0 overflow-hidden rounded-md bg-muted">
        {cover ? (
          <FadeInImage
            src={cover}
            alt={media.title}
            fill
            sizes="80px"
            // Only the picture fades: faded words are too faint to read. A filter, because
            // opacity here would show the picture before it has loaded.
            className={`object-cover transition-transform duration-300 group-hover:scale-105 ${past ? '[filter:opacity(0.6)] group-hover:[filter:none]' : ''}`}
            unoptimized={isProtectedApiImageSrc(cover)}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center p-1 text-[10px] text-center text-muted-foreground">
            {media.title}
          </div>
        )}
        {inLibrary && (
          <div
            className="absolute -top-1 -right-1 flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500 text-foreground shadow-md"
            title={`In ${library?.type === 'movie' ? 'Radarr' : 'Sonarr'} library`}
          >
            <Check className="h-3 w-3" strokeWidth={3} />
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col justify-between gap-1 py-0.5">
        {/* pr-10 keeps the title clear of the absolute w-9 bell button at right-2. */}
        <div className="min-w-0 pr-10">
          <p className={`text-[13px] font-semibold leading-tight line-clamp-2 group-hover:text-amber-200 light:group-hover:text-amber-700 transition-colors ${past ? 'text-muted-foreground' : ''}`}>
            {media.title}
          </p>
          {studio && (
            <p className="mt-0.5 text-[10.5px] text-muted-foreground tracked-caps truncate">
              {studio}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-0.5">
          <div className="flex items-baseline gap-1.5 text-[11px]">
            <span className="font-mono tabular-nums text-muted-foreground">
              Ep {episode}
              {totalEpisodes ? ` / ${totalEpisodes}` : ''}
            </span>
            <span className="text-muted-foreground/50">·</span>
            <span
              className={`font-mono tabular-nums ${past ? 'text-muted-foreground' : 'text-amber-300 light:text-amber-700'}`}
            >
              {formatTime(airingAt)}
            </span>
            {duration && (
              <>
                <span className="text-muted-foreground/50">·</span>
                <span className="font-mono tabular-nums text-muted-foreground">
                  {duration}m
                </span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {hasRating && (
              <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-muted-foreground">
                <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                {rating}%
              </span>
            )}
            {formatLabel && (
              <span className="inline-flex w-fit items-center rounded-sm border border-border/40 px-1 py-px text-[9px] tracked-caps text-muted-foreground">
                {formatLabel}
              </span>
            )}
          </div>
        </div>
      </div>
      </Link>
      <div className="absolute top-2 right-2 z-10">
        <ScheduledAlertButton
          draft={{
            source: 'ANILIST',
            externalId: String(media.id),
            mediaType: 'anime',
            title: media.title,
            posterUrl: media.coverImage,
            href: `/anime/${media.id}`,
            releaseDate: new Date(airingAt * 1000).toISOString(),
          }}
        />
      </div>
    </div>
  );
}
