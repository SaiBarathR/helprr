import type { NotificationEventType } from '@/lib/notification-events';

// ─────────────────────────────────────────────────────────────────────────────
// Capability catalog — the single source of truth for what a user can do.
//
// Capabilities are `domain.action` strings. They are defined once here (grouped,
// with human labels for the admin override UI) and the flat `Capability` union +
// `CAPABILITIES` list are derived from the groups so the two never drift.
//
// This module is import-safe from BOTH client and server: it only `import type`s
// from notification-events (erased at build), so bundling it into the permission
// provider or notifications settings page never drags Prisma into the client.
// ─────────────────────────────────────────────────────────────────────────────

export interface CapabilityDef {
  readonly cap: string;
  readonly label: string;
}

export interface CapabilityGroup {
  readonly id: string;
  readonly title: string;
  readonly items: readonly CapabilityDef[];
}

export const CAPABILITY_GROUPS = [
  {
    id: 'library',
    title: 'Library',
    items: [
      { cap: 'dashboard.view', label: 'View dashboard' },
      { cap: 'dashboard.customize', label: 'Customize dashboard layout' },
      { cap: 'discover.view', label: 'Browse Discover (requesters can still search TMDB)' },
      { cap: 'anime.view', label: 'Browse Anime' },
      { cap: 'movies.view', label: 'View movies' },
      { cap: 'movies.add', label: 'Add movies to library' },
      { cap: 'movies.delete', label: 'Delete movies' },
      { cap: 'movies.manageFiles', label: 'Manage movie files (edit / import / rename)' },
      { cap: 'movies.editMonitoring', label: 'Change movie monitoring' },
      { cap: 'movies.editTags', label: 'Edit movie tags' },
      { cap: 'movies.changePath', label: 'Change movie root folder/path' },
      { cap: 'series.view', label: 'View series' },
      { cap: 'series.add', label: 'Add series to library' },
      { cap: 'series.delete', label: 'Delete series' },
      { cap: 'series.manageFiles', label: 'Manage episode files (edit / import / rename)' },
      { cap: 'series.editMonitoring', label: 'Change series monitoring' },
      { cap: 'series.editTags', label: 'Edit series tags' },
      { cap: 'series.changePath', label: 'Change series root folder/path' },
      { cap: 'series.markWatched', label: 'Mark episodes watched' },
      { cap: 'music.view', label: 'View music' },
      { cap: 'music.add', label: 'Add artists/albums to library' },
      { cap: 'music.delete', label: 'Delete artists/albums' },
      { cap: 'music.manageFiles', label: 'Manage music files (rename / Organize)' },
      { cap: 'music.editMonitoring', label: 'Change music monitoring' },
      { cap: 'music.editTags', label: 'Edit artist tags' },
      { cap: 'music.changePath', label: 'Change artist root folder/path' },
      { cap: 'watchlist.view', label: 'View watchlist' },
      { cap: 'watchlist.edit', label: 'Edit watchlist' },
      { cap: 'scheduledAlerts.view', label: 'View scheduled alerts' },
      { cap: 'scheduledAlerts.edit', label: 'Manage scheduled alerts' },
      { cap: 'random.view', label: 'Use Random Watch' },
      { cap: 'recommendations.view', label: 'Use For You' },
      { cap: 'calendar.view', label: 'View calendar' },
    ],
  },
  {
    id: 'insights',
    title: 'Insights',
    items: [
      { cap: 'insights.view', label: 'View insights & analytics' },
    ],
  },
  {
    id: 'requests',
    title: 'Requests',
    items: [
      { cap: 'requests.view', label: 'View requests' },
      { cap: 'requests.create', label: 'Create requests' },
      { cap: 'requests.autoApprove', label: 'Request without approval' },
      { cap: 'requests.approve', label: 'Approve / decline requests' },
    ],
  },
  {
    id: 'torrents',
    title: 'Torrents',
    items: [
      { cap: 'torrents.view', label: 'View torrents' },
      { cap: 'torrents.add', label: 'Add torrents' },
      { cap: 'torrents.manage', label: 'Manage torrents (pause/resume/etc.)' },
      { cap: 'torrents.delete', label: 'Delete torrents' },
      { cap: 'torrents.bandwidth', label: 'Change bandwidth limits' },
    ],
  },
  {
    id: 'jellyfin',
    title: 'Jellyfin',
    items: [
      { cap: 'jellyfin.view', label: 'View Jellyfin library' },
      { cap: 'jellyfin.watchedState', label: 'Mark watched / unwatched in Jellyfin' },
      { cap: 'jellyfin.control', label: 'Control server (scan / restart / tasks)' },
      { cap: 'jellyfin.sessions', label: 'View active sessions' },
      { cap: 'jellyfin.stats', label: 'View playback analytics' },
    ],
  },
  {
    id: 'activity',
    title: 'Activity',
    items: [
      { cap: 'activity.view', label: 'View activity & queue' },
      { cap: 'activity.manage', label: 'Manage queue (remove / import / search)' },
    ],
  },
  {
    id: 'admin',
    title: 'Admin subsystems',
    items: [
      { cap: 'cleanup.view', label: 'View cleanup rules & history' },
      { cap: 'cleanup.manage', label: 'Manage cleanup rules, run cleanups & clear history (deletes downloads and files)' },
      { cap: 'prowlarr.view', label: 'View Prowlarr' },
      // Manage includes it: the search routes take either, so no stored
      // override is needed for someone who could already search.
      { cap: 'prowlarr.search', label: 'Search Prowlarr indexers (grabbing needs Manage)' },
      { cap: 'prowlarr.manage', label: 'Manage Prowlarr indexers, search and grab' },
      { cap: 'logs.view', label: 'View logs' },
      { cap: 'logs.manage', label: 'Delete logs' },
      // User management is role-gated (admin only), not a grantable capability:
      // the /api/users routes hard-require the admin role, so offering a
      // users.manage toggle here would grant a page that 403s on every request.
    ],
  },
  {
    id: 'settings',
    title: 'Settings',
    items: [
      { cap: 'settings.instances', label: 'Service connections' },
      { cap: 'settings.preferences', label: 'Preferences' },
      { cap: 'settings.notifications', label: 'Notification settings' },
      { cap: 'settings.storage', label: 'Storage / cache' },
      { cap: 'settings.logging', label: 'Logging settings' },
      { cap: 'settings.downloads', label: 'Download settings' },
      { cap: 'settings.appearance', label: 'Appearance' },
      { cap: 'settings.backup', label: 'Backup (export / import)' },
      { cap: 'settings.sessions', label: 'Sessions' },
      { cap: 'settings.account', label: 'Account' },
      { cap: 'settings.dashboardRefresh', label: 'Dashboard refresh settings' },
      // Members only when turned on for them; a token stops working once it is turned off.
      { cap: 'api.tokens', label: 'Make personal API tokens' },
    ],
  },
  {
    id: 'twitch',
    title: 'Twitch',
    items: [
      { cap: 'twitch.view', label: 'View Twitch feed, streamers and queue' },
      { cap: 'twitch.download', label: 'Queue, cancel and retry own Twitch downloads' },
      { cap: 'twitch.manage', label: 'Manage Twitch settings, rules, library and files' },
    ],
  },
  {
    id: 'youtube',
    title: 'YouTube',
    items: [
      { cap: 'youtube.view', label: 'View YouTube feed, channels and queue' },
      { cap: 'youtube.download', label: 'Queue, cancel and retry own YouTube downloads' },
      { cap: 'youtube.manage', label: 'Manage YouTube settings, rules, library and files' },
    ],
  },
  {
    id: 'notifications',
    title: 'Notifications',
    items: [
      { cap: 'notifications.view', label: 'View notification history' },
      { cap: 'notify.media', label: 'Receive media notifications' },
      { cap: 'notify.torrents', label: 'Receive torrent notifications' },
      { cap: 'notify.cleanup', label: 'Receive cleanup notifications' },
      { cap: 'notify.health', label: 'Receive health notifications' },
      { cap: 'notify.watchlist', label: 'Receive watchlist notifications' },
      { cap: 'notify.scheduled', label: 'Receive scheduled alert notifications' },
      { cap: 'notify.requests', label: 'Receive request notifications' },
      { cap: 'notify.digests', label: 'Receive activity digests' },
      { cap: 'notify.twitch', label: 'Receive Twitch notifications' },
      { cap: 'notify.youtube', label: 'Receive YouTube notifications' },
    ],
  },
] as const satisfies readonly CapabilityGroup[];

