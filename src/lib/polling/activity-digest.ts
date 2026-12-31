// The daily or weekly digest of what happened, once per window.
import { prisma } from '@/lib/db';
import { startOfLocalDay, toZonedDate, dateInTimeZone } from '@/lib/timezone';
import { buildActivityDigest, type ActivityDigestPeriod } from '@/lib/digests/build-activity-digest';
import { ADMIN_ONLY_EVENT_TYPES, EVENT_TYPE_TO_CAPABILITY } from '@/lib/capabilities';
import { can } from '@/lib/permissions';
import { SERVICE_VIEW_CAPABILITY } from '@/lib/server/service-capabilities';
import { logger } from '@/lib/logger';
import { noteJobSkipped } from '@/lib/polling-job-report';
import { notifyAndLog, type CycleContext } from './shared';

type DigestRows = Parameters<typeof buildActivityDigest>[0]['rows'];

// The apps whose rows name what is in a library, and who may see it.
const LIBRARIES = [
  { source: 'sonarr', name: 'series', viewCap: SERVICE_VIEW_CAPABILITY.SONARR },
  { source: 'radarr', name: 'movies', viewCap: SERVICE_VIEW_CAPABILITY.RADARR },
  { source: 'lidarr', name: 'music', viewCap: SERVICE_VIEW_CAPABILITY.LIDARR },
] as const;
type Library = (typeof LIBRARIES)[number];

function rowSource(row: { metadata: unknown }): unknown {
  return (row.metadata as Record<string, unknown> | null)?.source;
}

// Counted in the admins' digest only: a line like "3 Jellyfin" already tells
// a member that others were watching.
function isAdminOnly(row: { eventType: string }): boolean {
  return ADMIN_ONLY_EVENT_TYPES.has(row.eventType as never);
}

// A digest quotes a health warning's text, so it follows the same capability.
function isHealth(row: { eventType: string }): boolean {
  return !isAdminOnly(row) && EVENT_TYPE_TO_CAPABILITY[row.eventType as keyof typeof EVENT_TYPE_TO_CAPABILITY] === 'notify.health';
}

