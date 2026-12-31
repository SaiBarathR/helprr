import webpush from 'web-push';
import { createHash } from 'crypto';
import https from 'https';
import util from 'util';
import { prisma } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { logger } from '@/lib/logger';
import { can } from '@/lib/permissions';
import { getVapidPublicKey } from '@/lib/vapid';
import { ADMIN_ONLY_EVENT_TYPES, EVENT_TYPE_TO_CAPABILITY, type Capability } from '@/lib/capabilities';
import { eventEnabledByDefault, eventGoesWith, isKnownEventType } from '@/lib/notification-events';
import { configuredAppOrigin } from '@/lib/request-utils';
import { dispatchToChannels, shouldDeferChannel } from '@/lib/notification-channels/dispatch';
import type { ChannelMessage } from '@/lib/notification-channels/transports';
import { SERVICE_VIEW_CAPABILITY } from '@/lib/server/service-capabilities';
import { isPushServiceEndpoint } from '@/lib/push-endpoint';
import { getAppTimeZone, toZonedDate } from '@/lib/timezone';
import { noteJobFailure } from '@/lib/polling-job-report';
import { wasDeleted } from '@/lib/deleted-notices';

let vapidInitialized = false;
let vapidMissingLogged = false;

const PUSH_TIMEOUT_MS = 10_000;
const CONSECUTIVE_FAILURE_LIMIT = 10;
const UNANSWERED_FAILURE_CAP = 5;
const RETRIABLE_BACKOFF_BASE_MS = 5 * 60 * 1000;
const RETRIABLE_BACKOFF_MAX_MS = 6 * 60 * 60 * 1000;
// Concurrent notifyEvent() calls can both fail against the same dead endpoint
// inside one polling cycle. Without a window, both `increment: 1` updates land
// and the row reaches CONSECUTIVE_FAILURE_LIMIT faster than the threshold
// implies. Only count one failure per endpoint per debounce window.
const FAILURE_INCREMENT_DEBOUNCE_MS = 1000;

// Force IPv4 and reuse TLS sockets. Without family:4 the default agent runs
// Happy Eyeballs (autoSelectFamily=true since Node 19) which races IPv6 and
// IPv4 attempts on a 250ms-per-attempt budget — Apple's web push connect
// from this network sits just above that budget, so every attempt is killed
// right before it would have succeeded and the whole AggregateError bubbles
// up with ETIMEDOUT.
const webPushAgent = new https.Agent({
  keepAlive: true,
  family: 4,
  maxSockets: 20,
  timeout: PUSH_TIMEOUT_MS,
});

// TTL is how long the push service stores a message it could not deliver yet
// (device offline or dozing). Android delivery goes through FCM, which parks
// normal-urgency pushes until the device's next Doze maintenance window —
// often more than an hour away on a locked phone. The previous 60–300s TTLs
// expired long before that window, so FCM silently discarded most events and
// Android never showed them, while iPhone (APNs, no Doze equivalent) got every
// one. High urgency (set at the send call below) makes delivery immediate on a
// reachable device; these TTLs only bound how stale a push may arrive after
// the device was offline.
const DEFAULT_PUSH_TTL_SECONDS = 4 * 60 * 60;

const TTL_BY_EVENT: Record<string, number> = {
  // Only meaningful while the stream is actually live.
  jellyfinPlaybackStart: 15 * 60,
  // Calendar-style events stay relevant for the whole day.
  upcomingPremiere: 86400,
  watchlistReminder: 86400,
  scheduledAlert: 86400,
};

function ttlForTag(tag: string | undefined): number {
  if (!tag) return DEFAULT_PUSH_TTL_SECONDS;
  const base = tag.split('-')[0];
  return TTL_BY_EVENT[base] ?? DEFAULT_PUSH_TTL_SECONDS;
}

function isRetriableUpstream(statusCode?: number): boolean {
  // Treat status-less errors (network / DNS / connection reset / timeout) as
  // retriable. They still enter the durable backoff counter, so retries are
  // spread out instead of hammering a slow or dead endpoint every cycle.
  if (statusCode === undefined) return true;
  return (
    statusCode === 429 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504
  );
}

