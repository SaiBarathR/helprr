import { useMe } from '@/components/permission-provider';
import { tmdbMissingMessage } from '@/lib/config-error';
import { ApiError } from '@/lib/query-fetch';

/**
 * What to say when a TMDB route answered 409, which means TMDB is not connected
 * (null for any other failure).
 */
export function useTmdbMissing(error: unknown): string | null {
  const isAdmin = useMe()?.role === 'admin';
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  return tmdbMissingMessage(isAdmin);
}
