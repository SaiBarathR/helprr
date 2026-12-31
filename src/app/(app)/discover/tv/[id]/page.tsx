'use client';

import { useRouteViewState } from '@/lib/hooks/use-route-view-state';

import { useCallback, useMemo } from 'react';
import { useParams } from 'next/navigation';
import Link from '@/components/ui/app-link';
import { DiscoverFilterChip } from '@/components/discover/discover-filter-chip';
import { FadeInImage } from '@/components/media/fade-in-image';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@/components/layout/page-header';
import { PageSpinner } from '@/components/ui/page-spinner';
import { DiscoverHero } from '@/components/discover/discover-hero';
import { VirtualizedPersonRail } from '@/components/media/virtualized-person-rail';
import { DiscoverMediaRail } from '@/components/discover/discover-media-rail';
import { DiscoverVideoRail } from '@/components/discover/discover-video-rail';
import { DiscoverWatchProvidersSection } from '@/components/discover/discover-watch-providers';
import { DiscoverExternalLinks } from '@/components/discover/discover-external-links';
import { DiscoverInfoRows } from '@/components/discover/discover-info-rows';
import { ErrorState } from '@/components/ui/error-state';
import { loadFailure } from '@/lib/network-error';
import { isFinalClientError } from '@/lib/query-client';
import { jsonFetcher } from '@/lib/query-fetch';
import { queryKeys } from '@/lib/query-keys';
import { useTmdbMissing } from '@/hooks/use-tmdb-missing';
import { tvSeasonKey } from '@/lib/series-query-cache';
import { isProtectedApiImageSrc, toCachedImageSrc } from '@/lib/image';
import { ChevronDown, ChevronUp, Star, Loader2 } from 'lucide-react';
import type { DiscoverTvFullDetail, DiscoverSeasonDetailResponse, DiscoverSeasonBrief } from '@/types';