function isImmediateDeletion(statusCode?: number): boolean {
  return statusCode === 410 || statusCode === 404;
}

function hashEndpoint(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex').slice(0, 16);
}

function pushBackoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(
    RETRIABLE_BACKOFF_MAX_MS,
    RETRIABLE_BACKOFF_BASE_MS * Math.pow(2, Math.min(failures - 1, 10)),
  );
}

function shouldDeferPush(sub: {
  endpoint: string;
  consecutiveFailures: number;
  lastFailedAt: Date | null;
  lastSucceededAt: Date | null;
}): boolean {
  if (sub.consecutiveFailures <= 0 || !sub.lastFailedAt) return false;
  if (sub.lastSucceededAt && sub.lastSucceededAt >= sub.lastFailedAt) return false;
  return Date.now() - sub.lastFailedAt.getTime() < pushBackoffMs(sub.consecutiveFailures);
}

// A device shows one notification per tag, so the tag says which app and instance
// the event is from and what it is about: a later push about the same thing replaces
// it, one about something else does not. A group is about the items it lists.
export function buildTag(eventType: string, metadata: Record<string, unknown> | undefined): string {
  const m = metadata ?? {};
  const id = m.grouped
    ? createHash('sha256').update(JSON.stringify(m.items ?? null)).digest('hex').slice(0, 16)
    : m.episodeId ?? m.movieId ?? m.hash ?? m.sessionId ?? m.id;
  return [eventType, m.source, m.instanceId, id]
    .filter((part) => part !== undefined && part !== null)
    .join('-');
}

// Action buttons + the data the service worker needs to act on them without
// opening the app. requestCreated → Approve/Decline; downloadFailed → Retry;
// watchlistAvailable → Remove from watchlist.
// Only emitted where there's a clean server action to call. iOS ignores the
// buttons (it falls back to the deep-link), so these are a progressive
// enhancement for Android/desktop.
function buildNotificationActions(
  eventType: string,
  metadata: Record<string, unknown>,
): { actions?: { action: string; title: string }[]; data?: Record<string, unknown> } {
  if (eventType === 'requestCreated' && metadata.id != null) {
    return {
      actions: [
        { action: 'approve', title: 'Approve' },
        { action: 'decline', title: 'Decline' },
      ],
      data: { pendingId: String(metadata.id) },
    };
  }
  // The tap target (/watchlist?focus=<id>) offers the same Remove on iOS.
  if (eventType === 'watchlistAvailable' && typeof metadata.watchlistItemId === 'string') {
    return {
      actions: [{ action: 'removeWatchlist', title: 'Remove from watchlist' }],
      data: { watchlistItemId: metadata.watchlistItemId },
    };
  }
  if (eventType === 'downloadFailed') {
    if (metadata.source === 'sonarr' && metadata.episodeId != null) {
      return {
        actions: [{ action: 'retry', title: 'Retry' }],
        data: { source: 'sonarr', instanceId: metadata.instanceId ?? null, episodeId: metadata.episodeId },
      };
    }
    if (metadata.source === 'radarr' && metadata.movieId != null) {
      return {
        actions: [{ action: 'retry', title: 'Retry' }],
        data: { source: 'radarr', instanceId: metadata.instanceId ?? null, movieId: metadata.movieId },
      };
    }
  }
  return {};
}

export function safeNotificationMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!metadata) return {};
  const safeKeys = [
    'source',
    'id',
    'movieId',
    'seriesId',
    'seasonNumber',
    'episodeId',
    'hash',
    'sessionId',
    'redirect',
    'cleaner',
    'cleanupRuleName',
    'cleanupReason',
    'cleanupAction',
    'cleanupStrikeType',
    'scheduledAlertId',
    'scheduledOccurrenceId',
    'mediaType',
    'releaseKind',
    'releaseAt',
  ];
  return Object.fromEntries(
    safeKeys
      .filter((key) => metadata[key] !== undefined)
      .map((key) => [key, metadata[key]])
  );
}

