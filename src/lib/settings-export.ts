import type { ServiceType } from '@prisma/client';
import type { LibraryCleanupSettings } from '@/lib/library-cleanup/config';
import { EVENT_TYPES, type NotificationEventType } from '@/lib/notification-events';
import { STORE_VERSION } from '@/lib/store';
import type {
  DownloadCleanerConfigShape,
  QueueCleanerConfigShape,
  SeedingRuleShape,
  SlowRuleShape,
  StallRuleShape,
} from '@/lib/cleanup/types';
import type { BandwidthSchedule } from '@/lib/bandwidth-scheduler/types';
import type { DiskThreshold } from '@/lib/disk-space';

// Allow-lists shared by import validation + the import route. Kept here so the
// client-side validator and the server-side applier agree on what's known.
export const ANIME_MAPPING_STATES = new Set<string>([
  'AUTO_MATCH', 'AUTO_UNMATCHED', 'MANUAL_MATCH', 'MANUAL_NONE',
]);
export const ANIME_MAPPING_ENTRY_SOURCES = new Set<string>(['auto', 'manual']);
export const USER_ROLE_VALUES = new Set<string>(['admin', 'member']);
export const USER_STATUS_VALUES = new Set<string>(['active', 'pending', 'disabled']);
export const USER_TEMPLATE_VALUES = new Set<string>(['admin', 'member']);

export const EXPORT_FORMAT_KIND = 'helprr-settings-export';
// v2: scheduledAlerts section; per-account watchlist/scheduledAlerts/dashboardLayouts
// under users; dashboardLayouts section restricted to global (admin) layouts.
// v3: youtube section (settings, rules, the exporter's channel and playlist follows).
// Older files import fine — every v2/v3 field is additive and optional.
export const EXPORT_FORMAT_VERSION = 3;
// Max import payload size. v2 exports carry every account's watchlist, alerts,
// and layouts under users, so the ceiling is higher than the old 2 MiB.
export const MAX_IMPORT_BYTES = 4_194_304;

export type UiPrefCategoryId =
  | 'navigation'
  | 'mediaViews'
  | 'discover'
  | 'anime'
  | 'torrents'
  | 'prowlarr'
  | 'activity'
  | 'requests'
  | 'notificationFilters'
  | 'calendar'
  | 'insights'
  | 'cleanup'
  | 'dashboardTheme'
  | 'interaction'
  | 'watch'
  | 'playback'
  | 'search'
  | 'random';

export const UI_PREF_CATEGORY_LABELS: Record<UiPrefCategoryId, string> = {
  navigation: 'Navigation',
  mediaViews: 'Movies, series & music views',
  discover: 'Discover',
  anime: 'Anime',
  torrents: 'Torrents',
  prowlarr: 'Prowlarr indexers',
  activity: 'Activity',
  requests: 'Requests (Seerr)',
  notificationFilters: 'Notification filters',
  calendar: 'Calendar',
  insights: 'Insights date range',
  cleanup: 'Cleanup history filters',
  dashboardTheme: 'Dashboard theme',
  interaction: 'Touch & interaction',
  watch: 'Watch skin',
  playback: 'Playback & subtitles',
  search: 'Search history',
  random: 'Random filters',
};