export type Capability = (typeof CAPABILITY_GROUPS)[number]['items'][number]['cap'];

export const CAPABILITIES: Capability[] = CAPABILITY_GROUPS.flatMap((group) =>
  group.items.map((item) => item.cap)
);

const CAPABILITY_SET = new Set<string>(CAPABILITIES);

/**
 * Sections whose pages open the TMDB title pages (/discover/movie, tv, person,
 * collection): Discover itself, the Movies and Series detail pages, Library
 * gaps (under series.view), Recommendations and Watchlist. Those pages and the
 * routes they read accept any of these, so revoking discover.view hides
 * Discover without breaking a title page reached from another section.
 */
export const TMDB_TITLE_PAGE_CAPABILITIES = [
  'discover.view',
  'movies.view',
  'series.view',
  'recommendations.view',
  'watchlist.view',
] as const satisfies readonly Capability[];

/**
 * Sections whose pages open the Anime detail pages (/anime/[id], character,
 * manga, staff, studio): Anime itself, Series detail (anime series link their
 * AniList entry, studio and staff), Watchlist and Recommendations.
 */
export const ANIME_DETAIL_PAGE_CAPABILITIES = [
  'anime.view',
  'series.view',
  'watchlist.view',
  'recommendations.view',
] as const satisfies readonly Capability[];