// Tag/quality filters only make sense for the per-item download/import events
// that actually carry quality + tag metadata. Calendar/health/request/etc.
// events ignore the filters entirely.
const FILTERABLE_EVENTS = new Set(['grabbed', 'imported', 'upgraded', 'downloadFailed', 'importFailed']);

// Critical alerts always break through a user's quiet hours — a service going
// down at 3am is exactly what they'd want to know about.
// Security alerts too: a burst of failed sign-ins at night is worth waking for.
// A test push is asked for on the spot; held by quiet hours it read as
// "No devices received the test" on a setup that works.
const QUIET_HOURS_BYPASS_EVENTS = new Set(['healthWarning', 'healthRestored', 'serviceDown', 'serviceRestored', 'securityAlert', 'test']);

interface QuietHoursSettings {
  quietHoursEnabled: boolean;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  timeZone: string | null;
}

// True if `now` falls inside the recipient's quiet-hours window, evaluated in
// the user's own timezone (falling back to the app's global timezone). The
// window is hour-aligned [start, end); start > end means it crosses midnight
// (e.g. 23 → 7). Disabled / incomplete config is never "within".
function isWithinQuietHours(
  user: { settings?: QuietHoursSettings | null } | null,
  now: Date,
): boolean {
  const s = user?.settings;
  if (!s || !s.quietHoursEnabled || s.quietHoursStart == null || s.quietHoursEnd == null) return false;
  const start = s.quietHoursStart;
  const end = s.quietHoursEnd;
  if (start === end) return false; // zero-length window = effectively off
  const hour = toZonedDate(now, s.timeZone ?? getAppTimeZone()).getHours();
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

function parseFilterList(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// Per-device include-filter: when a quality and/or tag filter is set on a
// filterable event, the item must match (case-insensitive). Quality matches if
// the item's quality name is in the list; tags match if ANY of the item's tag
// labels is in the list. A set filter with no matching item data → no match
// (that's the point of "only 4K"). Events that aren't filterable, or prefs with
// no filters, always pass.
function matchesFilters(
  pref:
    | { tagFilter: string | null; qualityFilter: string | null; mutedUserFilter: string | null }
    | undefined,
  eventType: string,
  metadata: Record<string, unknown>,
): boolean {
  if (!pref) return true;

  // Playback events use a MUTE list instead: entries name the streaming
  // Jellyfin user (by name or id); a match suppresses the push. New/unlisted
  // users keep notifying by default.
  if (eventType === 'jellyfinPlaybackStart') {
    const muted = parseFilterList(pref.mutedUserFilter);
    if (muted.length === 0) return true;
    const identifiers = [metadata.jellyfinUserId, metadata.jellyfinUserName]
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.toLowerCase());
    return !identifiers.some((v) => muted.includes(v));
  }

  if (!FILTERABLE_EVENTS.has(eventType)) return true;

  const qualityFilter = parseFilterList(pref.qualityFilter);
  if (qualityFilter.length > 0) {
    // A grouped notification carries the union of its items' qualities in
    // qualityNames; match if any of them (or the single qualityName) is filtered in.
    const qualities = [
      ...(typeof metadata.qualityName === 'string' ? [metadata.qualityName] : []),
      ...(Array.isArray(metadata.qualityNames) ? metadata.qualityNames.map((q) => String(q)) : []),
    ].map((q) => q.toLowerCase());
    if (!qualities.some((q) => qualityFilter.includes(q))) return false;
  }

  const tagFilter = parseFilterList(pref.tagFilter);
  if (tagFilter.length > 0) {
    const tags = Array.isArray(metadata.tags)
      ? metadata.tags.map((t) => String(t).toLowerCase())
      : [];
    if (!tags.some((t) => tagFilter.includes(t))) return false;
  }

  return true;
}

type RecipientUser = Parameters<typeof can>[0] & { role: string; status: string };

const LIBRARY_VIEW_CAPABILITY = new Map<unknown, Capability>([
  ['sonarr', SERVICE_VIEW_CAPABILITY.SONARR],
  ['radarr', SERVICE_VIEW_CAPABILITY.RADARR],
  ['lidarr', SERVICE_VIEW_CAPABILITY.LIDARR],
]);

// An event about a show, film or album (download started, import required,
// imported, upcoming, a health message that can name one), or an activity
// digest that names some (includesSources), tells what is in that library, so
// its recipients must also be allowed to see it, as on /series, /movies and
// /music.
function sourceCapabilities(metadata: Record<string, unknown>): Capability[] {
  const included = Array.isArray(metadata.includesSources) ? metadata.includesSources : [];
  return [metadata.source, ...included].flatMap((source) => LIBRARY_VIEW_CAPABILITY.get(source) ?? []);
}

// Whether this user may receive the event at all, before their own per-device
// or per-channel choice: the capability mapped to the event (a Member never
// receives cleanup or health alerts) and those its sources need, admins only
// for admin-only events and a digest that counts some, the health capability for a digest with health alerts, and unmapped event types (a test) for admins only
// unless the caller targeted users explicitly. Shared by push and the outbound channels.
function recipientAllowed(
  user: RecipientUser | null | undefined,
  eventType: string,
  requiredCap: Capability | undefined,
  targeted: boolean,
  metadata: Record<string, unknown>,
): boolean {
  // A disabled or pending account gets nothing, on any device or channel. Its
  // devices stay subscribed, so re-enabling it brings its pushes back.
  if (!user || user.status !== 'active') return false;
  if (sourceCapabilities(metadata).some((cap) => !can(user, cap))) return false;
  if (metadata.includesAdminEvents === true && user.role !== 'admin') return false;
  if (metadata.includesHealth === true && !can(user, 'notify.health')) return false;
  if (requiredCap) {
    if (ADMIN_ONLY_EVENT_TYPES.has(eventType as never) && user.role !== 'admin') return false;
    return can(user, requiredCap);
  }
  return user.role === 'admin' || targeted;
}

/**
 * The users a broadcast of this event could reach, by the gates delivery uses
 * (before quiet hours and per-device backoff): active, allowed the event and
 * its source, with a push device that takes it (its own choice, else the
 * event's default) or an outbound channel set to it. A caller that times an
 * event per recipient (upcoming films at each one's local midnight) plans
 * only for these.
 */
export async function usersWhoCouldReceive(
  eventType: string,
  metadata: Record<string, unknown>,
): Promise<Array<{ id: string; timeZone: string | null }>> {
  const requiredCap = isKnownEventType(eventType) ? EVENT_TYPE_TO_CAPABILITY[eventType] : undefined;
  const users = await prisma.user.findMany({
    where: {
      status: 'active',
      OR: [
        { pushSubscriptions: { some: { revokedAt: null } } },
        { notificationChannels: { some: { enabled: true, events: { has: eventType } } } },
      ],
    },
    include: {
      settings: { select: { timeZone: true } },
      pushSubscriptions: { where: { revokedAt: null }, select: { preferences: { where: { eventType }, select: { enabled: true } } } },
      notificationChannels: { where: { enabled: true, events: { has: eventType } }, select: { id: true } },
    },
  });
  return users
    .filter((user) => recipientAllowed(user, eventType, requiredCap, false, metadata))
    .filter((user) => user.notificationChannels.length > 0 || user.pushSubscriptions.some((sub) => {
      const pref = sub.preferences[0];
      return pref ? pref.enabled : eventEnabledByDefault(eventType);
    }))
    .map((user) => ({ id: user.id, timeZone: user.settings?.timeZone ?? null }));
}

/** The in-app path a notification opens, and the absolute link to it when APP_ORIGIN is set. */
function channelLinks(targetUrl: string | undefined): { link: string | null; path: string | null } {
  if (!targetUrl || !targetUrl.startsWith('/') || targetUrl.startsWith('//')) return { link: null, path: null };
  const origin = configuredAppOrigin();
  return { link: origin ? `${origin}${targetUrl}` : null, path: targetUrl };
}

// Find the user's outbound channels that take this event and pass the same
// gates as push, then hand them to the channel dispatcher without waiting:
// a slow endpoint must not hold up the caller (often a polling cycle).
async function queueChannelSends(event: {
  eventType: string;
  title: string;
  body: string;
  userIds?: string[];
}, requiredCap: Capability | undefined, metadata: Record<string, unknown>, targetUrl: string | undefined, now: Date): Promise<number> {
  const goesWith = eventGoesWith(event.eventType);
  const channels = await prisma.notificationChannel.findMany({
    where: {
      enabled: true,
      events: goesWith ? { hasEvery: [event.eventType, goesWith] } : { has: event.eventType },
      user: { status: 'active' },
      ...(event.userIds ? { userId: { in: event.userIds } } : {}),
    },
    include: { user: { include: { settings: true } } },
  });
  const bypassesQuietHours = QUIET_HOURS_BYPASS_EVENTS.has(event.eventType);
  const eligible = channels.filter((channel) =>
    recipientAllowed(channel.user, event.eventType, requiredCap, Boolean(event.userIds), metadata)
    && (bypassesQuietHours || !isWithinQuietHours(channel.user, now))
    && !shouldDeferChannel(channel, now.getTime()));
  if (eligible.length === 0) return 0;
  const message: ChannelMessage = {
    eventType: event.eventType,
    title: event.title,
    body: event.body,
    ...channelLinks(targetUrl),
    metadata: safeNotificationMetadata(metadata),
    sentAt: now.toISOString(),
  };
  void dispatchToChannels(eligible, message).catch(() => {});
  return eligible.length;
}

export function initVapid() {
  if (vapidInitialized) return;
  const subject = process.env.VAPID_SUBJECT;
  const publicKey = getVapidPublicKey();
  const privateKey = process.env.VAPID_PRIVATE_KEY;

  if (!subject || !publicKey || !privateKey) {
    if (!vapidMissingLogged) {
      vapidMissingLogged = true;
      logger.warn('VAPID keys not configured; push notifications disabled', {
        hasSubject: Boolean(subject),
        hasPublicKey: Boolean(publicKey),
        hasPrivateKey: Boolean(privateKey),
      }, { scope: 'notifications' });
    }
    return;
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);
  vapidInitialized = true;
  logger.info('VAPID push notifications initialized', {}, { scope: 'notifications' });
}

export async function sendPushNotification(
  subscription: { endpoint: string; p256dh: string; auth: string },
  payload: {
    title: string;
    body: string;
    tag?: string;
    url?: string;
    actions?: { action: string; title: string }[];
    data?: Record<string, unknown>;
  }
): Promise<boolean> {
  // Idempotent — early-returns once initialized. Cheap to call per-send
  // because Next.js loads each API route in a separate module instance,
  // so the startup-time init in instrumentation.ts does NOT persist into
  // request handlers (e.g. POST /api/notifications/test). Without this
  // call, route-driven pushes silently no-op even though polling-driven
  // pushes work fine.
  initVapid();
  const endpointHash = hashEndpoint(subscription.endpoint);
  // Checked again here, at the one place a request is made, so a row stored
  // before the subscribe route validated endpoints cannot be used either.
  if (!isPushServiceEndpoint(subscription.endpoint)) {
    logger.warn('Skipping push to an endpoint outside the known push services', { endpointHash }, { scope: 'notifications' });
    return false;
  }
  if (!vapidInitialized) {
    logger.debug('Skipping push send because VAPID is not initialized', {
      endpointHash,
      tag: payload.tag,
    }, { scope: 'notifications' });
    return false;
  }

  try {
    logger.debug('Sending push notification', {
      endpointHash,
      tag: payload.tag,
      title: payload.title,
      url: payload.url,
    }, { scope: 'notifications' });
    await webpush.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      },
      JSON.stringify(payload),
      {
        timeout: PUSH_TIMEOUT_MS,
        TTL: ttlForTag(payload.tag),
        // web-push defaults to "normal", which FCM maps to a priority that
        // does not wake a device in Doze. High urgency delivers immediately.
        // Compliant with FCM's visible-notification policy: the service
        // worker shows a notification for every push (src/app/sw.ts).
        urgency: 'high',
        agent: webPushAgent,
      }
    );
    logger.debug('Push notification sent', {
      endpointHash,
      tag: payload.tag,
    }, { scope: 'notifications' });
    await prisma.pushSubscription.update({
      where: { endpoint: subscription.endpoint },
      data: { consecutiveFailures: 0, lastSucceededAt: new Date() },
    }).catch((error) => {
      // A subscription removed while this push was in flight is not a failure.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025')) noteJobFailure(error);
    });
    return true;
  } catch (error: unknown) {
    const errObj = error as Record<string, unknown> & Partial<Error>;
    const statusCode = typeof errObj?.statusCode === 'number' ? errObj.statusCode : undefined;
    logger.warn('Push notification failed', {
      endpointHash,
      tag: payload.tag,
      errorName: errObj?.name,
      message: typeof errObj?.message === 'string' ? errObj.message : String(error),
      statusCode,
      body: typeof errObj?.body === 'string' ? errObj.body.slice(0, 500) : undefined,
      headers: errObj?.headers,
      stack: typeof errObj?.stack === 'string' ? errObj.stack.slice(0, 500) : undefined,
      inspect: util.inspect(error, { depth: 3 }).slice(0, 1500),
    }, { scope: 'notifications' });

    if (isImmediateDeletion(statusCode)) {
      await prisma.pushSubscription.delete({
        where: { endpoint: subscription.endpoint },
      }).catch(() => {});
      logger.info('Deleted stale push subscription (gone)', {
        endpointHash,
        statusCode,
      }, { scope: 'notifications' });
    } else {
      const retriable = isRetriableUpstream(statusCode);
      // Atomic increment: only bump consecutiveFailures if lastFailedAt is null
      // or older than the debounce window. Two concurrent failures against the
      // same dead endpoint can't both increment because the second updateMany
      // sees lastFailedAt within the window and matches zero rows. Backoff gates
      // future attempts, so the delete threshold is spread over time.
      const cutoff = new Date(Date.now() - FAILURE_INCREMENT_DEBOUNCE_MS);
      const incrementResult = await prisma.pushSubscription.updateMany({
        where: {
          endpoint: subscription.endpoint,
          OR: [{ lastFailedAt: null }, { lastFailedAt: { lt: cutoff } }],
          // No status means no answer: this server may be offline, which says nothing about
          // the device. That spaces the tries out but never adds up to deleting it.
          ...(statusCode === undefined ? { consecutiveFailures: { lt: UNANSWERED_FAILURE_CAP } } : {}),
        },
        data: { consecutiveFailures: { increment: 1 }, lastFailedAt: new Date() },
      }).catch(() => null);

      if (incrementResult && incrementResult.count > 0) {
        const updated = await prisma.pushSubscription.findUnique({
          where: { endpoint: subscription.endpoint },
          select: { consecutiveFailures: true },
        }).catch(() => null);
        if (updated && updated.consecutiveFailures >= CONSECUTIVE_FAILURE_LIMIT) {
          await prisma.pushSubscription.delete({
            where: { endpoint: subscription.endpoint },
          }).catch(() => {});
          logger.info('Deleted stale push subscription (consecutive failures)', {
            endpointHash,
            consecutiveFailures: updated.consecutiveFailures,
            retriable,
          }, { scope: 'notifications' });
        }
      } else {
        // Debounced or at the cap — bump lastFailedAt only, so the window slides forward.
        await prisma.pushSubscription.update({
          where: { endpoint: subscription.endpoint },
          data: { lastFailedAt: new Date() },
        }).catch(() => {});
      }
    }
    return false;
  }
}

