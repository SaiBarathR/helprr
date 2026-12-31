import type { Prisma } from '@prisma/client';
import { ADMIN_ONLY_EVENT_TYPES } from './capabilities';
import type { NotificationEventType } from './notification-events';

/**
 * Alerts every follower gets their own copy of. An admin still sees everyone's requests and
 * alerts, but only their own copy of these: one new video is one row, however many follow it.
 * A watchlisted title arriving is the same: one copy per person who has it on their watchlist,
 * a new episode of a show someone is watching, and a requested title marked Leaving soon
 * (one copy per requester).
 */
export const FOLLOWER_EVENT_TYPES: NotificationEventType[] = [
  'watchlistAvailable', 'watchingNewEpisode', 'leavingSoon',
  'youtubeVideoNew', 'youtubeDownloadComplete', 'youtubeDownloadFailed',
  'twitchVodNew', 'twitchVodExpiring', 'twitchDownloadComplete', 'twitchDownloadFailed',
  'tonightPickInvite',
];

/**
 * What a person's list, badge, mark-read and delete cover: members their own, admins all but
 * others' follower copies. A playback row is stamped with the person streaming, but is for
 * admins only, so a member's own leaves admin-only events out.
 */
export function historyScope(user: { id: string; role: string }): Prisma.NotificationHistoryWhereInput {
  if (user.role !== 'admin') return { userId: user.id, eventType: { notIn: [...ADMIN_ONLY_EVENT_TYPES] } };
  return { OR: [{ eventType: { notIn: FOLLOWER_EVENT_TYPES } }, { userId: user.id }, { userId: null }] };
}