export function isCapability(value: string): value is Capability {
  return CAPABILITY_SET.has(value);
}

// Maps each of the 20 notification event types to the `notify.*` capability that
// gates it. healthWarning is split out to notify.health so a member who receives
// media pushes still won't get health/cleanup alerts. notifyEvent() uses this as
// the OUTER gate (capability); NotificationPreference.enabled is the inner gate.
export const EVENT_TYPE_TO_CAPABILITY: Record<NotificationEventType, Capability> = {
  grabbed: 'notify.media',
  imported: 'notify.media',
  upgraded: 'notify.media',
  downloadFailed: 'notify.media',
  importFailed: 'notify.media',
  titleAdded: 'notify.media',
  titleDeleted: 'notify.media',
  fileDeleted: 'notify.media',
  fileRenamed: 'notify.media',
  upcomingPremiere: 'notify.media',
  healthWarning: 'notify.health',
  healthRestored: 'notify.health',
  serviceDown: 'notify.health',
  serviceRestored: 'notify.health',
  diskLowSpace: 'notify.health',
  databaseBackup: 'notify.health',
  torrentAdded: 'notify.torrents',
  torrentCompleted: 'notify.torrents',
  torrentDeleted: 'notify.torrents',
  torrentErrored: 'notify.torrents',
  torrentStalled: 'notify.torrents',
  // Admin-only on top of this, like the events below: a member granted
  // jellyfin.sessions still never receives it.
  jellyfinPlaybackStart: 'jellyfin.sessions',
  cleanupStrike: 'notify.cleanup',
  cleanupRemoved: 'notify.cleanup',
  cleanupFailed: 'notify.cleanup',
  watchlistReminder: 'notify.watchlist',
  watchlistAvailable: 'notify.watchlist',
  watchingNewEpisode: 'notify.watchlist',
  scheduledAlert: 'notify.scheduled',
  requestCreated: 'notify.requests',
  requestApproved: 'notify.requests',
  requestAvailable: 'notify.requests',
  requestDeclined: 'notify.requests',
  requestFailed: 'notify.requests',
  leavingSoon: 'notify.requests',
  activityDigest: 'notify.digests',
  twitchVodNew: 'notify.twitch',
  twitchVodExpiring: 'notify.twitch',
  twitchDownloadComplete: 'notify.twitch',
  twitchDownloadFailed: 'notify.twitch',
  twitchWorkerIssue: 'notify.twitch',
  youtubeVideoNew: 'notify.youtube',
  youtubeDownloadComplete: 'notify.youtube',
  youtubeDownloadFailed: 'notify.youtube',
  youtubeCookiesExpired: 'notify.youtube',
  youtubeCleanupPaused: 'notify.youtube',
  // Admin-only on top of this (ADMIN_ONLY_EVENT_TYPES): a member granted
  // notify.health still never receives them.
  updateAvailable: 'notify.health',
  arrUpdateAvailable: 'notify.health',
  securityAlert: 'notify.health',
  // Only people who can use Random can join a Tonight pick, so only they get invited.
  tonightPickInvite: 'random.view',
};

