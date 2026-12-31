import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { visibleArrSources } from '@/lib/arr-visibility';
import { prisma } from '@/lib/db';
import { readServiceBadgeCounts } from '@/lib/cache/badge-counts';
import { countNewVideos } from '@/lib/archive/feed';
import { TWITCH } from '@/lib/twitch/platform';
import { YOUTUBE } from '@/lib/youtube/platform';
import { historyScope } from '@/lib/notification-scope';
import { withApiLogging } from '@/lib/api-logger';
import { EMPTY_BADGE_SLICE, type BadgeCounts } from '@/types/badges';

// Aggregated nav badge counts for the signed-in user. Reads service counts the
// background poll already stashed in Redis (zero upstream load) and computes the
// per-user unread notification count from the DB. Each area is gated by the same
// capability that gates its nav item, so a member never receives a count for an
// area they can't see.
async function getHandler(): Promise<NextResponse> {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const approver = can(user, 'requests.approve');
  const [service, unread, unseenVideos, unseenYoutube, waitingHere] = await Promise.all([
    // An app's downloads count only for viewers who may see its library.
    readServiceBadgeCounts({ arrSources: visibleArrSources(user) }),
    can(user, 'notifications.view')
      ? prisma.notificationHistory.count({
          where: {
            read: false,
            // Same scoping the list and read/delete routes use, so the badge always
            // matches exactly what mark-read / mark-all-read clear.
            ...historyScope(user),
          },
        })
      : Promise.resolve(0),
    can(user, 'twitch.view') ? countNewVideos(TWITCH, user.id) : 0,
    can(user, 'youtube.view') ? countNewVideos(YOUTUBE, user.id) : 0,
    // Members' requests wait in Helprr; Seerr knows of them only once approved.
    approver ? prisma.pendingRequest.count() : 0,
  ]);

  const counts: BadgeCounts = {
    activity: can(user, 'activity.view') ? service.activity : { ...EMPTY_BADGE_SLICE },
    downloads: can(user, 'torrents.view') ? service.downloads : { ...EMPTY_BADGE_SLICE },
    // Pending approvals are an approver metric.
    requests: approver
      ? { total: service.requests.total + waitingHere, attention: service.requests.attention + waitingHere }
      : { ...EMPTY_BADGE_SLICE },
    notifications: { total: unread, attention: unread },
    twitch: { total: unseenVideos, attention: 0 },
    youtube: { total: unseenYoutube, attention: 0 },
  };

  return NextResponse.json(counts);
}

export const GET = withApiLogging(getHandler, 'api/badges');
