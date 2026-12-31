import {
  isValidExternalId,
  isValidMediaType,
  isValidSource,
  watchlistHrefFor,
} from '@/lib/watchlist-helpers';
import { NextResponse } from 'next/server';
import { can, type PermissionUser } from '@/lib/permissions';
import { resolveConnection } from '@/lib/arr-instances';
import { getAppTimeZone, startOfLocalDay } from '@/lib/timezone';
import type {
  AlertMediaType,
  AlertScope,
  AlertSource,
  CreateScheduledAlertInput,
  ReleaseKind,
  ScheduleMode,
  ScheduledAlertDraft,
} from '@/lib/scheduled-alerts/types';
import { ALERT_SCOPES, DEFAULT_OFFSET_MINUTES, RELEASE_KINDS, SCHEDULE_MODES, defaultReleaseTypes, defaultScheduleMode, defaultScopeForDraft } from '@/lib/scheduled-alerts/constants';

const MAX_TITLE_LEN = 200;
const MAX_POSTER_URL_LEN = 500;

/** A watchlist source, or Lidarr (music alerts). */
export function isAlertSource(v: string): v is AlertSource {
  return isValidSource(v) || v === 'LIDARR';
}

/** A watchlist media type, or music (Lidarr album and artist alerts). */
export function isAlertMediaType(v: string): v is AlertMediaType {
  return isValidMediaType(v) || v === 'music';
}

/**
 * Lidarr ids are only unique within one instance, so a music alert made on the
 * default instance (no instance in the page URL) is tied to that instance.
 */
export async function pinMusicInstance(draft: ScheduledAlertDraft): Promise<ScheduledAlertDraft> {
  if (draft.source !== 'LIDARR' || draft.instanceId) return draft;
  const connection = await resolveConnection('LIDARR').catch(() => null);
  return connection ? { ...draft, instanceId: connection.id } : draft;
}

/**
 * An alert on a Sonarr, Radarr or Lidarr title reads that library, so its owner
 * must still be allowed to see it. TMDB, TVDB and AniList alerts are about the
 * title itself, from Discover, the watchlist or Anime: for an owner who may not
 * see the library, a TMDB or TVDB one uses TMDB's dates (see the resolver). The API also takes pairs
 * no page makes: SONARR with a film and RADARR with a series read both apps, and
 * ANILIST with a series reads Sonarr by its own id (see the resolver).
 */
export function maySeeAlertLibrary(user: PermissionUser, { source, mediaType }: { source: string; mediaType: string }): boolean {
  if (source === 'LIDARR') return can(user, 'music.view');
  const readsSonarr = source === 'SONARR' || (mediaType === 'series' && (source === 'RADARR' || source === 'ANILIST'));
  const readsRadarr = source === 'RADARR' || (mediaType === 'movie' && source === 'SONARR');
  return (!readsSonarr || can(user, 'series.view')) && (!readsRadarr || can(user, 'movies.view'));
}

/** 403 for an alert on a library the user may not see: previewing or saving it answers with that library's titles and dates. */
export function alertLibraryForbidden(user: PermissionUser, alert: { source: string; mediaType: string }): NextResponse | null {
  if (maySeeAlertLibrary(user, alert)) return null;
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

export function isScheduleMode(v: string): v is ScheduleMode {
  return (SCHEDULE_MODES as readonly string[]).includes(v);
}

export function isAlertScope(v: string): v is AlertScope {
  return (ALERT_SCOPES as readonly string[]).includes(v);
}

/** Music alerts are for one album or an artist's next album; the other media never use those scopes. */
export function scopeFitsMediaType(scope: AlertScope, mediaType: string): boolean {
  return (mediaType === 'music') === (scope === 'album' || scope === 'artist');
}

export function isReleaseKind(v: string): v is ReleaseKind {
  return (RELEASE_KINDS as readonly string[]).includes(v);
}

export function parseReleaseTypes(raw: unknown): ReleaseKind[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is ReleaseKind => typeof v === 'string' && isReleaseKind(v));
}

export function validatePosterUrl(raw: string): string | null {
  if (raw.length > MAX_POSTER_URL_LEN) return null;
  if (!/^https?:\/\//i.test(raw)) return null;
  return raw;
}

export function validateInternalHref(raw: string): string | null {
  const value = raw.trim();
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.slice(0, 500);
}

export function defaultReminderLocal(releaseDate: string | null | undefined, timeZone: string): string {
  if (!releaseDate) {
    const tomorrow = startOfLocalDay(new Date(), timeZone);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    return tomorrow.toISOString();
  }
  const d = new Date(releaseDate);
  if (!Number.isFinite(d.getTime())) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) {
    const [y, m, day] = releaseDate.split('-').map(Number);
    const local = startOfLocalDay(new Date(), timeZone);
    local.setFullYear(y, m - 1, day);
    local.setHours(9, 0, 0, 0);
    return local.toISOString();
  }
  return d.toISOString();
}

export function applyOffset(releaseAt: Date, offsetMinutes: number): Date {
  return new Date(releaseAt.getTime() - offsetMinutes * 60_000);
}

