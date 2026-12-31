import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireAuth, requireUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import type { Capability } from '@/lib/capabilities';
import { pollingService } from '@/lib/polling-service';
import { disableCachingAndPurgeCaches } from '@/lib/cache/admin';
import { setCachedAnilistTtlSettings, setCachedCacheImagesEnabled } from '@/lib/cache/state';
import { getOrCreateAppSettings } from '@/lib/app-settings';
import { DEFAULT_SERVICE_DOWN_ALERT_DELAY_SECS, MAX_SERVICE_DOWN_ALERT_DELAY_SECS } from '@/lib/service-down-alert-delay';
import { DEFAULT_TORRENT_STALLED_ALERT_MINS, MAX_TORRENT_STALLED_ALERT_MINS, MIN_TORRENT_STALLED_ALERT_MINS } from '@/lib/torrent-stalled-alert';
import { configureLogger } from '@/lib/logger';
import { configureApiLogging, withApiLogging } from '@/lib/api-logger';
import { getEnvTimeZone, isValidTimeZone, setAppTimeZone } from '@/lib/timezone';
import { normalizeRegionCode } from '@/lib/region';
import { recordSettingsUpdated } from '@/lib/security-audit';

const LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error']);
const UPCOMING_NOTIFY_MODES = new Set(['before_air', 'daily_digest']);
const ACTIVITY_DIGEST_MODES = new Set(['off', 'daily', 'weekly']);

// The AppSettings fields a member may write when an admin gives them that
// settings page: exactly what the Logging and Storage pages save. Every other
// field (polling, time zone, region, notification timing, …) stays admin-only,
// and so do the failed request/response body switches on the Logging page
// (owner, 2026-11-14): they decide what request content lands on disk.
const CAPABILITY_FIELDS: ReadonlyArray<readonly [Capability, ReadonlySet<string>]> = [
  ['settings.logging', new Set([
    'logEnabled', 'logLevel', 'logMaxFileMb', 'logRetentionDays', 'logClientConsoleEnabled',
  ])],
  ['settings.storage', new Set(['cacheImagesEnabled'])],
];

/**
 * Admins write any field. Anyone else only a non-empty set of fields that all
 * belong to settings pages they hold; an unknown or admin-only key fails closed.
 */
function appSettingsWriteAllowed(user: Parameters<typeof can>[0], body: unknown): boolean {
  if (user.role === 'admin') return true;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  const allowed = CAPABILITY_FIELDS.filter(([cap]) => can(user, cap)).map(([, fields]) => fields);
  return keys.length > 0 && keys.every((key) => allowed.some((fields) => fields.has(key)));
}

// Everyone reads these settings, so neither GET nor PUT returns what has its own,
// closed route: the database backup time and schedule (/api/admin/database-backup),
// the low-space alerts, which name the server's mount paths
// (/api/settings/disk-thresholds), and the bandwidth schedule
// (/api/qbittorrent/bandwidth-schedule).
function forEveryone<T extends Record<string, unknown>>(settings: T) {
  const {
    /* eslint-disable @typescript-eslint/no-unused-vars */
    lastDatabaseBackupAt, databaseBackupSchedule, databaseBackupHour, databaseBackupDayOfWeek,
    databaseBackupKeep, databaseBackupAlertDays, databaseBackupScheduledAt, databaseBackupAlertedAt,
    diskThresholds, diskAlertState, qbtBandwidthSchedule,
    /* eslint-enable @typescript-eslint/no-unused-vars */
    ...rest
  } = settings;
  return rest;
}

function parseIntegerSetting(
  value: unknown,
  label: string,
  min: number,
  max: number
): { value: number } | { error: NextResponse } {
  const rangeError = {
    error: NextResponse.json(
      { error: `${label} must be between ${min} and ${max}` },
      { status: 400 }
    ),
  };
  let parsed: number;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return rangeError;
    parsed = value;
  } else if (typeof value === 'string' && /^\s*-?\d+\s*$/.test(value)) {
    parsed = parseInt(value, 10);
  } else {
    return rangeError;
  }
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return rangeError;
  }
  return { value: parsed };
}

/**
 * Retrieve the singleton application settings, creating a record with defaults if none exists.
 *
 * @returns The app settings record (singleton) as persisted in the database.
 */