// Cap concurrent push sends so a burst of events across many users × devices
// can't pile up all at once against the web-push agent's 20-socket pool
// (webPushAgent above).
const PUSH_FANOUT_CONCURRENCY = 10;

// Promise.allSettled with a concurrency limit: runs `fn` over `items` with at
// most `limit` in flight, preserves input order, and never rejects — every
// result is settled, exactly like Promise.allSettled.
async function mapSettled<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const runWorker = async (): Promise<void> => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = { status: 'fulfilled', value: await fn(items[i]) };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, runWorker);
  await Promise.all(workers);
  return results;
}

export async function notifyEvent(event: {
  eventType: string;
  title: string;
  body: string;
  metadata?: Record<string, unknown>;
  url?: string;
  dedupeKey?: string;
  // When set, only these users' devices are eligible (e.g. a watchlist reminder
  // targets the item's owner). Omit for broadcast-to-all-capable.
  userIds?: string[];
  // Stamped onto the NotificationHistory row so an owned event shows in the
  // owner's in-app list; leave undefined for instance/global events (null).
  ownerUserId?: string | null;
}): Promise<number> {
  const metadata = { ...(event.metadata ?? {}) };
  const metadataRedirect = typeof metadata.redirect === 'string' ? metadata.redirect : undefined;
  const targetUrl = metadataRedirect ?? event.url;
  const safeMetadata = safeNotificationMetadata(metadata);
  logger.info('Notification event received', {
    eventType: event.eventType,
    title: event.title,
    url: targetUrl,
    metadata: safeMetadata,
  }, { scope: 'notifications' });

  // Its history row, the dedupe marker below, is gone, but it was sent.
  if (event.dedupeKey && await wasDeleted(event.eventType, event.dedupeKey)) return 0;

  const subscriptions = await prisma.pushSubscription.findMany({
    where: {
      revokedAt: null,
      ...(event.userIds ? { userId: { in: event.userIds } } : {}),
    },
    include: { preferences: true, user: { include: { settings: true } } },
  });

  const tag = buildTag(event.eventType, metadata);
  const now = new Date();
  const bypassesQuietHours = QUIET_HOURS_BYPASS_EVENTS.has(event.eventType);
  const { actions, data: actionData } = buildNotificationActions(event.eventType, metadata);

  // Outer gate: the owning user must hold the capability mapped to this event
  // type (a Member never receives cleanup/health/admin pushes). Unmapped event
  // types are admin-only. The per-device NotificationPreference.enabled is the
  // inner gate, checked after.
  const requiredCap = isKnownEventType(event.eventType)
    ? EVENT_TYPE_TO_CAPABILITY[event.eventType]
    : undefined;

  if (!metadataRedirect && targetUrl) {
    metadata.redirect = targetUrl;
  }

  // Write the history row BEFORE the push fanout: it doubles as the dedupe
  // marker (upcomingPremiere/digest suppression reads NotificationHistory), so
  // writing it after sending meant a failed write re-pushed the same event to
  // every device on the next cycle. Write-first flips that to at-most-once:
  // if this insert fails we throw without sending — every caller catches and
  // logs, and cycle-driven events simply re-fire next poll. Delivery counts
  // are patched into the row's metadata after the fanout.
  let history: { id: string };
  try {
    history = await prisma.notificationHistory.create({
      data: {
        eventType: event.eventType,
        userId: event.ownerUserId ?? null,
        title: event.title,
        body: event.body,
        dedupeKey: event.dedupeKey ?? null,
        metadata: JSON.parse(JSON.stringify(metadata)),
      },
    });
  } catch (err) {
    // The unique (eventType, dedupeKey) index makes this insert the atomic
    // dedupe gate: P2002 means a concurrent writer already claimed the key
    // and is sending — this call is the duplicate, not an error.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      logger.info('Notification already recorded — skipping duplicate send', {
        eventType: event.eventType,
        dedupeKey: event.dedupeKey,
      }, { scope: 'notifications' });
      return 0;
    }
    logger.warn('Notification history write failed — push send skipped', {
      eventType: event.eventType,
      reason: err instanceof Error ? err.message : String(err),
    }, { scope: 'notifications' });
    throw err;
  }

  // Outbound channels (ntfy, webhook, …) after the dedupe row is claimed, like push.
  let channelsQueued = 0;
  try {
    channelsQueued = await queueChannelSends(event, requiredCap, metadata, targetUrl, now);
  } catch (err) {
    logger.warn('Notification channel lookup failed', {
      eventType: event.eventType,
      reason: err instanceof Error ? err.message : String(err),
    }, { scope: 'notifications' });
  }

  type SendOutcome = { kind: 'sent' } | { kind: 'failed' } | { kind: 'skipped' };
  const results = await mapSettled(subscriptions, PUSH_FANOUT_CONCURRENCY, async (sub): Promise<SendOutcome> => {
      if (shouldDeferPush(sub)) return { kind: 'skipped' };
      if (!recipientAllowed(sub.user, event.eventType, requiredCap, Boolean(event.userIds), metadata)) return { kind: 'skipped' };
      const pref = sub.preferences.find((p) => p.eventType === event.eventType);
      if (!(pref ? pref.enabled : eventEnabledByDefault(event.eventType))) return { kind: 'skipped' };
      const goesWith = eventGoesWith(event.eventType);
      if (goesWith) {
        const other = sub.preferences.find((p) => p.eventType === goesWith);
        if (!(other ? other.enabled : eventEnabledByDefault(goesWith))) return { kind: 'skipped' };
      }
      if (!matchesFilters(pref, event.eventType, metadata)) return { kind: 'skipped' };
      if (!bypassesQuietHours && isWithinQuietHours(sub.user, now)) return { kind: 'skipped' };
      const success = await sendPushNotification(
        { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
        { title: event.title, body: event.body, tag, url: targetUrl, actions, data: actionData }
      );
      // A push that could not be sent fails the polling job that sent it (if any).
      if (!success) noteJobFailure(new Error('A push notification could not be sent'));
      return { kind: success ? 'sent' : 'failed' };
  });

  let sent = 0;
  let skippedByPreference = 0;
  let attempted = 0;
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    if (result.value.kind === 'skipped') skippedByPreference++;
    else {
      attempted++;
      if (result.value.kind === 'sent') sent++;
    }
  }

  // Owner-less subscriptions are skipped by the gate above. Post-reset every
  // subscription has a userId, so this surfaces the anomaly (e.g. a botched
  // backfill) instead of silently delivering nothing.
  if (attempted === 0 && subscriptions.some((sub) => !sub.user)) {
    logger.warn('Push skipped: owner-less subscriptions encountered', {
      eventType: event.eventType,
      subscriptionCount: subscriptions.length,
    }, { scope: 'notifications' });
  }

  try {
    await prisma.notificationHistory.update({
      where: { id: history.id },
      data: {
        metadata: JSON.parse(JSON.stringify({
          ...metadata,
          sentCount: sent,
          attempted,
          skippedByPreference,
          channelsQueued,
        })),
      },
    });
  } catch (err) {
    // The dedupe row already exists; only the embedded counts are stale.
    noteJobFailure(err);
    logger.warn('Notification history count update failed', {
      eventType: event.eventType,
      reason: err instanceof Error ? err.message : String(err),
      sentCount: sent,
    }, { scope: 'notifications' });
  }
  if (sent > 0) {
    logger.info('Notification history written', {
      eventType: event.eventType,
      sentCount: sent,
      metadata: safeNotificationMetadata(metadata),
    }, { scope: 'notifications' });
  } else {
    logger.info('Notification history written with no pushes sent', {
      eventType: event.eventType,
      subscriptionCount: subscriptions.length,
      attempted,
      skippedByPreference,
      sentCount: sent,
      metadata: safeMetadata,
    }, { scope: 'notifications' });
  }

  logger.info('Notification event completed', {
    eventType: event.eventType,
    subscriptionCount: subscriptions.length,
    skippedByPreference,
    attempted,
    sentCount: sent,
    channelsQueued,
  }, { scope: 'notifications' });

  return sent;
}