// Every key in store.ts PERSISTED_KEYS must appear in exactly one category here,
// or it silently resets on migration. Sole exception: discoverLayout, which is
// server-owned and travels via the dedicated discoverLayout export section.
export const UI_PREF_CATEGORY_FIELDS: Record<UiPrefCategoryId, readonly string[]> = {
  navigation: ['navPosition', 'navOrder', 'disabledNavItems', 'defaultPage', 'sidebarCollapsed'],
  mediaViews: [
    'mediaView',
    'twitchFeedView',
    'youtubeFeedView',
    'twitchLibraryView',
    'youtubeLibraryView',
    'moviesView', 'moviesPosterSize', 'moviesSort', 'moviesSearch',
    'moviesSortDirection', 'moviesFilter', 'moviesInstanceFilter', 'moviesWatchFilter', 'moviesVisibleFields',
    'moviesFacetFilter', 'moviesSavedFilters',
    'seriesView', 'seriesPosterSize', 'seriesSort', 'seriesSearch',
    'seriesSortDirection', 'seriesFilter', 'seriesInstanceFilter', 'seriesWatchFilter', 'seriesVisibleFields',
    'seriesFacetFilter', 'seriesSavedFilters',
    'musicView', 'musicPosterSize', 'musicSort', 'musicSearch',
    'musicSortDirection', 'musicFilter', 'musicInstanceFilter', 'musicVisibleFields',
    'musicFacetFilter', 'musicSavedFilters',
  ],
  discover: ['discoverContentType', 'discoverSort', 'discoverSortDirection', 'discoverFilters'],
  anime: ['animeSort', 'animeFilters', 'animeCarouselOrder', 'disabledAnimeCarousels'],
  torrents: [
    'torrentsFilter', 'torrentsCategoryFilter', 'torrentsTagFilter', 'torrentsTrackerFilter', 'torrentsInstance',
    'torrentsSortKey', 'torrentsSortDir', 'torrentsView', 'torrentsTableColumns',
  ],
  prowlarr: ['prowlarrIndexerView'],
  activity: ['activityTab', 'activitySortBy', 'activitySortDirection', 'activityFilterBy', 'activityInstanceFilter', 'activityShowUnmonitored'],
  requests: ['requestsTab', 'requestsFilter', 'requestsUserFilter', 'requestsTypeFilter', 'requestsSort', 'requestsSortDirection'],
  notificationFilters: ['notificationsFilters'],
  calendar: [
    'calendarView', 'calendarTypeFilter',
    'calendarShowImages', 'calendarShowScheduled', 'calendarInstanceFilter',
    'calendarImageOpacity',
  ],
  insights: ['insightsDateFrom', 'insightsDateTo'],
  cleanup: ['cleanupHistoryFilters'],
  dashboardTheme: [
    'dashboardAccent', 'dashboardPalette', 'dashboardGradient', 'dashboardFont',
    'dashboardFg', 'dashboardFgMute', 'dashboardFgSubtle',
    'liquidGlass', 'glassMode', 'glassIntensity',
  ],
  interaction: ['hapticsEnabled'],
  watch: ['watchSkin', 'watchPreviews'],
  playback: ['subtitleAppearance', 'playerSkipBackSeconds', 'playerSkipForwardSeconds'],
  search: ['searchHistory'],
  random: ['randomFilters'],
};

export const UI_PREF_CATEGORY_IDS: readonly UiPrefCategoryId[] = Object.keys(
  UI_PREF_CATEGORY_FIELDS
) as UiPrefCategoryId[];

export const SERVICE_TYPES_EXPORTABLE: readonly ServiceType[] = [
  'RADARR', 'SONARR', 'LIDARR', 'QBITTORRENT', 'PROWLARR', 'JELLYFIN', 'TMDB', 'ANILIST', 'SEERR', 'TWITCH', 'YOUTUBE',
] as const;

export const SERVICE_TYPE_LABELS: Record<ServiceType, string> = {
  RADARR: 'Radarr',
  SONARR: 'Sonarr',
  LIDARR: 'Lidarr',
  QBITTORRENT: 'qBittorrent',
  PROWLARR: 'Prowlarr',
  JELLYFIN: 'Jellyfin',
  TMDB: 'TMDB',
  ANILIST: 'AniList',
  SEERR: 'Seerr',
  TWITCH: 'Twitch',
  YOUTUBE: 'YouTube',
};

export interface ExportedServiceConnection {
  type: ServiceType;
  label: string;
  isDefault: boolean;
  url: string;
  externalUrl: string | null;
  username: string | null;
  apiKey: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  // { name: value } map; a secret like apiKey, so only present when the export
  // includes secrets. null = omitted (no secrets, or none configured).
  customHeaders: Record<string, string> | null;
}