async function getHandler() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const settings = forEveryone(await getOrCreateAppSettings());

    return NextResponse.json({
      ...settings,
      envTimeZone: getEnvTimeZone(),
    });
  } catch (error) {
    console.error('Failed to fetch settings:', error);
    return NextResponse.json(
      { error: 'Failed to fetch settings' },
      { status: 500 }
    );
  }
}

/**
 * Update or create the singleton application settings using values from the request body.
 *
 * Accepts a JSON body with any of the following optional fields to update the singleton settings:
 * `pollingIntervalSecs`, `activityRefreshIntervalSecs`, `torrentsRefreshIntervalSecs`,
 * `upcomingNotifyMode`, `upcomingNotifyBeforeMins`, `upcomingDailyNotifyHour`.
 *
 * @param request - Incoming Next.js request whose JSON body supplies the settings to set or update.
 * @returns The resulting settings object as JSON on success; on failure returns `{ error: 'Failed to update settings' }` with HTTP status 500.
 */
async function putHandler(request: NextRequest) {
  // The singleton AppSettings is global infrastructure (polling intervals,
  // logging, timezone, etc.): admins write it, and a member only the fields of
  // a settings page an admin gave them (appSettingsWriteAllowed). Genuinely
  // personal settings live on the per-user UserSettings route.
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const body = await request.json();
    if (!appSettingsWriteAllowed(auth.user, body)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const {
      pollingIntervalSecs,
      activityRefreshIntervalSecs, torrentsRefreshIntervalSecs,
      upcomingNotifyMode, upcomingNotifyBeforeMins, upcomingDailyNotifyHour,
      cacheImagesEnabled,
      timeZone,
      logEnabled,
      logLevel,
      logMaxFileMb,
      logRetentionDays,
      notificationHistoryRetentionDays,
      logClientConsoleEnabled,
      logFailedRequestBodies,
      logFailedResponseBodies,
      watchProviderRegion,
      activityDigestMode, activityDigestHour, activityDigestDayOfWeek,
      notificationGroupingEnabled,
      serviceDownAlertDelaySecs,
      torrentStalledAlertMins,
      animeAutoMapEnabled, animeAutoMapHour,
      updateCheckEnabled,
      anilistSectionsTtlMin, anilistBrowseTtlMin, anilistDetailTtlMin, anilistAiringTtlMin,
    } = body;

    const current = await prisma.appSettings.findUnique({
      where: { id: 'singleton' },
    });

    const data: Record<string, unknown> = {};
    if (pollingIntervalSecs !== undefined) {
      const parsed = parseIntegerSetting(pollingIntervalSecs, 'Polling interval', 1, 86_400);
      if ('error' in parsed) return parsed.error;
      data.pollingIntervalSecs = parsed.value;
    }
    if (activityRefreshIntervalSecs !== undefined) {
      const parsed = parseIntegerSetting(activityRefreshIntervalSecs, 'Activity refresh interval', 1, 86_400);
      if ('error' in parsed) return parsed.error;
      data.activityRefreshIntervalSecs = parsed.value;
    }
    if (torrentsRefreshIntervalSecs !== undefined) {
      const parsed = parseIntegerSetting(torrentsRefreshIntervalSecs, 'Torrents refresh interval', 1, 86_400);
      if ('error' in parsed) return parsed.error;
      data.torrentsRefreshIntervalSecs = parsed.value;
    }
    if (upcomingNotifyMode !== undefined) {
      if (typeof upcomingNotifyMode !== 'string' || !UPCOMING_NOTIFY_MODES.has(upcomingNotifyMode)) {
        return NextResponse.json(
          { error: 'Invalid upcoming notification mode' },
          { status: 400 }
        );
      }
      data.upcomingNotifyMode = upcomingNotifyMode;
    }
    if (upcomingNotifyBeforeMins !== undefined) {
      const parsed = parseIntegerSetting(upcomingNotifyBeforeMins, 'Upcoming notification lead time', 0, 10_080);
      if ('error' in parsed) return parsed.error;
      data.upcomingNotifyBeforeMins = parsed.value;
    }
    if (upcomingDailyNotifyHour !== undefined) {
      const parsed = parseIntegerSetting(upcomingDailyNotifyHour, 'Upcoming daily notification hour', 0, 23);
      if ('error' in parsed) return parsed.error;
      data.upcomingDailyNotifyHour = parsed.value;
    }
    if (cacheImagesEnabled !== undefined)
      data.cacheImagesEnabled = Boolean(cacheImagesEnabled);
    if (timeZone !== undefined) {
      const nextTimeZone = typeof timeZone === 'string' && timeZone.trim().length > 0
        ? timeZone.trim()
        : getEnvTimeZone();
      if (!isValidTimeZone(nextTimeZone)) {
        return NextResponse.json(
          { error: 'Invalid timezone' },
          { status: 400 }
        );
      }
      data.timeZone = nextTimeZone;
    }
    // Strict booleans, like the other switches: Boolean("false") would turn logging on.
    const logSwitches = { logEnabled, logClientConsoleEnabled, logFailedRequestBodies, logFailedResponseBodies };
    for (const [field, value] of Object.entries(logSwitches)) {
      if (value === undefined) continue;
      if (typeof value !== 'boolean') {
        return NextResponse.json(
          { error: `${field} must be a boolean` },
          { status: 400 }
        );
      }
      data[field] = value;
    }
    if (logLevel !== undefined) {
      if (typeof logLevel !== 'string' || !LOG_LEVELS.has(logLevel)) {
        return NextResponse.json(
          { error: 'Invalid log level' },
          { status: 400 }
        );
      }
      data.logLevel = logLevel;
    }
    if (logMaxFileMb !== undefined) {
      const parsed = Number(logMaxFileMb);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1024) {
        return NextResponse.json(
          { error: 'Log max file size must be between 1 and 1024 MB' },
          { status: 400 }
        );
      }
      data.logMaxFileMb = parsed;
    }
    if (logRetentionDays !== undefined) {
      const parsed = Number(logRetentionDays);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
        return NextResponse.json(
          { error: 'Log retention must be between 1 and 3650 days' },
          { status: 400 }
        );
      }
      data.logRetentionDays = parsed;
    }
    if (notificationHistoryRetentionDays !== undefined) {
      const parsed = Number(notificationHistoryRetentionDays);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
        return NextResponse.json(
          { error: 'Notification history retention must be between 1 and 3650 days' },
          { status: 400 }
        );
      }
      data.notificationHistoryRetentionDays = parsed;
    }
    if (watchProviderRegion !== undefined) {
      const code = normalizeRegionCode(watchProviderRegion);
      if (!code) {
        return NextResponse.json(
          { error: 'Watch provider region must be a 2-letter ISO 3166-1 alpha-2 code' },
          { status: 400 }
        );
      }
      data.watchProviderRegion = code;
    }
    if (activityDigestMode !== undefined) {
      if (typeof activityDigestMode !== 'string' || !ACTIVITY_DIGEST_MODES.has(activityDigestMode)) {
        return NextResponse.json(
          { error: 'Invalid activity digest mode' },
          { status: 400 }
        );
      }
      data.activityDigestMode = activityDigestMode;
    }
    if (activityDigestHour !== undefined) {
      const parsed = parseIntegerSetting(activityDigestHour, 'Activity digest hour', 0, 23);
      if ('error' in parsed) return parsed.error;
      data.activityDigestHour = parsed.value;
    }
    if (activityDigestDayOfWeek !== undefined) {
      const parsed = parseIntegerSetting(activityDigestDayOfWeek, 'Activity digest day of week', 0, 6);
      if ('error' in parsed) return parsed.error;
      data.activityDigestDayOfWeek = parsed.value;
    }
    if (notificationGroupingEnabled !== undefined) {
      // Strict check — Boolean('false') would silently flip the toggle.
      if (typeof notificationGroupingEnabled !== 'boolean') {
        return NextResponse.json(
          { error: 'Notification grouping enabled must be a boolean' },
          { status: 400 }
        );
      }
      data.notificationGroupingEnabled = notificationGroupingEnabled;
    }
    if (serviceDownAlertDelaySecs !== undefined) {
      const parsed = parseIntegerSetting(serviceDownAlertDelaySecs, 'Service down alert delay', 0, MAX_SERVICE_DOWN_ALERT_DELAY_SECS);
      if ('error' in parsed) return parsed.error;
      data.serviceDownAlertDelaySecs = parsed.value;
    }
    if (torrentStalledAlertMins !== undefined) {
      const parsed = parseIntegerSetting(torrentStalledAlertMins, 'Torrent stalled alert time', MIN_TORRENT_STALLED_ALERT_MINS, MAX_TORRENT_STALLED_ALERT_MINS);
      if ('error' in parsed) return parsed.error;
      data.torrentStalledAlertMins = parsed.value;
    }
    if (animeAutoMapEnabled !== undefined) {
      // Strict check — Boolean('false') would silently enable the nightly job.
      if (typeof animeAutoMapEnabled !== 'boolean') {
        return NextResponse.json(
          { error: 'Anime auto-map enabled must be a boolean' },
          { status: 400 }
        );
      }
      data.animeAutoMapEnabled = animeAutoMapEnabled;
    }
    if (animeAutoMapHour !== undefined) {
      const parsed = parseIntegerSetting(animeAutoMapHour, 'Anime auto-map hour', 0, 23);
      if ('error' in parsed) return parsed.error;
      data.animeAutoMapHour = parsed.value;
    }
    if (updateCheckEnabled !== undefined) {
      // Strict check — Boolean('false') would silently keep the release check on.
      if (typeof updateCheckEnabled !== 'boolean') {
        return NextResponse.json(
          { error: 'Update check enabled must be a boolean' },
          { status: 400 }
        );
      }
      data.updateCheckEnabled = updateCheckEnabled;
    }
    // AniList cache TTLs, in minutes (max 30 days).
    if (anilistSectionsTtlMin !== undefined) {
      const parsed = parseIntegerSetting(anilistSectionsTtlMin, 'AniList sections cache TTL', 1, 43_200);
      if ('error' in parsed) return parsed.error;
      data.anilistSectionsTtlMin = parsed.value;
    }
    if (anilistBrowseTtlMin !== undefined) {
      const parsed = parseIntegerSetting(anilistBrowseTtlMin, 'AniList search cache TTL', 1, 43_200);
      if ('error' in parsed) return parsed.error;
      data.anilistBrowseTtlMin = parsed.value;
    }
    if (anilistDetailTtlMin !== undefined) {
      const parsed = parseIntegerSetting(anilistDetailTtlMin, 'AniList detail cache TTL', 1, 43_200);
      if ('error' in parsed) return parsed.error;
      data.anilistDetailTtlMin = parsed.value;
    }
    if (anilistAiringTtlMin !== undefined) {
      const parsed = parseIntegerSetting(anilistAiringTtlMin, 'AniList airing cache TTL', 1, 43_200);
      if ('error' in parsed) return parsed.error;
      data.anilistAiringTtlMin = parsed.value;
    }

    const settings = await prisma.appSettings.upsert({
      where: { id: 'singleton' },
      update: data,
      create: {
        id: 'singleton',
        pollingIntervalSecs: (data.pollingIntervalSecs as number | undefined) ?? 30,
        activityRefreshIntervalSecs: (data.activityRefreshIntervalSecs as number | undefined) ?? 5,
        torrentsRefreshIntervalSecs: (data.torrentsRefreshIntervalSecs as number | undefined) ?? 5,
        cacheImagesEnabled: (data.cacheImagesEnabled as boolean | undefined) ?? true,
        timeZone: (data.timeZone as string | undefined) ?? getEnvTimeZone(),
        logEnabled: (data.logEnabled as boolean | undefined) ?? true,
        logLevel: (data.logLevel as string | undefined) ?? 'debug',
        logMaxFileMb: (data.logMaxFileMb as number | undefined) ?? 50,
        logRetentionDays: (data.logRetentionDays as number | undefined) ?? 30,
        notificationHistoryRetentionDays:
          (data.notificationHistoryRetentionDays as number | undefined) ?? 90,
        logClientConsoleEnabled: (data.logClientConsoleEnabled as boolean | undefined) ?? true,
        logFailedRequestBodies: (data.logFailedRequestBodies as boolean | undefined) ?? false,
        logFailedResponseBodies: (data.logFailedResponseBodies as boolean | undefined) ?? false,
        upcomingNotifyMode: (data.upcomingNotifyMode as string | undefined) ?? 'before_air',
        upcomingNotifyBeforeMins: (data.upcomingNotifyBeforeMins as number | undefined) ?? 60,
        upcomingDailyNotifyHour: (data.upcomingDailyNotifyHour as number | undefined) ?? 9,
        watchProviderRegion: (data.watchProviderRegion as string | undefined) ?? 'US',
        activityDigestMode: (data.activityDigestMode as string | undefined) ?? 'off',
        activityDigestHour: (data.activityDigestHour as number | undefined) ?? 8,
        activityDigestDayOfWeek: (data.activityDigestDayOfWeek as number | undefined) ?? 1,
        notificationGroupingEnabled: (data.notificationGroupingEnabled as boolean | undefined) ?? true,
        serviceDownAlertDelaySecs:
          (data.serviceDownAlertDelaySecs as number | undefined) ?? DEFAULT_SERVICE_DOWN_ALERT_DELAY_SECS,
        torrentStalledAlertMins:
          (data.torrentStalledAlertMins as number | undefined) ?? DEFAULT_TORRENT_STALLED_ALERT_MINS,
        animeAutoMapEnabled: (data.animeAutoMapEnabled as boolean | undefined) ?? true,
        animeAutoMapHour: (data.animeAutoMapHour as number | undefined) ?? 0,
        updateCheckEnabled: (data.updateCheckEnabled as boolean | undefined) ?? true,
        anilistSectionsTtlMin: (data.anilistSectionsTtlMin as number | undefined) ?? 5,
        anilistBrowseTtlMin: (data.anilistBrowseTtlMin as number | undefined) ?? 10,
        anilistDetailTtlMin: (data.anilistDetailTtlMin as number | undefined) ?? 1440,
        anilistAiringTtlMin: (data.anilistAiringTtlMin as number | undefined) ?? 10,
      },
    });

    await recordSettingsUpdated(request, auth.user, 'Server settings', Object.keys(data));

    setCachedCacheImagesEnabled(settings.cacheImagesEnabled);
    setCachedAnilistTtlSettings({
      sectionsTtlMin: settings.anilistSectionsTtlMin,
      browseTtlMin: settings.anilistBrowseTtlMin,
      detailTtlMin: settings.anilistDetailTtlMin,
      airingTtlMin: settings.anilistAiringTtlMin,
    });
    setAppTimeZone(settings.timeZone);
    configureLogger({
      timeZone: settings.timeZone,
      level: settings.logLevel as 'debug' | 'info' | 'warn' | 'error',
      maxFileMb: settings.logMaxFileMb,
      retentionDays: settings.logRetentionDays,
      enabled: settings.logEnabled,
    });
    configureApiLogging({
      enabled: settings.logEnabled,
      failedRequestBodies: settings.logFailedRequestBodies,
      failedResponseBodies: settings.logFailedResponseBodies,
    });

    const disabledNow = (current?.cacheImagesEnabled ?? true) && settings.cacheImagesEnabled === false;
    let cachePurge: Awaited<ReturnType<typeof disableCachingAndPurgeCaches>> | null = null;
    if (disabledNow) {
      try {
        cachePurge = await disableCachingAndPurgeCaches();
      } catch (cachePurgeError) {
        console.error('Failed to purge cache after disabling image caching', {
          message: cachePurgeError instanceof Error ? cachePurgeError.message : String(cachePurgeError),
          stack: cachePurgeError instanceof Error ? cachePurgeError.stack : undefined,
        });
        cachePurge = null;
      }
    }

    if (data.pollingIntervalSecs !== undefined) {
      try {
        pollingService.restart((data.pollingIntervalSecs as number) * 1000);
      } catch (restartError) {
        console.warn('Failed to restart polling service after settings update', {
          pollingIntervalSecs: data.pollingIntervalSecs,
          error: restartError,
        });
      }
    }

    return NextResponse.json({
      ...forEveryone(settings),
      envTimeZone: getEnvTimeZone(),
      cachePurge,
    });
  } catch (error) {
    console.error('Failed to update settings:', error);
    return NextResponse.json(
      { error: 'Failed to update settings' },
      { status: 500 }
    );
  }
}

export const GET = withApiLogging(getHandler, 'api/settings');
export const PUT = withApiLogging(putHandler, 'api/settings');