export function normalizeDraft(raw: Record<string, unknown>): ScheduledAlertDraft | null {
  const source = typeof raw.source === 'string' ? raw.source.toUpperCase() : '';
  const externalId =
    typeof raw.externalId === 'string'
      ? raw.externalId
      : typeof raw.externalId === 'number'
        ? String(raw.externalId)
        : '';
  const mediaType = typeof raw.mediaType === 'string' ? raw.mediaType.toLowerCase() : '';
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, MAX_TITLE_LEN) : '';

  if (!isAlertSource(source) || !externalId || !isAlertMediaType(mediaType) || !title) return null;
  // Lidarr holds music only, and music comes only from Lidarr; its ids are numbers.
  if ((source === 'LIDARR') !== (mediaType === 'music')) return null;
  if (source === 'LIDARR' && !isValidExternalId(externalId)) return null;

  const posterUrl =
    typeof raw.posterUrl === 'string' ? validatePosterUrl(raw.posterUrl) ?? undefined : undefined;

  return {
    source,
    externalId,
    mediaType,
    title,
    subtitle: typeof raw.subtitle === 'string' ? raw.subtitle : null,
    year: typeof raw.year === 'number' && Number.isFinite(raw.year) ? raw.year : null,
    posterUrl: posterUrl ?? null,
    href:
      typeof raw.href === 'string'
        ? validateInternalHref(raw.href)
        : raw.href === null
          ? null
          : watchlistHrefFor(source, externalId, mediaType),
    instanceId: typeof raw.instanceId === 'string' ? raw.instanceId : null,
    releaseDate: typeof raw.releaseDate === 'string' ? raw.releaseDate : null,
    seasonNumber:
      typeof raw.seasonNumber === 'number' && Number.isFinite(raw.seasonNumber)
        ? raw.seasonNumber
        : null,
    episodeId:
      typeof raw.episodeId === 'number' && Number.isFinite(raw.episodeId) ? raw.episodeId : null,
    albumId: typeof raw.albumId === 'number' && Number.isFinite(raw.albumId) ? raw.albumId : null,
  };
}

export function parseCreateInput(body: Record<string, unknown>, fallbackTz: string): CreateScheduledAlertInput | { error: string } {
  const draft = normalizeDraft((body.draft as Record<string, unknown>) ?? body);
  if (!draft) return { error: 'Invalid media draft' };

  const scheduleMode =
    typeof body.scheduleMode === 'string' ? body.scheduleMode : defaultScheduleMode(draft);
  if (!isScheduleMode(scheduleMode)) return { error: 'Invalid scheduleMode' };

  // A music alert's scope says what its id is (album or artist), so it comes
  // from the draft, never from the request.
  if (draft.mediaType === 'music' && draft.albumId != null && String(draft.albumId) !== draft.externalId) {
    return { error: 'Invalid media draft' };
  }
  const scope =
    draft.mediaType !== 'music' && typeof body.scope === 'string' && isAlertScope(body.scope) && scopeFitsMediaType(body.scope, draft.mediaType)
      ? body.scope
      : defaultScopeForDraft(draft);

  const parsedReleaseTypes = parseReleaseTypes(body.releaseTypes);
  const releaseTypes =
    parsedReleaseTypes.length > 0 ? parsedReleaseTypes : defaultReleaseTypes(scope, draft.mediaType);
  const offsetMinutes =
    typeof body.offsetMinutes === 'number' && Number.isFinite(body.offsetMinutes)
      ? Math.max(0, Math.min(10_080, Math.round(body.offsetMinutes)))
      : DEFAULT_OFFSET_MINUTES;

  const timeZone =
    typeof body.timeZone === 'string' && body.timeZone.trim() ? body.timeZone.trim() : fallbackTz;

  let absoluteNotifyAt: string | null = null;
  if (scheduleMode === 'absolute') {
    const raw = body.absoluteNotifyAt;
    if (typeof raw !== 'string' || !raw.trim()) return { error: 'absoluteNotifyAt is required' };
    const d = new Date(raw);
    if (!Number.isFinite(d.getTime())) return { error: 'Invalid absoluteNotifyAt' };
    if (d.getTime() < Date.now() - 60_000) return { error: 'Reminder must be in the future' };
    absoluteNotifyAt = d.toISOString();
  }

  return {
    draft,
    scheduleMode,
    scope,
    releaseTypes,
    offsetMinutes,
    timeZone,
    absoluteNotifyAt,
  };
}

export function ruleSummary(args: {
  scheduleMode: ScheduleMode;
  scope: AlertScope;
  releaseTypes: ReleaseKind[];
  offsetMinutes: number;
}): string {
  if (args.scheduleMode === 'absolute') return 'Custom date/time';
  const kinds = args.releaseTypes.length ? args.releaseTypes.join(', ') : args.scope;
  const offset =
    args.offsetMinutes === 0 ? 'at release' : `${args.offsetMinutes}m before`;
  return `${kinds} · ${offset}`;
}

export function resolveHref(draft: ScheduledAlertDraft): string | null {
  if (draft.href) return draft.href;
  if (draft.href === null) return null;
  return watchlistHrefFor(draft.source, draft.externalId, draft.mediaType);
}

export function getDefaultTimeZone(userTz?: string | null): string {
  return userTz && userTz.trim() ? userTz : getAppTimeZone();
}