export interface ExportedAppSettings {
  pollingIntervalSecs: number;
  activityRefreshIntervalSecs: number;
  torrentsRefreshIntervalSecs: number;
  cacheImagesEnabled: boolean;
  timeZone: string;
  logEnabled: boolean;
  logLevel: string;
  logMaxFileMb: number;
  logRetentionDays: number;
  notificationHistoryRetentionDays: number;
  logClientConsoleEnabled: boolean;
  logFailedRequestBodies: boolean;
  logFailedResponseBodies: boolean;
  upcomingNotifyMode: string;
  upcomingNotifyBeforeMins: number;
  upcomingDailyNotifyHour: number;
  watchProviderRegion: string;
  activityDigestMode: string;
  activityDigestHour: number;
  activityDigestDayOfWeek: number;
  notificationGroupingEnabled: boolean;
  // Optional: absent in exports made before the service-down alert delay existed.
  serviceDownAlertDelaySecs?: number;
  // Optional: absent in exports made before the torrent stalled alert existed.
  torrentStalledAlertMins?: number;
  animeAutoMapEnabled: boolean;
  animeAutoMapHour: number;
  // Optional: absent in exports made before the update-check switch existed.
  updateCheckEnabled?: boolean;
  anilistSectionsTtlMin: number;
  anilistBrowseTtlMin: number;
  anilistDetailTtlMin: number;
  anilistAiringTtlMin: number;
  // Stored bandwidth-schedule JSON; re-normalized via parseBandwidthSchedule() on import.
  qbtBandwidthSchedule: BandwidthSchedule | null;
  // Per-disk low-space alert config; re-normalized via parseDiskThresholds() on import.
  diskThresholds: DiskThreshold[];
}

export interface ExportedNotificationRule {
  eventType: NotificationEventType;
  enabled: boolean;
  tagFilter: string | null;
  qualityFilter: string | null;
  // Optional: absent in exports created before the muted-users filter existed.
  mutedUserFilter?: string | null;
}

export interface ExportedNotificationDevice {
  deviceName: string;
  rules: ExportedNotificationRule[];
}

export interface ExportedCleanup {
  queueConfig: QueueCleanerConfigShape;
  downloadConfig: DownloadCleanerConfigShape;
  stallRules: StallRuleShape[];
  slowRules: SlowRuleShape[];
  // System-managed seeding rules (the auto-remove-imported synthetic rule) are
  // excluded — they're regenerated from downloadConfig on import.
  seedingRules: SeedingRuleShape[];
  // Library cleanup ("Leaving soon") rules and options. Optional: absent in
  // exports made before it existed; marked titles are not exported.
  libraryConfig?: LibraryCleanupSettings;
}

export interface ExportedDashboardLayout {
  name: string;
  isBuiltIn: boolean;
  slug: 'desktop' | 'mobile' | null;
  // Widget instances — validated at import via the dashboard-layouts validators.
  widgets: unknown[];
}

export interface ExportedDashboardLayouts {
  // v2: only global (admin-scope) layouts. Members' personal layouts travel
  // inside users.accounts[].dashboardLayouts so they re-attach to their owner.
  layouts: ExportedDashboardLayout[];
  // Default-layout references by name (IDs are install-local). Built-ins can
  // also be matched via slug as a fallback.
  defaultDesktopLayoutName: string | null;
  defaultMobileLayoutName: string | null;
}

export interface ExportedWatchlistTag {
  name: string;
  color: string | null;
}

export interface ExportedWatchlistItem {
  source: string;
  externalId: string;
  mediaType: string;
  title: string;
  year: number | null;
  posterUrl: string | null;
  overview: string | null;
  rating: number | null;
  addedAt: string;
  reminderAt: string | null;
  tags: string[];
}

export interface ExportedWatchlist {
  items: ExportedWatchlistItem[];
  tags: ExportedWatchlistTag[];
}

export interface ExportedScheduledAlert {
  source: string;
  externalId: string;
  mediaType: string;
  // ServiceConnection id snapshot — install-local; import keeps it only when a
  // connection with that id still exists, else finds the one of the same type and name.
  instanceId: string | null;
  // Absent in older exports.
  instanceType?: string | null;
  instanceLabel?: string | null;
  /** The app had several instances, so the title's id says nothing without the right one. */
  oneOfSeveral?: boolean;
  title: string;
  subtitle: string | null;
  posterUrl: string | null;
  href: string | null;
  scheduleMode: string;
  scope: string;
  releaseTypes: string[];
  offsetMinutes: number;
  timeZone: string;
  metadata: Record<string, unknown> | null;
  // Absolute alerts fire once at a fixed time held only by their occurrence row;
  // release_relative occurrences regenerate from the rule, so this stays null.
  absoluteNotifyAt: string | null;
}

export interface ExportedScheduledAlerts {
  alerts: ExportedScheduledAlert[];
}

