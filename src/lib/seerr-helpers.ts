import type { SeerrClient } from '@/lib/seerr-client';
import type { SeerrMediaDetail, SeerrRequest } from '@/types/seerr';
import { logger } from '@/lib/logger';
import { unofferedChoices, type SeerrChoices } from '@/lib/seerr-choices';
import { getSeerrClient } from '@/lib/service-helpers';

// Each of the two reads behind the check; the member or admin waits for them.
const CHOICES_TIMEOUT_MS = 8_000;

export const CHOICES_UNCHECKED =
  'Seerr could not list its options just now, so the ones chosen for this request could not be checked. Try again in a moment.';

/**
 * Asks Seerr which of a member's choices it does not offer for this kind of
 * request. Null when Seerr does not say: the caller must then neither store the
 * choices nor pass them on. Without a choice there is nothing to ask.
 */
export async function findUnofferedChoices(
  mediaType: 'movie' | 'tv',
  is4k: boolean,
  choices: SeerrChoices
): Promise<SeerrChoices | null> {
  const chosen = choices.serverId != null || choices.profileId != null || !!choices.rootFolder
    || choices.languageProfileId != null || !!choices.tags?.length;
  if (!chosen) return {};
  try {
    const client = await getSeerrClient();
    const offered = await client.getServiceData(mediaType === 'tv' ? 'sonarr' : 'radarr', {
      is4k,
      serverId: choices.serverId ?? undefined,
      timeout: CHOICES_TIMEOUT_MS,
    });
    return unofferedChoices(offered, choices);
  } catch (err) {
    logger.warn('Seerr request options could not be checked', { err }, { scope: 'seerr-helpers' });
    return null;
  }
}

const DETAIL_CACHE_TTL_MS = 10 * 60 * 1000;
const DETAIL_CACHE_MAX = 500;
const detailCache = new Map<string, { value: SeerrMediaDetail | null; at: number }>();

export async function getCachedSeerrMediaDetail(
  client: SeerrClient,
  mediaType: 'movie' | 'tv',
  tmdbId: number
): Promise<SeerrMediaDetail | null> {
  const key = `${mediaType}:${tmdbId}`;
  const hit = detailCache.get(key);
  if (hit && Date.now() - hit.at < DETAIL_CACHE_TTL_MS) return hit.value;
  try {
    const detail = await client.getMediaDetail(mediaType, tmdbId);
    detailCache.delete(key);
    detailCache.set(key, { value: detail, at: Date.now() });
    while (detailCache.size > DETAIL_CACHE_MAX) {
      const oldest = detailCache.keys().next().value;
      if (oldest === undefined) break;
      detailCache.delete(oldest);
    }
    return detail;
  } catch {
    detailCache.set(key, { value: null, at: Date.now() });
    return null;
  }
}

const TITLE_MAX = 60;

function truncate(s: string, max = TITLE_MAX): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function formatSeasonList(seasons: SeerrRequest['seasons']): string | null {
  if (!seasons || seasons.length === 0) return null;
  const nums = seasons
    .map((s) => s.seasonNumber)
    .filter((n): n is number => typeof n === 'number')
    .sort((a, b) => a - b);
  if (nums.length === 0) return null;
  return nums.map((n) => `S${String(n).padStart(2, '0')}`).join(', ');
}

/**
 * Produce the human-readable media phrase used in Seerr push notification
 * bodies. Falls back to the legacy generic label when TMDB metadata is
 * unavailable so notifications still fire on outage.
 */
export function formatSeerrMediaLabel(
  req: Pick<SeerrRequest, 'type' | 'seasons' | 'is4k'>,
  detail: SeerrMediaDetail | null | undefined
): string {
  return withVersion(mediaLabel(req, detail), req.is4k);
}

/** Someone can ask for a title in both versions, so a notice names the 4K one. */
export function withVersion(label: string, is4k: boolean): string {
  return is4k ? `${label} in 4K` : label;
}

function mediaLabel(
  req: Pick<SeerrRequest, 'type' | 'seasons'>,
  detail: SeerrMediaDetail | null | undefined
): string {
  const name = detail?.title || detail?.name;
  if (!name) return req.type === 'tv' ? 'TV series' : 'movie';

  if (req.type === 'movie') {
    const year = detail?.releaseDate
      ? Number.parseInt(detail.releaseDate.slice(0, 4), 10) || null
      : null;
    return truncate(year ? `${name} (${year})` : name);
  }

  const seasonsLabel = formatSeasonList(req.seasons);
  return truncate(seasonsLabel ? `${name} · ${seasonsLabel}` : name);
}
