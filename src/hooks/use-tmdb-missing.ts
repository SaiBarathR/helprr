import { useMe } from '@/components/permission-provider';
import { ApiError } from '@/lib/query-fetch';

/**
 * What to say when a TMDB route answered 409, which means TMDB is not connected
 * (null for any other failure). Only an admin can open its settings.
 */
export function useTmdbMissing(error: unknown): string | null {
  const isAdmin = useMe()?.role === 'admin';
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  return isAdmin ? 'TMDB is not connected. Add it in Settings.' : 'TMDB is not connected. Ask an admin to add it.';
}