/**
 * Events only admins receive, whatever a member is granted: they name other
 * people's sign-ins or what they are watching, or are about running the server
 * itself. Members do not see them in their settings, history or digest either.
 */
export const ADMIN_ONLY_EVENT_TYPES: ReadonlySet<NotificationEventType> = new Set<NotificationEventType>([
  'updateAvailable',
  'arrUpdateAvailable',
  'securityAlert',
  'jellyfinPlaybackStart',
]);

// Library alerts also go only to people who may see that library (notification-service.ts).
const NEEDS_A_LIBRARY: readonly Capability[] = ['series.view', 'movies.view', 'music.view'];
const NEEDS_SERIES_OR_MOVIES: readonly Capability[] = ['series.view', 'movies.view'];

/** What an alert's senders ask for besides its `notify.*` capability: any one of these. */
const EVENT_TYPE_ALSO_NEEDS_ANY: Partial<Record<NotificationEventType, readonly Capability[]>> = {
  grabbed: NEEDS_A_LIBRARY,
  imported: NEEDS_A_LIBRARY,
  upgraded: NEEDS_SERIES_OR_MOVIES,
  downloadFailed: NEEDS_A_LIBRARY,
  importFailed: NEEDS_A_LIBRARY,
  upcomingPremiere: NEEDS_A_LIBRARY,
  titleAdded: NEEDS_SERIES_OR_MOVIES,
  titleDeleted: NEEDS_SERIES_OR_MOVIES,
  fileDeleted: NEEDS_SERIES_OR_MOVIES,
  fileRenamed: NEEDS_SERIES_OR_MOVIES,
  watchlistAvailable: NEEDS_SERIES_OR_MOVIES,
  watchingNewEpisode: ['series.view'],
  leavingSoon: NEEDS_SERIES_OR_MOVIES,
  tonightPickInvite: NEEDS_SERIES_OR_MOVIES,
  // Sent only to people who can change those settings.
  youtubeCookiesExpired: ['youtube.manage'],
  youtubeCleanupPaused: ['youtube.manage'],
};

/**
 * Whether an alert can ever reach this person, so whether a switch for it says
 * anything. `may` answers for one capability. Delivery makes its own checks.
 */
export function canReceiveEvent(type: NotificationEventType, isAdmin: boolean, may: (cap: Capability) => boolean): boolean {
  // Nothing sends it since scheduled alerts took over. The type stays: saved preferences, channels and old history name it.
  if (type === 'watchlistReminder') return false;
  if (isAdmin) return true;
  // New requests go to the admins, who approve them; so do the database backup's alerts.
  if (type === 'requestCreated' || type === 'databaseBackup' || ADMIN_ONLY_EVENT_TYPES.has(type)) return false;
  if (type === 'watchlistAvailable' && !may('watchlist.view')) return false;
  const also = EVENT_TYPE_ALSO_NEEDS_ANY[type];
  return may(EVENT_TYPE_TO_CAPABILITY[type]) && (!also || also.some(may));
}