export default function DiscoverTvDetailPage() {
  const { id } = useParams();
  const tvId = Number(id);
  const validId = Number.isFinite(tvId) && tvId > 0;
  const [overviewExpanded, setOverviewExpanded] = useRouteViewState('overviewExpanded', false);
  const [expandedSeason, setExpandedSeason] = useRouteViewState<number | null>('expandedSeason', null);

  const detailQuery = useQuery({
    queryKey: queryKeys.discoverDetail('tv', tvId),
    queryFn: jsonFetcher<DiscoverTvFullDetail>(`/api/discover/tv/${tvId}`),
    enabled: validId,
  });

  const show = detailQuery.data ?? null;
  const loading = validId && detailQuery.isLoading;
  const tmdbMissing = useTmdbMissing(detailQuery.error);
  const error = validId ? loadFailure(detailQuery, tmdbMissing ?? 'Failed to load show') : 'Invalid TV show ID';

  // Lazily fetch the expanded season; the query cache retains previously-opened
  // seasons so toggling back is instant (no error screen on failure — tolerated).
  const { data: expandedSeasonData, isFetching: seasonFetching } = useQuery({
    // Shares the season cache with the Sonarr series / season / episode pages
    // (same endpoint + key), so opening a season here warms those views and back.
    queryKey: tvSeasonKey(tvId, expandedSeason ?? 0),
    queryFn: jsonFetcher<DiscoverSeasonDetailResponse>(
      `/api/discover/tv/${tvId}/season/${expandedSeason}`
    ),
    enabled: validId && expandedSeason !== null,
  });

  const handleToggleSeason = useCallback((seasonNumber: number) => {
    setExpandedSeason((prev) => (prev === seasonNumber ? null : seasonNumber));
  }, [setExpandedSeason]);

  const infoRows = useMemo(() => {
    if (!show) return [];
    const rows: { label: string; value: string }[] = [];
    if (show.status) rows.push({ label: 'Status', value: show.status });
    if (show.showType) rows.push({ label: 'Type', value: show.showType });
    rows.push({ label: 'Seasons', value: String(show.numberOfSeasons) });
    rows.push({ label: 'Episodes', value: String(show.numberOfEpisodes) });
    if (show.lastAirDate) rows.push({ label: 'Last Aired', value: show.lastAirDate });
    if (show.nextEpisode) {
      rows.push({
        label: 'Next Episode',
        value: `S${show.nextEpisode.seasonNumber}E${show.nextEpisode.episodeNumber} - ${show.nextEpisode.name}${show.nextEpisode.airDate ? ` (${show.nextEpisode.airDate})` : ''}`,
      });
    }
    if (show.originalLanguage) rows.push({ label: 'Language', value: show.originalLanguage.toUpperCase() });
    if (show.rating > 0) rows.push({ label: 'Rating', value: `${show.rating.toFixed(1)}/10` });
    if (show.voteCount > 0) rows.push({ label: 'Vote Count', value: show.voteCount.toLocaleString() });
    if (show.popularity > 0) rows.push({ label: 'Popularity', value: show.popularity.toFixed(1) });
    return rows;
  }, [show]);

  if (loading && !show) {
    return <><PageHeader title="TV Show" /><PageSpinner /></>;
  }

  if (error || !show) {
    return (
      <>
        <PageHeader title="TV Show" />
        <ErrorState
          message={error || 'Show not found'}
          onRetry={validId && !isFinalClientError(detailQuery.error) ? () => void detailQuery.refetch() : undefined}
          retrying={detailQuery.isFetching}
        />
      </>
    );
  }

  return (
    <>
      <PageHeader title={show.title} />

      <div className="space-y-5 animate-content-in">
        <DiscoverHero
          title={show.title}
          backdropPath={show.backdropPath}
          posterPath={show.posterPath}
          year={show.year}
          rating={show.rating}
          runtime={show.runtime}
          certification={show.certification}
          tagline={show.tagline}
          mediaType="tv"
          genres={show.genreNames}
          detail={show}
        />

        {/* Overview */}
        {show.overview && (
          <div>
            <h2 className="text-base font-semibold mb-1">Overview</h2>
            <div className="relative">
              <p
                className={`text-sm text-muted-foreground leading-relaxed ${
                  !overviewExpanded ? 'line-clamp-3' : ''
                }`}
              >
                {show.overview}
              </p>
              {show.overview.length > 180 && (
                <button
                  onClick={() => setOverviewExpanded(!overviewExpanded)}
                  className="text-sm text-primary font-medium mt-1"
                >
                  {overviewExpanded ? 'Show less' : 'Read more'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Created By */}
        {show.createdBy.length > 0 && (
          <div>
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">Created by </span>
              {show.createdBy.map((c, i) => (
                <span key={c.id}>
                  {i > 0 && ', '}
                  <Link href={`/discover/person/${c.id}`} className="text-primary font-medium">
                    {c.name}
                  </Link>
                </span>
              ))}
            </p>
          </div>
        )}

        {/* Networks */}
        {show.networks.length > 0 && (
          <div>
            <h2 className="text-base font-semibold mb-2">Networks</h2>
            <div className="flex gap-3 flex-wrap">
              {show.networks.map((network) => {
                const logoSrc = network.logoPath
                  ? toCachedImageSrc(`https://image.tmdb.org/t/p/w185${network.logoPath}`, 'tmdb')
                  : null;
                return (
                  <DiscoverFilterChip key={network.id} href={`/discover?networks=${network.id}&networkName=${encodeURIComponent(network.name)}&contentType=show`} className="flex items-center gap-2 px-3 py-1.5 rounded-full border border-border/50 bg-accent/30">
                    {logoSrc && (
                      <div className="relative h-5 w-8 overflow-hidden rounded-[3px] bg-white">
                        <FadeInImage
                          src={logoSrc}
                          alt={network.name}
                          fill
                          sizes="32px"
                          className="object-contain p-0.5"
                          unoptimized={isProtectedApiImageSrc(logoSrc)}
                        />
                      </div>
                    )}
                    <span className="text-xs font-medium">{network.name}</span>
                  </DiscoverFilterChip>
                );
              })}
            </div>
          </div>
        )}

        {/* Production Companies */}
        {show.productionCompanies.length > 0 && (
          <div>
            <h2 className="text-base font-semibold mb-2">Production Companies</h2>
            <div className="flex gap-3 flex-wrap">
              {show.productionCompanies.map((company) => {
                const logoSrc = company.logoPath
                  ? toCachedImageSrc(`https://image.tmdb.org/t/p/w185${company.logoPath}`, 'tmdb')
                  : null;
                return (
                  <DiscoverFilterChip key={company.id} href={`/discover?companies=${company.id}&companyName=${encodeURIComponent(company.name)}&contentType=show`} className="flex items-center gap-2 px-3 py-1.5 rounded-full border border-border/50 bg-accent/30">
                    {logoSrc && (
                      <div className="relative h-5 w-8 overflow-hidden rounded-[3px] bg-white">
                        <FadeInImage
                          src={logoSrc}
                          alt={company.name}
                          fill
                          sizes="32px"
                          className="object-contain p-0.5"
                          unoptimized={isProtectedApiImageSrc(logoSrc)}
                        />
                      </div>
                    )}
                    <span className="text-xs font-medium">{company.name}</span>
                  </DiscoverFilterChip>
                );
              })}
            </div>
          </div>
        )}

        {/* Cast */}
        <VirtualizedPersonRail
          title="Cast"
          viewAllHref={`/discover/tv/${tvId}/credits?type=cast`}
          items={show.cast.map((c) => ({
            id: c.id,
            name: c.name,
            imagePath: c.profilePath,
            subtitle: c.character
              ? `${c.character}${c.episodeCount ? ` · ${c.episodeCount} ep` : ''}`
              : undefined,
            keySuffix: c.character || '',
          }))}
          cacheService="tmdb"
        />

        {/* Crew */}
        {show.crew.length > 0 && (
          <VirtualizedPersonRail
            title="Crew"
            viewAllHref={`/discover/tv/${tvId}/credits?type=crew`}
            items={show.crew.map((c) => ({
              id: c.id,
              name: c.name,
              imagePath: c.profilePath,
              subtitle: c.job,
              keySuffix: c.job,
            }))}
            cacheService="tmdb"
          />
        )}

        {/* Seasons */}
        {show.seasons.length > 0 && (
          <div>
            <h2 className="text-base font-semibold mb-2">Seasons</h2>
            <div className="space-y-2">
              {show.seasons.map((season) => (
                <SeasonCard
                  key={season.seasonNumber}
                  season={season}
                  expanded={expandedSeason === season.seasonNumber}
                  onToggle={() => handleToggleSeason(season.seasonNumber)}
                  seasonDetail={expandedSeason === season.seasonNumber ? expandedSeasonData : undefined}
                  loading={expandedSeason === season.seasonNumber && seasonFetching}
                />
              ))}
            </div>
          </div>
        )}

        {/* Videos */}
        <DiscoverVideoRail title="Videos" videos={show.videos} />

        {/* Recommendations */}
        <DiscoverMediaRail title="Recommendations" items={show.recommendations} />

        {/* Similar */}
        <DiscoverMediaRail title="Similar Shows" items={show.similar} />

        {/* Watch Providers */}
        {show.watchProviders && (
          <DiscoverWatchProvidersSection providers={show.watchProviders} />
        )}

        {/* Information */}
        <DiscoverInfoRows title="Information" rows={infoRows} />

        {/* External Links */}
        <DiscoverExternalLinks
          tmdbId={show.tmdbId}
          mediaType="tv"
          imdbId={show.imdbId}
          homepage={show.homepage}
        />
      </div>
    </>
  );
}

function SeasonCard({
  season,
  expanded,
  onToggle,
  seasonDetail,
  loading,
}: {
  season: DiscoverSeasonBrief;
  expanded: boolean;
  onToggle: () => void;
  seasonDetail?: DiscoverSeasonDetailResponse;
  loading: boolean;
}) {
  const posterSrc = season.posterPath
    ? toCachedImageSrc(season.posterPath, 'tmdb') || season.posterPath
    : null;

  return (
    <div className="rounded-xl border border-border/50 overflow-hidden">
      <button
        aria-expanded={expanded}
        onClick={onToggle}
        className="w-full flex items-center gap-3 p-3 text-left"
      >
        {posterSrc && (
          <div className="relative w-[45px] h-[67px] rounded-md overflow-hidden bg-muted shrink-0">
            <FadeInImage
              src={posterSrc}
              alt={season.name}
              fill
              sizes="45px"
              className="object-cover"
              unoptimized={isProtectedApiImageSrc(posterSrc)}
            />
          </div>
        )}
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold line-clamp-1">{season.name}</p>
          <p className="text-xs text-muted-foreground">
            {season.episodeCount} {season.episodeCount === 1 ? 'episode' : 'episodes'}
            {season.airDate ? ` · ${season.airDate.slice(0, 4)}` : ''}
          </p>
          {season.voteAverage > 0 && (
            <div className="flex items-center gap-0.5 mt-0.5">
              <Star className="h-2.5 w-2.5 fill-yellow-400 text-yellow-400" />
              <span className="text-[10px] text-muted-foreground">{season.voteAverage.toFixed(1)}</span>
            </div>
          )}
        </div>
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground shrink-0" />
        ) : expanded ? (
          <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" />
        ) : (
          <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
        )}
      </button>

      {expanded && seasonDetail && (
        <div className="border-t border-border/40">
          {seasonDetail.episodes.map((ep) => {
            const stillSrc = ep.stillPath
              ? toCachedImageSrc(ep.stillPath, 'tmdb') || ep.stillPath
              : null;
            return (
              <div
                key={ep.id}
                className="flex gap-3 p-3 border-b border-border/30 last:border-b-0"
              >
                {stillSrc ? (
                  <div className="relative w-[90px] h-[50px] rounded-md overflow-hidden bg-muted shrink-0">
                    <FadeInImage
                      src={stillSrc}
                      alt={ep.name}
                      fill
                      sizes="90px"
                      className="object-cover"
                      unoptimized={isProtectedApiImageSrc(stillSrc)}
                    />
                  </div>
                ) : (
                  <div className="w-[90px] h-[50px] rounded-md bg-muted shrink-0 flex items-center justify-center text-xs text-muted-foreground">
                    E{ep.episodeNumber}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold line-clamp-1">
                    {ep.episodeNumber}. {ep.name}
                  </p>
                  <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-muted-foreground">
                    {ep.airDate && <span>{ep.airDate}</span>}
                    {ep.runtime != null && ep.runtime > 0 && (
                      <>
                        <span>·</span>
                        <span>{ep.runtime}m</span>
                      </>
                    )}
                    {ep.voteAverage > 0 && (
                      <>
                        <span>·</span>
                        <span className="inline-flex items-center gap-0.5">
                          <Star className="h-2 w-2 fill-yellow-400 text-yellow-400" />
                          {ep.voteAverage.toFixed(1)}
                        </span>
                      </>
                    )}
                  </div>
                  {ep.overview && (
                    <p className="text-[10px] text-muted-foreground mt-1 line-clamp-2 leading-tight">
                      {ep.overview}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {expanded && loading && !seasonDetail && (
        <div className="p-4 flex justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      )}
    </div>
  );
}