export async function checkActivityDigest(context: CycleContext): Promise<void> {
  const settings = await context.getSettings();
  const mode = settings.activityDigestMode;
  if (mode !== 'daily' && mode !== 'weekly') return;

  const period: ActivityDigestPeriod = mode;
  const timeZone = settings.timeZone;
  const now = new Date(context.startedAtMs);
  const zoned = toZonedDate(now, timeZone);
  const localHour = zoned.getHours();
  const localDow = zoned.getDay(); // 0=Sun..6=Sat
  const localDateLabel = `${zoned.getFullYear()}-${String(zoned.getMonth() + 1).padStart(2, '0')}-${String(zoned.getDate()).padStart(2, '0')}`;

  // Catch-up: fire on the first poll AT OR AFTER the configured hour rather
  // than only on the exact hour, so a missed hour (downtime, deploy, DST gap)
  // still sends later the same day. The per-window dedupeKey below guarantees
  // it only sends once.
  if (localHour < settings.activityDigestHour) {
    logger.debug('Skipping activity digest before configured hour', {
      period,
      localHour,
      digestHour: settings.activityDigestHour,
      timeZone,
    }, { scope: 'polling' });
    noteJobSkipped();
    return;
  }

  if (period === 'weekly' && localDow !== settings.activityDigestDayOfWeek) {
    logger.debug('Skipping activity digest outside configured day-of-week', {
      period,
      localDow,
      digestDayOfWeek: settings.activityDigestDayOfWeek,
      timeZone,
    }, { scope: 'polling' });
    noteJobSkipped();
    return;
  }

  // dedupeKey carries period + local date so a daily digest and a weekly
  // digest landing on the same morning don't collide. notifyEvent itself does
  // NOT dedupe (it only stamps dedupeKey onto the history row it writes), so
  // the findFirst guard below is what prevents re-sending within the window —
  // do not remove it.
  const dedupeKey = `activity-digest-${period}-${localDateLabel}`;
  const existing = await prisma.notificationHistory.findFirst({
    where: { eventType: 'activityDigest', dedupeKey },
    select: { id: true },
  });
  if (existing) {
    logger.debug('Skipping duplicate activity digest in same window', {
      period,
      dedupeKey,
    }, { scope: 'polling' });
    noteJobSkipped();
    return;
  }

  // Pull the digest window, aligned to the local calendar. Windows are
  // computed via calendar arithmetic (not fixed ms math) so a DST transition
  // inside the window doesn't shift the boundary by an hour.
  //   daily  = the prior full local day [yesterday 00:00, today 00:00) — fired
  //            in the morning it summarizes the complete previous day rather
  //            than the few hours since midnight.
  //   weekly = the trailing 7 local days (today plus the prior six), ending now.
  const dayStart = startOfLocalDay(now, timeZone);
  const windowStart =
    period === 'daily'
      ? dateInTimeZone(timeZone, zoned.getFullYear(), zoned.getMonth(), zoned.getDate() - 1)
      : dateInTimeZone(timeZone, zoned.getFullYear(), zoned.getMonth(), zoned.getDate() - 6);
  // Daily is a closed prior-day window; weekly runs up to now (no upper bound).
  const createdAt =
    period === 'daily' ? { gte: windowStart, lt: dayStart } : { gte: windowStart };
  const rows = await prisma.notificationHistory.findMany({
    where: {
      createdAt,
      // Don't summarize the digest itself.
      eventType: { not: 'activityDigest' },
    },
    select: { eventType: true, body: true, metadata: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });

  const digest = buildActivityDigest({ period, rows });
  if (digest.eventCount === 0) {
    logger.debug('Skipping activity digest: nothing happened in the window', {
      period,
      windowStart: windowStart.toISOString(),
    }, { scope: 'polling' });
    return;
  }

  // Rows from Sonarr, Radarr and Lidarr name shows, films and albums, which only
  // people who may see that library are told about. The full digest is marked
  // with the ones it names, so notifyEvent sends it only to people who may see
  // them all (includesSources), and everyone else gets one built without the
  // rows they may not see. Admin-only events work the same (includesAdminEvents),
  // and health alerts for people without notify.health (includesHealth).
  const included = LIBRARIES.filter((library) => rows.some((row) => rowSource(row) === library.source));
  const hasAdminEvents = rows.some(isAdminOnly);
  const hasHealth = rows.some(isHealth);
  if (included.length > 0 || hasAdminEvents || hasHealth) {
    const allSent = await sendPartialDigests(period, windowStart, rows, included, hasAdminEvents, hasHealth, dedupeKey);
    // The full digest's row ends the window (the guard above), so it waits for
    // the next poll to try again the one that could not be recorded.
    if (!allSent) return;
  }

  await notifyAndLog({
    eventType: 'activityDigest',
    title: digest.title,
    body: digest.body,
    dedupeKey,
    metadata: {
      source: 'digest',
      period,
      windowStart: windowStart.toISOString(),
      eventCount: digest.eventCount,
      sourceCounts: digest.sourceCounts,
      ...(included.length > 0 ? { includesSources: included.map((library) => library.source) } : {}),
      ...(hasAdminEvents ? { includesAdminEvents: true } : {}),
      ...(hasHealth ? { includesHealth: true } : {}),
      redirect: '/notifications',
    },
    url: '/notifications',
  }, {
    service: 'digest',
    reason: 'activity-digest',
    period,
    dedupeKey,
  });
}

/**
 * The digests for active users who may not see every library in the window, its
 * health alerts or its admin-only events: one per set of hidden parts, targeted at the users it fits. Sent before the
 * full digest, whose row is the window's dedupe guard above, so each checks its
 * own key: a retry after the full digest failed sends it once. False when one
 * could not be recorded.
 */
async function sendPartialDigests(
  period: ActivityDigestPeriod,
  windowStart: Date,
  rows: DigestRows,
  included: Library[],
  hasAdminEvents: boolean,
  hasHealth: boolean,
  fullDedupeKey: string,
): Promise<boolean> {
  const users = await prisma.user.findMany({
    where: { status: 'active' },
    select: { id: true, role: true, template: true, permissions: true },
  });
  const groups = new Map<string, { hidden: Library[]; hideHealth: boolean; hideAdminEvents: boolean; userIds: string[] }>();
  for (const user of users) {
    const hidden = included.filter((library) => !can(user, library.viewCap));
    const hideAdminEvents = hasAdminEvents && user.role !== 'admin';
    const hideHealth = hasHealth && !can(user, 'notify.health');
    if (hidden.length === 0 && !hideHealth && !hideAdminEvents) continue;
    const audience = `without-${[...hidden.map((library) => library.name), ...(hideHealth ? ['health'] : []), ...(hideAdminEvents ? ['admin-events'] : [])].join('-')}`;
    const group = groups.get(audience) ?? { hidden, hideHealth, hideAdminEvents, userIds: [] };
    group.userIds.push(user.id);
    groups.set(audience, group);
  }

  let allSent = true;
  for (const [audience, { hidden, hideHealth, hideAdminEvents, userIds }] of groups) {
    const digest = buildActivityDigest({
      period,
      rows: rows.filter((row) => !(hideAdminEvents && isAdminOnly(row)) && !(hideHealth && isHealth(row)) && !hidden.some((library) => library.source === rowSource(row))),
    });
    if (digest.eventCount === 0) continue;
    const dedupeKey = `${fullDedupeKey}-${audience}`;
    const existing = await prisma.notificationHistory.findFirst({
      where: { eventType: 'activityDigest', dedupeKey },
      select: { id: true },
    });
    if (existing) continue;

    const shown = included.filter((library) => !hidden.includes(library));
    const sent = await notifyAndLog({
      eventType: 'activityDigest',
      title: digest.title,
      body: digest.body,
      dedupeKey,
      userIds,
      metadata: {
        source: 'digest',
        period,
        windowStart: windowStart.toISOString(),
        eventCount: digest.eventCount,
        sourceCounts: digest.sourceCounts,
        audience,
        ...(shown.length > 0 ? { includesSources: shown.map((library) => library.source) } : {}),
        ...(hasHealth && !hideHealth ? { includesHealth: true } : {}),
        redirect: '/notifications',
      },
      url: '/notifications',
    }, {
      service: 'digest',
      reason: `activity-digest-${audience}`,
      period,
      dedupeKey,
    });
    if (sent === null) allSent = false;
  }
  return allSent;
}
