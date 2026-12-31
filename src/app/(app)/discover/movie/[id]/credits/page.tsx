'use no memo';
'use client';

import { useMemo } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { CreditsListPage, type CreditPerson } from '@/components/media/credits-list-page';
import { jsonFetcher } from '@/lib/query-fetch';
import { queryKeys } from '@/lib/query-keys';
import { useTmdbMissing } from '@/hooks/use-tmdb-missing';
import type { DiscoverMovieFullDetail } from '@/types';

const EMPTY_CREDITS: CreditPerson[] = [];

export default function DiscoverMovieCreditsPage() {
  const { id } = useParams();
  const searchParams = useSearchParams();
  const movieId = Number(id);
  const initialTab = searchParams.get('type') === 'crew' ? 'crew' : 'cast';

  const creditsQuery = useQuery({
    queryKey: queryKeys.discoverCredits('movie', movieId),
    queryFn: jsonFetcher<DiscoverMovieFullDetail>(`/api/discover/movie/${movieId}`),
    enabled: Number.isFinite(movieId) && movieId > 0,
  });
  const { data } = creditsQuery;
  const initialError = creditsQuery.isError && data === undefined;
  const tmdbMissing = useTmdbMissing(creditsQuery.error);

  const cast = useMemo<CreditPerson[]>(
    () =>
      data?.cast.map((c) => ({
        id: c.id,
        name: c.name,
        imagePath: c.profilePath,
        role: c.character,
      })) ?? EMPTY_CREDITS,
    [data]
  );
  const crew = useMemo<CreditPerson[]>(
    () =>
      data?.crew.map((c) => ({
        id: c.id,
        name: c.name,
        imagePath: c.profilePath,
        role: c.job,
        department: c.department,
      })) ?? EMPTY_CREDITS,
    [data]
  );

  return (
    <CreditsListPage
      mediaTitle={data?.title ?? ''}
      cast={cast}
      crew={crew}
      cacheService="tmdb"
      loading={creditsQuery.isLoading && data === undefined}
      initialTab={initialTab}
      errorMessage={initialError ? tmdbMissing ?? "Couldn't load credits. Try again." : null}
      onRetry={tmdbMissing ? undefined : () => void creditsQuery.refetch()}
      retrying={creditsQuery.isFetching}
    />
  );
}