export interface ExportedAnimeMappingEntry {
  anilistMediaId: number;
  isPrimary: boolean;
  order: number;
  source: string;
  titleSnapshot: string | null;
}

export interface ExportedAnimeMapping {
  // ServiceConnection.label of the mapping's Sonarr instance (IDs are install-local).
  sonarrInstanceLabel: string;
  sonarrSeriesId: number;
  state: string;
  matchMethod: string | null;
  confidence: number | null;
  seriesTitleSnapshot: string;
  seriesYearSnapshot: number | null;
  seriesTvdbIdSnapshot: number | null;
  seriesTmdbIdSnapshot: number | null;
  entries: ExportedAnimeMappingEntry[];
}

export interface ExportedAnimeMappings {
  mappings: ExportedAnimeMapping[];
}

export interface ExportedUserSettings {
  timeZone: string | null;
  upcomingNotifyMode: string | null;
  activityDigestMode: string | null;
  quietHoursEnabled: boolean;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  // Absent in exports made before the date/time format preference existed.
  timeFormat?: string | null;
  dateFormat?: string | null;
  // Absent in exports made before "New episode" alerts existed.
  watchingEpisodeDays?: number;
  // Absent in exports made before it was saved per account (the switch was per device).
  calendarMonitoredOnly?: boolean;
  // Absent in exports made before the Twitch and YouTube count settings existed.
  showNewVideoCounts?: boolean;
  downloadedCountsAsSeen?: boolean;
  // v2: the user's chosen default layouts by name (IDs are install-local).
  // Resolved against their own layouts first, then the global ones.
  defaultDesktopLayoutName?: string | null;
  defaultMobileLayoutName?: string | null;
}

export interface ExportedUserAniListIdentity {
  anilistUserId: number | null;
  username: string | null;
  avatar: string | null;
  siteUrl: string | null;
  scoreFormat: string | null;
}

export interface ExportedUserAccount {
  id: string;
  username: string;
  displayName: string;
  role: string;
  status: string;
  template: string;
  permissions: Record<string, unknown>; // capability deltas, validated via parsePermissions()
  jellyfinUserId: string | null;
  seerrUserId: string | null;
  // Only written when "Include API keys / tokens" is on (the scrypt hash).
  passwordHash?: string | null;
  settings: ExportedUserSettings | null;
  // Identity only — OAuth tokens are install-bound and deliberately excluded.
  anilist: ExportedUserAniListIdentity | null;
  // v2: this account's own content so a full-instance migration restores every
  // user, not just the exporting admin. All optional — absent in v1 files.
  watchlist?: ExportedWatchlist | null;
  scheduledAlerts?: ExportedScheduledAlert[] | null;
  dashboardLayouts?: ExportedDashboardLayout[] | null;
  // This account's outbound notification channels (ntfy, webhook, …).
  notificationChannels?: ExportedNotificationChannel[] | null;
}

export interface ExportedNotificationChannel {
  type: string;
  name: string;
  enabled: boolean;
  events: string[];
  /** The non-secret settings. */
  config: Record<string, string>;
  /** The secret fields in plain text; only when "Include API keys / tokens" is on, and only for the exporter's own channels. */
  secrets?: Record<string, string> | null;
}

export interface ExportedTwitch {
  settings?: Record<string, unknown>;
  /** Encrypted, and only with includeSecrets. */
  browserAuthToken?: string | null;
  subscriptions?: Array<{
    twitchUserId: string;
    login: string;
    displayName: string;
    notifyNewVods: boolean;
    policy?: unknown;
    typePolicies?: unknown;
  }>;
}

export interface ExportedYoutube {
  // The spare account's cookies and the cleanup viewer never leave: one is a
  // credential, the other names a Jellyfin user and connection of this install.
  settings?: Record<string, unknown>;
  subscriptions?: Array<{
    channelId: string;
    login: string;
    folderName: string;
    displayName: string;
    notifyNewVods: boolean;
    policy?: unknown;
    typePolicies?: unknown;
  }>;
  playlists?: Array<{
    playlistId: string;
    title: string;
    notifyNewVideos: boolean;
  }>;
}

export interface ExportedUsers {
  accounts: ExportedUserAccount[];
  /**
   * Set by exports made since music.manageFiles existed. Without it (an older
   * export) a music.delete override also sets music.manageFiles on import, since
   * music.delete gated Lidarr renames then.
   */
  musicManageFiles?: true;
  /**
   * Set by exports made since the "upgraded" notification event existed.
   * Without it (an older export) a channel set to "imported" also gets
   * "upgraded" on import, since upgrades were sent as imports then.
   */
  upgradedEvent?: true;
  /**
   * Set by exports made since the "healthRestored" notification event existed.
   * Without it (an older export) a channel set to "healthWarning" also gets
   * "healthRestored" on import, as the migration that added it did.
   */
  healthRestoredEvent?: true;
}

export interface SettingsExportPayload {
  kind: typeof EXPORT_FORMAT_KIND;
  version: number;
  exportedAt: string;
  zustandVersion: number;
  includesSecrets: boolean;
  uiPrefs?: Partial<Record<UiPrefCategoryId, Record<string, unknown>>>;
  appSettings?: ExportedAppSettings;
  serviceConnections?: ExportedServiceConnection[];
  notificationPrefs?: ExportedNotificationDevice[];
  cleanup?: ExportedCleanup;
  twitch?: ExportedTwitch;
  youtube?: ExportedYoutube;
  discoverLayout?: Record<string, unknown>;
  dashboardLayouts?: ExportedDashboardLayouts;
  watchlist?: ExportedWatchlist;
  scheduledAlerts?: ExportedScheduledAlerts;
  animeMappings?: ExportedAnimeMappings;
  users?: ExportedUsers;
}

export function extractUiPrefsByCategory(
  state: Record<string, unknown>,
  categoryId: UiPrefCategoryId
): Record<string, unknown> {
  const fields = UI_PREF_CATEGORY_FIELDS[categoryId];
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    if (field in state) result[field] = state[field];
  }
  return result;
}

export interface ImportValidationOk {
  ok: true;
  payload: SettingsExportPayload;
  warnings: string[];
}

export interface ImportValidationError {
  ok: false;
  error: string;
}

export function validateImportFile(
  raw: unknown
): ImportValidationOk | ImportValidationError {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'File is not a valid JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== EXPORT_FORMAT_KIND) {
    return { ok: false, error: 'This does not look like a Helprr settings export.' };
  }
  if (typeof obj.version !== 'number' || obj.version > EXPORT_FORMAT_VERSION) {
    return {
      ok: false,
      error: `Unsupported export format version (${String(obj.version)}). Update Helprr and try again.`,
    };
  }
  const zustandVersion = typeof obj.zustandVersion === 'number' ? obj.zustandVersion : 0;
  if (zustandVersion > STORE_VERSION) {
    return {
      ok: false,
      error: 'This export was created by a newer version of Helprr. Update first, then import.',
    };
  }

  const warnings: string[] = [];

  if (obj.uiPrefs !== undefined && (typeof obj.uiPrefs !== 'object' || obj.uiPrefs === null)) {
    return { ok: false, error: 'Invalid uiPrefs section.' };
  }
  if (obj.appSettings !== undefined && (typeof obj.appSettings !== 'object' || obj.appSettings === null)) {
    return { ok: false, error: 'Invalid appSettings section.' };
  }
  if (obj.serviceConnections !== undefined && !Array.isArray(obj.serviceConnections)) {
    return { ok: false, error: 'Invalid serviceConnections section.' };
  }
  if (obj.notificationPrefs !== undefined && !Array.isArray(obj.notificationPrefs)) {
    return { ok: false, error: 'Invalid notificationPrefs section.' };
  }
  if (obj.twitch !== undefined && (typeof obj.twitch !== 'object' || obj.twitch === null)) {
    return { ok: false, error: 'Invalid Twitch section.' };
  }
  if (obj.youtube !== undefined && (typeof obj.youtube !== 'object' || obj.youtube === null || Array.isArray(obj.youtube))) {
    return { ok: false, error: 'Invalid YouTube section.' };
  }
  if (obj.cleanup !== undefined && (typeof obj.cleanup !== 'object' || obj.cleanup === null)) {
    return { ok: false, error: 'Invalid cleanup section.' };
  }
  if (
    obj.discoverLayout !== undefined &&
    (typeof obj.discoverLayout !== 'object' ||
      obj.discoverLayout === null ||
      Array.isArray(obj.discoverLayout))
  ) {
    return { ok: false, error: 'Invalid discoverLayout section.' };
  }
  if (
    obj.dashboardLayouts !== undefined &&
    (typeof obj.dashboardLayouts !== 'object' ||
      obj.dashboardLayouts === null ||
      Array.isArray(obj.dashboardLayouts) ||
      !Array.isArray((obj.dashboardLayouts as { layouts?: unknown }).layouts))
  ) {
    return { ok: false, error: 'Invalid dashboardLayouts section.' };
  }
  if (
    obj.watchlist !== undefined &&
    (typeof obj.watchlist !== 'object' ||
      obj.watchlist === null ||
      Array.isArray(obj.watchlist) ||
      !Array.isArray((obj.watchlist as { items?: unknown }).items) ||
      !Array.isArray((obj.watchlist as { tags?: unknown }).tags))
  ) {
    return { ok: false, error: 'Invalid watchlist section.' };
  }
  if (
    obj.scheduledAlerts !== undefined &&
    (typeof obj.scheduledAlerts !== 'object' ||
      obj.scheduledAlerts === null ||
      Array.isArray(obj.scheduledAlerts) ||
      !Array.isArray((obj.scheduledAlerts as { alerts?: unknown }).alerts))
  ) {
    return { ok: false, error: 'Invalid scheduledAlerts section.' };
  }
  if (
    obj.animeMappings !== undefined &&
    (typeof obj.animeMappings !== 'object' ||
      obj.animeMappings === null ||
      Array.isArray(obj.animeMappings) ||
      !Array.isArray((obj.animeMappings as { mappings?: unknown }).mappings))
  ) {
    return { ok: false, error: 'Invalid animeMappings section.' };
  }
  if (
    obj.users !== undefined &&
    (typeof obj.users !== 'object' ||
      obj.users === null ||
      Array.isArray(obj.users) ||
      !Array.isArray((obj.users as { accounts?: unknown }).accounts))
  ) {
    return { ok: false, error: 'Invalid users section.' };
  }

  if (Array.isArray(obj.notificationPrefs)) {
    for (const device of obj.notificationPrefs as unknown[]) {
      if (!device || typeof device !== 'object') continue;
      const rules = (device as { rules?: unknown }).rules;
      if (!Array.isArray(rules)) continue;
      for (const rule of rules) {
        const r = rule as { eventType?: unknown };
        if (typeof r.eventType !== 'string' || !(EVENT_TYPES as readonly string[]).includes(r.eventType)) {
          warnings.push(`Unknown event type "${String(r.eventType)}" will be skipped.`);
        }
      }
    }
  }

  const animeMappings = obj.animeMappings as { mappings?: unknown } | undefined;
  if (animeMappings && Array.isArray(animeMappings.mappings)) {
    for (const m of animeMappings.mappings as unknown[]) {
      if (!m || typeof m !== 'object') continue;
      const state = (m as { state?: unknown }).state;
      if (typeof state !== 'string' || !ANIME_MAPPING_STATES.has(state)) {
        warnings.push(`Anime mapping with unknown state "${String(state)}" will be skipped.`);
      }
    }
  }

  const users = obj.users as { accounts?: unknown } | undefined;
  if (users && Array.isArray(users.accounts)) {
    for (const a of users.accounts as unknown[]) {
      if (!a || typeof a !== 'object') continue;
      const role = (a as { role?: unknown }).role;
      if (typeof role !== 'string' || !USER_ROLE_VALUES.has(role)) {
        warnings.push(`User with unknown role "${String(role)}" will be imported as a member.`);
      }
    }
  }

  return {
    ok: true,
    payload: { ...obj, zustandVersion, kind: EXPORT_FORMAT_KIND } as SettingsExportPayload,
    warnings,
  };
}

export function pickUiPrefsForCategories(
  uiPrefs: Partial<Record<UiPrefCategoryId, Record<string, unknown>>>,
  categories: UiPrefCategoryId[]
): Partial<Record<UiPrefCategoryId, Record<string, unknown>>> {
  const result: Partial<Record<UiPrefCategoryId, Record<string, unknown>>> = {};
  for (const id of categories) {
    if (uiPrefs[id]) result[id] = uiPrefs[id];
  }
  return result;
}
