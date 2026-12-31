import axios, { AxiosInstance } from 'axios';
import crypto from 'crypto';
import { ConfigurationError } from '@/lib/config-error';
import { getInstallKey } from '@/lib/install-key';
import { keepAliveHttpAgent, keepAliveHttpsAgent } from '@/lib/http-agents';
import { refuseRedirectToAnotherHost } from '@/lib/redirect-guard';
import { getAppTimeZone, getLocalDateKey, getTimeZoneOffsetMinutes } from '@/lib/timezone';
import type {
  JellyfinSystemInfo,
  JellyfinLibrary,
  JellyfinVirtualFolder,
  JellyfinItem,
  JellyfinItemsResponse,
  JellyfinUserData,
  JellyfinSession,
  JellyfinItemCounts,
  JellyfinSearchResult,
  JellyfinActivityResponse,
  JellyfinDevice,
  JellyfinDevicesResponse,
  JellyfinUser,
  JellyfinScheduledTask,
  JellyfinAuthKey,
  PlaybackUserActivity,
  PlaybackActivityItem,
  PlaybackBreakdownEntry,
} from '@/types/jellyfin';
import type {
  PlaybackInfoRequest,
  PlaybackInfoResponse,
  PlaybackProgressPayload,
  MediaSegment,
} from '@/types/jellyfin-streaming';
import { CATALOG_ITEM_FIELDS, CATALOG_LIST_FIELDS } from '@/types/jellyfin-streaming';

const CLIENT_NAME = 'Helprr';
const CLIENT_VERSION = '1.0.0';
const DEVICE_NAME = 'Helprr Server';
export const DEVICE_ID = 'helprr-server';
const AUTH_DEVICE_NAME = 'Helprr';
// A dot segment, a query or fragment marker, an escape, a backslash, whitespace
// or a control character (the parser trims those from the ends before it
// resolves dot segments).
const UNSAFE_PATH_RE = /(?:^|\/)\.{1,2}(?:\/|$)|[?#%\\\s\p{Cc}]/u;

/**
 * Device identity used when minting a *member's* own access token.
 *
 * Jellyfin keys a device record by DeviceId and hands it to whoever
 * authenticated last, so minting every member's token against one shared
 * constant makes them overwrite each other in Dashboard → Devices. Derive a
 * stable id per Jellyfin account instead.
 *
 * Per install too: when the same user signs in again with the same DeviceId,
 * Jellyfin revokes the token it issued before (verified against 12.4.0). Two
 * Helprr installs on one Jellyfin (stable and development, say) would then
 * each sign the other out of playback, so the id is keyed with this install's
 * secret. Within an install it stays stable, and it changes only if the secret
 * rotates, which already makes stored tokens unreadable.
 *
 * Derived rather than stored: a token is accepted when presented with a
 * *different* DeviceId than it was minted against (verified against 10.11.11),
 * so playback keeps using the browser's own id and this one only has to be
 * unique and stable. It is an HMAC so the dashboard carries neither usernames
 * nor anything about the secret; the username is already visible as the
 * device's owner. The key is separated by a label so it is never the same key
 * material the token store encrypts with.
 */
export function authDeviceId(username: string): string {
  const key = crypto.createHmac('sha256', getInstallKey('sign in to Jellyfin'))
    .update('helprr:jellyfin-auth-device-id')
    .digest();
  const digest = crypto.createHmac('sha256', key).update(username.toLowerCase()).digest('hex');
  return `helprr-user-${digest.slice(0, 16)}`;
}

export class JellyfinClient {
  private client: AxiosInstance;
  private serverUrl: string;
  private userId: string;
  private token: string;
  private playbackToken: string;
  private readSignal?: AbortSignal;

  /** A request-local view. Shared clients, authentication and writes are untouched. */
  withReadSignal(signal: AbortSignal): JellyfinClient {
    const scoped = Object.assign(Object.create(Object.getPrototypeOf(this)), this) as JellyfinClient;
    scoped.readSignal = signal;
    return scoped;
  }

  /**
   * `token` is the admin API key and serves every *read*: those are scoped by an
   * explicit userId param, so the key reads any member's data correctly.
   *
   * `playbackToken` is the member's own Jellyfin access token and serves only
   * playback. Jellyfin resolves a session's user from the token alone — the
   * /Sessions/Playing* models have no UserId field — so an admin-key session is
   * attributed to nobody. Reads deliberately stay on the API key: a revoked
   * member token must degrade playback, never blank someone's library.
   */
  constructor(
    url: string,
    token: string,
    userId: string = '',
    customHeaders?: Record<string, string>,
    playbackToken: string = '',
  ) {
    this.serverUrl = url.replace(/\/+$/, '');
    this.userId = userId;
    this.token = token;
    this.playbackToken = playbackToken;
    this.client = axios.create({
      baseURL: this.serverUrl,
      headers: {
        ...customHeaders,
        'Authorization': `MediaBrowser Token="${token}", Client="${CLIENT_NAME}", Device="${DEVICE_NAME}", DeviceId="${DEVICE_ID}", Version="${CLIENT_VERSION}"`,
        'Content-Type': 'application/json',
      },
      timeout: 30000, // 30 second timeout
      httpAgent: keepAliveHttpAgent,
      httpsAgent: keepAliveHttpsAgent,
      beforeRedirect: refuseRedirectToAnotherHost,
    });
    // Ids are interpolated into request paths, and the URL parser resolves dot
    // segments. An id such as `../Items/x?` would turn this signed call into a
    // call to another endpoint, so a path that could be re-read is never sent.
    this.client.interceptors.request.use((config) => {
      if (UNSAFE_PATH_RE.test(config.url ?? '')) {
        throw new Error('Refusing a Jellyfin request with an unsafe path');
      }
      return config;
    });
  }

  getServerUrl(): string {
    return this.serverUrl;
  }

  /**
   * Validate a username + password against a Jellyfin server via
   * POST /Users/AuthenticateByName. Used only by "Sign in with Jellyfin"; it
   * needs no pre-existing token, so it's static and constructs its own request.
   *
   * Returns a discriminated result rather than throwing so the caller can map
   * cleanly: bad password → 'invalid_credentials' (401), anything else (server
   * down, changed API, network error) → 'unavailable' so the UI steers the user
   * back to local password login. Helprr never becomes hard-dependent on JF.
   */
  static async authenticateByName(
    serverUrl: string,
    username: string,
    password: string
  ): Promise<
    | { ok: true; userId: string; accessToken: string; userName: string }
    | { ok: false; reason: 'invalid_credentials' | 'unavailable' }
  > {
    const base = serverUrl.replace(/\/+$/, '');
    try {
      // Inside the try: authDeviceId throws without an install secret, and
      // that too is 'unavailable', not a 500.
      const authHeader = `MediaBrowser Client="${CLIENT_NAME}", Device="${AUTH_DEVICE_NAME}", DeviceId="${authDeviceId(username)}", Version="${CLIENT_VERSION}"`;
      const response = await axios.post(
        `${base}/Users/AuthenticateByName`,
        { Username: username, Pw: password },
        {
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
          beforeRedirect: refuseRedirectToAnotherHost,
        }
      );
      const data = response.data as {
        User?: { Id?: string; Name?: string };
        AccessToken?: string;
      };
      const userId = data?.User?.Id;
      const accessToken = data?.AccessToken;
      if (!userId || !accessToken) {
        return { ok: false, reason: 'unavailable' };
      }
      return { ok: true, userId, accessToken, userName: data.User?.Name ?? username };
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 401) {
        return { ok: false, reason: 'invalid_credentials' };
      }
      return { ok: false, reason: 'unavailable' };
    }
  }

  private async get<T>(endpoint: string, params?: Record<string, unknown>): Promise<T> {
    const response = await this.client.get<T>(endpoint, { params, signal: this.readSignal });
    return response.data;
  }

  private requireUserId(): string {
    if (!this.userId) {
      throw new ConfigurationError('Jellyfin userId is not configured. Re-test and save Jellyfin settings.');
    }
    return this.userId;
  }

  private isPluginMissingError(error: unknown): boolean {
    return axios.isAxiosError(error) && error.response?.status === 404;
  }

  private isBadRequestError(error: unknown): boolean {
    return axios.isAxiosError(error) && error.response?.status === 400;
  }

  private isUnauthorizedError(error: unknown): boolean {
    return axios.isAxiosError(error) && error.response?.status === 401;
  }

  private isForbiddenError(error: unknown): boolean {
    return axios.isAxiosError(error) && error.response?.status === 403;
  }

  private isNotFoundError(error: unknown): boolean {
    return axios.isAxiosError(error) && error.response?.status === 404;
  }

  private canFallbackUserResolution(error: unknown): boolean {
    return this.isBadRequestError(error) || this.isUnauthorizedError(error) || this.isForbiddenError(error) || this.isNotFoundError(error);
  }

  private pickPreferredUser(users: JellyfinUser[]): JellyfinUser | null {
    if (users.length === 0) return null;
    const activeUsers = users.filter((user) => !user.Policy?.IsHidden && !user.Policy?.IsDisabled);
    const pool = activeUsers.length > 0 ? activeUsers : users;

    const adminNamed = pool.find((user) => user.Policy?.IsAdministrator && user.Name.toLowerCase() === 'admin');
    if (adminNamed) return adminNamed;

    const anyAdmin = pool.find((user) => user.Policy?.IsAdministrator);
    if (anyAdmin) return anyAdmin;

    return pool[0] ?? null;
  }

  async getSystemInfo(): Promise<JellyfinSystemInfo> {
    return this.get<JellyfinSystemInfo>('/System/Info');
  }

  /** The server's configuration (admin key): `RemoteClientBitrateLimit` is read from it. */
  async getServerConfiguration(): Promise<{ RemoteClientBitrateLimit?: number }> {
    return this.get('/System/Configuration');
  }

  /** The network configuration (admin key): which subnets Jellyfin counts as its LAN. */
  async getNetworkConfiguration(): Promise<{ LocalNetworkSubnets?: string[]; EnableIPv4?: boolean; EnableIPv6?: boolean }> {
    return this.get('/System/Configuration/network');
  }

  async getCurrentUser(): Promise<JellyfinUser> {
    return this.get<JellyfinUser>('/Users/Me');
  }

  async getLibraries(): Promise<JellyfinLibrary[]> {
    const data = await this.get<{ Items: JellyfinLibrary[] }>('/UserViews', { userId: this.requireUserId() });
    return data.Items;
  }

  /** Admin endpoint: every configured library with its on-disk paths + options. */
  async getVirtualFolders(): Promise<JellyfinVirtualFolder[]> {
    return this.get<JellyfinVirtualFolder[]>('/Library/VirtualFolders');
  }

  async getItems(params: Record<string, unknown> = {}): Promise<JellyfinItemsResponse> {
    return this.queryItems(params);
  }

  /** Documented catalog endpoint; callers cannot replace the scoped user identity. */
  async queryItems(params: Record<string, unknown> = {}): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>('/Items', {
      ...Object.fromEntries(Object.entries(params).filter(([key]) => key.toLowerCase() !== 'userid')),
      UserId: this.requireUserId(),
    });
  }

  /**
   * Every episode of a series (across seasons) with the caller's watch state.
   * ParentIndexNumber = season, IndexNumber = episode — the keys we match on
   * (episodes rarely carry provider ids). UserData carries Played / progress.
   */
  /**
   * Episodes for a series, optionally scoped to one season.
   *
   * Season pages must pass `seasonId`; without it Jellyfin returns every
   * episode in the series, which made a season page list the whole show.
   * Images stay enabled because episode rows render 16:9 stills.
   */
  async getSeriesEpisodes(seriesId: string, seasonId?: string, page?: { startIndex: number; limit: number }): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>(`/Shows/${seriesId}/Episodes`, {
      userId: this.requireUserId(),
      Fields: CATALOG_LIST_FIELDS,
      EnableUserData: true,
      EnableImages: true,
      EnableImageTypes: 'Primary,Thumb',
      ...(seasonId ? { SeasonId: seasonId } : {}),
      ...(page ? { StartIndex: page.startIndex, Limit: page.limit, EnableTotalRecordCount: true } : {}),
    });
  }

  /**
   * Mark an item played for the scoped user. Uses POST /UserPlayedItems/{id}
   * (the legacy /Users/{userId}/PlayedItems route is obsolete since JF 10.9 and
   * can 200 without persisting). userId is passed explicitly because Helprr
   * authenticates with the admin token but acts on the member's account.
   * Marking a Series cascades to its episodes server-side.
   * Without `playedAt`, Jellyfin keeps the date of an earlier, unfinished play.
   */
  async markPlayed(itemId: string, playedAt?: Date): Promise<JellyfinUserData> {
    const res = await this.client.post<JellyfinUserData>(`/UserPlayedItems/${itemId}`, null, {
      params: { userId: this.requireUserId(), ...(playedAt && { datePlayed: playedAt.toISOString() }) },
    });
    return res.data;
  }

  async markUnplayed(itemId: string): Promise<JellyfinUserData> {
    const res = await this.client.delete<JellyfinUserData>(`/UserPlayedItems/${itemId}`, {
      params: { userId: this.requireUserId() },
    });
    return res.data;
  }

  async getRecentlyAdded(params: { limit?: number; parentId?: string } = {}): Promise<JellyfinItem[]> {
    return this.get<JellyfinItem[]>('/Items/Latest', {
      userId: this.requireUserId(),
      Limit: params.limit ?? 15,
      ...(params.parentId && { ParentId: params.parentId }),
      Fields: CATALOG_LIST_FIELDS,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      EnableUserData: true,
    });
  }

  async getResumeItems(params: { limit?: number; extraFields?: string } = {}): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>(`/UserItems/Resume`, {
      UserId: this.requireUserId(),
      Limit: params.limit ?? 10,
      Fields: params.extraFields ? `Overview,ImageTags,${params.extraFields}` : 'Overview,ImageTags',
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      EnableUserData: true,
      MediaTypes: 'Video',
    });
  }

  async getUpcoming(limit = 24): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>('/Shows/Upcoming', {
      UserId: this.requireUserId(),
      Limit: limit,
      Fields: CATALOG_LIST_FIELDS,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      EnableUserData: true,
    });
  }

  async getMovieRecommendations(): Promise<Array<{ BaselineItemName?: string; RecommendationType?: string; Items?: JellyfinItem[] }>> {
    return this.get(`/Movies/Recommendations`, {
      userId: this.requireUserId(),
      categoryLimit: 6,
      itemLimit: 16,
      Fields: CATALOG_LIST_FIELDS,
    });
  }

  async getLocalTrailers(itemId: string): Promise<JellyfinItem[]> {
    return this.get<JellyfinItem[]>(`/Items/${itemId}/LocalTrailers`, { userId: this.requireUserId() });
  }

  async getLiveTvRecordings(limit = 40): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>('/LiveTv/Recordings', {
      UserId: this.requireUserId(),
      IsInProgress: false,
      Limit: limit,
      Fields: CATALOG_LIST_FIELDS,
      EnableUserData: true,
    });
  }

  async getSessions(): Promise<JellyfinSession[]> {
    return this.get<JellyfinSession[]>('/Sessions');
  }

  async getActiveSessions(): Promise<JellyfinSession[]> {
    const sessions = await this.getSessions();
    return sessions.filter((s) => s.NowPlayingItem);
  }

  async getItemCounts(): Promise<JellyfinItemCounts> {
    return this.get<JellyfinItemCounts>('/Items/Counts', { UserId: this.requireUserId() });
  }

  async search(term: string): Promise<JellyfinSearchResult> {
    return this.get<JellyfinSearchResult>('/Search/Hints', {
      searchTerm: term,
      Limit: 20,
      UserId: this.requireUserId(),
    });
  }

  async getActivityLog(params: { startIndex?: number; limit?: number; minDate?: string; hasUserId?: boolean } = {}): Promise<JellyfinActivityResponse> {
    return this.get<JellyfinActivityResponse>('/System/ActivityLog/Entries', {
      StartIndex: params.startIndex ?? 0,
      Limit: params.limit ?? 50,
      ...(params.minDate && { MinDate: params.minDate }),
      ...(params.hasUserId !== undefined && { hasUserId: params.hasUserId }),
    });
  }

  /** Registered devices (admin endpoint). Returns the full device registry. */
  async getDevices(): Promise<JellyfinDevice[]> {
    const data = await this.get<JellyfinDevicesResponse>('/Devices');
    const items = Array.isArray(data.Items) ? data.Items : [];
    // Jellyfin returns one entry per (device, user) pair, so a device shared by
    // two accounts appears twice with the same Id. DELETE /Devices acts on the
    // Id, so collapse to one entry per device, keeping the most recent activity.
    // A missing/invalid DateLastActivity sorts oldest: Date.parse('') is NaN and every
    // NaN comparison is false, so without this a real timestamp would lose to (and be
    // discarded in favour of) a dateless entry seen earlier for the same Id.
    const activityMs = (d: JellyfinDevice) => {
      const t = Date.parse(d.DateLastActivity ?? '');
      return Number.isNaN(t) ? -Infinity : t;
    };
    const byId = new Map<string, JellyfinDevice>();
    for (const item of items) {
      const prev = byId.get(item.Id);
      if (!prev || activityMs(item) > activityMs(prev)) {
        byId.set(item.Id, item);
      }
    }
    return [...byId.values()];
  }

  async deleteDevice(deviceId: string): Promise<void> {
    await this.client.delete('/Devices', { params: { id: deviceId } });
  }

  // --- Native API: Users & Tasks ---

  async getUsers(): Promise<JellyfinUser[]> {
    return this.get<JellyfinUser[]>('/Users');
  }

  async getUser(userId: string): Promise<JellyfinUser> {
    return this.get<JellyfinUser>(`/Users/${encodeURIComponent(userId)}`);
  }

  async getAuthKeys(): Promise<JellyfinAuthKey[]> {
    const data = await this.get<{ Items?: JellyfinAuthKey[] } | JellyfinAuthKey[]>('/Auth/Keys');
    if (Array.isArray(data)) return data;
    return Array.isArray(data.Items) ? data.Items : [];
  }

  /**
   * Some Jellyfin API-key flows reject /Users/Me with 400.
   * In that case, fall back to resolving the key owner through /Auth/Keys + /Users.
   */
  async resolveCurrentUser(tokenToMatch: string): Promise<JellyfinUser | null> {
    let users: JellyfinUser[] | null = null;

    try {
      return await this.getCurrentUser();
    } catch (error) {
      if (!this.canFallbackUserResolution(error)) throw error;
    }

    try {
      users = await this.getUsers();
    } catch (error) {
      if (!this.canFallbackUserResolution(error)) throw error;
    }

    try {
      const keys = await this.getAuthKeys();
      const matchingKey = keys.find((key) => key.AccessToken === tokenToMatch && typeof key.UserId === 'string');
      if (matchingKey?.UserId && users) {
        const resolved = users.find((user) => user.Id === matchingKey.UserId);
        if (resolved) return resolved;
      }
    } catch (error) {
      if (!this.canFallbackUserResolution(error)) throw error;
    }

    if (users) {
      return this.pickPreferredUser(users);
    }

    return null;
  }

  async hasAdminAccess(): Promise<boolean> {
    try {
      await this.getScheduledTasks();
      return true;
    } catch (error) {
      if (this.isUnauthorizedError(error) || this.isForbiddenError(error)) {
        return false;
      }
      throw error;
    }
  }

  async getScheduledTasks(): Promise<JellyfinScheduledTask[]> {
    return this.get<JellyfinScheduledTask[]>('/ScheduledTasks');
  }

  async startScheduledTask(taskId: string): Promise<void> {
    await this.client.post(`/ScheduledTasks/Running/${taskId}`);
  }

  async stopScheduledTask(taskId: string): Promise<void> {
    await this.client.delete(`/ScheduledTasks/Running/${taskId}`);
  }

  async restartServer(): Promise<void> {
    await this.client.post('/System/Restart');
  }

  async shutdownServer(): Promise<void> {
    await this.client.post('/System/Shutdown');
  }

  async scanAllLibraries(): Promise<void> {
    await this.client.post('/Library/Refresh');
  }

  async refreshItem(itemId: string, options: {
    recursive?: boolean;
    metadataRefreshMode?: 'Default' | 'FullRefresh';
    imageRefreshMode?: 'Default' | 'FullRefresh';
    replaceAllMetadata?: boolean;
  } = {}): Promise<void> {
    await this.client.post(`/Items/${encodeURIComponent(itemId)}/Refresh`, null, {
      params: {
        recursive: options.recursive ?? true,
        metadataRefreshMode: options.metadataRefreshMode ?? 'Default',
        imageRefreshMode: options.imageRefreshMode ?? 'Default',
        replaceAllMetadata: options.replaceAllMetadata ?? false,
      },
    });
  }

  async addVirtualFolder(name: string, collectionType: string, libraryOptions: Record<string, unknown>): Promise<void> {
    await this.client.post('/Library/VirtualFolders', { LibraryOptions: libraryOptions }, {
      params: { name, collectionType, refreshLibrary: false },
    });
  }

  // --- Playback Reporting Plugin methods ---
  // All under /user_usage_stats/ — returns null if plugin not installed (404)
  // Param conventions from HAR:
  //   stamp: Date.now() (ms cache-buster)
  //   timezoneOffset: positive UTC offset (e.g. 5.5 for UTC+5:30)
  //   endDate: YYYY-MM-DD
  //   filter: comma-separated type names e.g. "Movie,Episode,Audio" (REQUIRED for data)
  //   days: integer lookback

  /** UTC offset as positive number (e.g. 5.5 for UTC+5:30). Server TZ based. */
  private getTzOffset(): number {
    return getTimeZoneOffsetMinutes(new Date(), getAppTimeZone()) / 60;
  }

  private todayStr(): string {
    return getLocalDateKey(new Date(), getAppTimeZone());
  }

  // --- user_activity: no timezoneOffset per HAR ---
  async getPlaybackUserActivity(days: number, endDate?: string): Promise<PlaybackUserActivity[] | null> {
    try {
      return await this.get<PlaybackUserActivity[]>('/user_usage_stats/user_activity', {
        days,
        endDate: endDate || this.todayStr(),
        stamp: Date.now(),
      });
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  // --- GetItems: filter is REQUIRED or returns [] ---
  async getPlaybackHistory(
    userId: string,
    date: string,
    filter: string
  ): Promise<PlaybackActivityItem[] | null> {
    try {
      return await this.get<PlaybackActivityItem[]>(`/user_usage_stats/${userId}/${date}/GetItems`, {
        filter,
      });
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  // --- PlayActivity: returns [{user_id, user_name, user_usage: {date: val}}] ---
  async getPlayActivity(
    days: number,
    endDate: string,
    filter: string,
    dataType: string = 'count'
  ): Promise<Array<{ user_id: string; user_name: string; user_usage: Record<string, number> }> | null> {
    try {
      return await this.get('/user_usage_stats/PlayActivity', {
        days,
        endDate,
        filter,
        dataType,
        stamp: Date.now(),
        timezoneOffset: this.getTzOffset(),
      });
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  // --- HourlyReport: returns {"dayIdx-hour": minutes} ---
  async getHourlyReport(
    days: number,
    endDate: string,
    filter: string
  ): Promise<Record<string, number> | null> {
    try {
      return await this.get<Record<string, number>>('/user_usage_stats/HourlyReport', {
        days,
        endDate,
        filter,
        stamp: Date.now(),
        timezoneOffset: this.getTzOffset(),
      });
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  async getBreakdownReport(
    type: string,
    days: number,
    endDate: string
  ): Promise<PlaybackBreakdownEntry[] | null> {
    try {
      return await this.get<PlaybackBreakdownEntry[]>(`/user_usage_stats/${type}/BreakdownReport`, {
        days,
        endDate,
        stamp: Date.now(),
        timezoneOffset: this.getTzOffset(),
      });
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  async getTvShowsReport(
    days: number,
    endDate: string
  ): Promise<PlaybackBreakdownEntry[] | null> {
    try {
      return await this.get<PlaybackBreakdownEntry[]>('/user_usage_stats/GetTvShowsReport', {
        days,
        endDate,
        stamp: Date.now(),
        timezoneOffset: this.getTzOffset(),
      });
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  async getMoviesReport(
    days: number,
    endDate: string
  ): Promise<PlaybackBreakdownEntry[] | null> {
    try {
      return await this.get<PlaybackBreakdownEntry[]>('/user_usage_stats/MoviesReport', {
        days,
        endDate,
        stamp: Date.now(),
        timezoneOffset: this.getTzOffset(),
      });
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  async getTypeFilterList(): Promise<string[] | null> {
    try {
      return await this.get<string[]>('/user_usage_stats/type_filter_list');
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  async getUserList(): Promise<Array<{ name: string; id: string }> | null> {
    try {
      return await this.get<Array<{ name: string; id: string }>>('/user_usage_stats/user_list', {
        stamp: Date.now(),
      });
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  /** Runs a raw SQL query against the plugin's PlaybackActivity table. */
  async submitCustomQuery(sql: string): Promise<{ columns: string[]; results: string[][] } | null> {
    try {
      const response = await this.client.post('/user_usage_stats/submit_custom_query', {
        CustomQueryString: sql,
      });
      const data = response.data as { columns?: unknown; colums?: unknown; results?: unknown } | null;
      const columns = data?.columns ?? data?.colums;
      const results = data?.results;

      if (!Array.isArray(columns) || !Array.isArray(results)) {
        throw new Error('Unexpected submit_custom_query response format');
      }

      const normalizedColumns = columns.map((column) => String(column ?? ''));
      const normalizedResults = results.map((row) => {
        if (!Array.isArray(row)) {
          throw new Error('Unexpected submit_custom_query row format');
        }
        return row.map((cell) => {
          if (cell == null) return '';
          if (typeof cell === 'string') return cell;
          if (typeof cell === 'number' || typeof cell === 'boolean' || typeof cell === 'bigint') {
            return String(cell);
          }
          return JSON.stringify(cell);
        });
      });

      return {
        columns: normalizedColumns,
        results: normalizedResults,
      };
    } catch (error) {
      if (this.isPluginMissingError(error)) return null;
      throw error;
    }
  }

  /**
   * Guard, not a fallback. Silently signing a playback call with the admin key
   * is precisely the bug this exists to prevent, so an unset playback token is
   * an error rather than a degraded path.
   */
  private requirePlaybackToken(): string {
    if (!this.playbackToken) {
      throw new ConfigurationError('Jellyfin playback requires the member\'s own access token.');
    }
    return this.playbackToken;
  }

  private playbackHeaders(deviceId: string, deviceName = 'Helprr'): Record<string, string> {
    const token = this.requirePlaybackToken();
    return {
      Authorization: `MediaBrowser Token="${token}", Client="${CLIENT_NAME}", Device="${deviceName}", DeviceId="${deviceId}", Version="${CLIENT_VERSION}"`,
    };
  }

  async getItem(itemId: string, fields: string = CATALOG_ITEM_FIELDS): Promise<JellyfinItem> {
    return this.get<JellyfinItem>(`/Items/${itemId}`, {
      userId: this.requireUserId(),
      Fields: fields,
    });
  }

  async getCatalogItems(params: Record<string, unknown> = {}): Promise<JellyfinItemsResponse> {
    return this.queryItems({
      Fields: CATALOG_LIST_FIELDS,
      EnableImageTypes: 'Primary,Backdrop,Thumb,Logo,Banner',
      ...params,
    });
  }

  /**
   * `/Shows/NextUp`, which takes two different narrowing parameters.
   *
   * `ParentId` filters by *library*; `SeriesId` is the only way to ask for one
   * show's next episode. Sending a series id as ParentId — which is what this
   * did — reliably returns nothing: NextUp's entries are episodes, whose
   * ParentId is their season, so no row can ever match a series id. Every
   * per-series caller therefore got an empty list, which is why a series detail
   * page had no Next Up rail and a half-watched show never offered Resume.
   */
  async getNextUp(
    params: { limit?: number; parentId?: string; seriesId?: string } = {},
  ): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>('/Shows/NextUp', {
      UserId: this.requireUserId(),
      Limit: params.limit ?? 20,
      Fields: CATALOG_LIST_FIELDS,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      ...(params.parentId ? { ParentId: params.parentId } : {}),
      ...(params.seriesId ? { SeriesId: params.seriesId } : {}),
    });
  }

  async getSeasons(seriesId: string): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>(`/Shows/${seriesId}/Seasons`, {
      userId: this.requireUserId(),
      Fields: CATALOG_LIST_FIELDS,
      EnableUserData: true,
      EnableImages: true,
    });
  }

  async getSimilarItems(itemId: string, limit = 16): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>(`/Items/${itemId}/Similar`, {
      userId: this.requireUserId(),
      Limit: limit,
      Fields: CATALOG_LIST_FIELDS,
    });
  }

  async getSpecialFeatures(itemId: string): Promise<JellyfinItem[]> {
    return this.get<JellyfinItem[]>(`/Items/${itemId}/SpecialFeatures`, { userId: this.requireUserId() });
  }

  async getInstantMix(itemId: string, limit = 50): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>(`/Items/${itemId}/InstantMix`, {
      UserId: this.requireUserId(),
      Limit: limit,
      Fields: CATALOG_LIST_FIELDS,
    });
  }

  async getThemeMedia(itemId: string): Promise<{
    ThemeSongsResult?: JellyfinItemsResponse;
    ThemeVideosResult?: JellyfinItemsResponse;
    SoundtrackSongsResult?: JellyfinItemsResponse;
  }> {
    return this.get(`/Items/${itemId}/ThemeMedia`, {
      UserId: this.requireUserId(),
      InheritFromParent: true,
    });
  }

  async getMediaSegments(itemId: string): Promise<{ Items?: MediaSegment[] }> {
    return this.get<{ Items?: MediaSegment[] }>(`/MediaSegments/${itemId}`);
  }

  /**
   * Genre / studio / person index for the Watch browse pages. All three are
   * user-scoped on the Jellyfin side, so a restricted account only sees the
   * entities its own libraries contain.
   */
  async getBrowseEntities(
    kind: 'Genres' | 'Studios' | 'Persons',
    params: { parentId?: string; limit?: number; startIndex?: number; searchTerm?: string } = {},
  ): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>(`/${kind}`, {
      userId: this.requireUserId(),
      Limit: params.limit ?? 100,
      StartIndex: params.startIndex ?? 0,
      SortBy: 'SortName',
      SortOrder: 'Ascending',
      Recursive: true,
      EnableImages: true,
      EnableTotalRecordCount: true,
      ...(params.parentId ? { ParentId: params.parentId } : {}),
      ...(params.searchTerm ? { SearchTerm: params.searchTerm } : {}),
    });
  }

  async getLiveTvChannels(params: { limit?: number } = {}): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>('/LiveTv/Channels', {
      UserId: this.requireUserId(),
      AddCurrentProgram: true,
      EnableUserData: true,
      Limit: params.limit ?? 200,
    });
  }

  async getLiveTvPrograms(params: Record<string, unknown> = {}): Promise<JellyfinItemsResponse> {
    return this.get<JellyfinItemsResponse>('/LiveTv/Programs', {
      EnableUserData: true,
      ...Object.fromEntries(Object.entries(params).filter(([key]) => key.toLowerCase() !== 'userid')),
      UserId: this.requireUserId(),
    });
  }

  async getLyrics(itemId: string): Promise<unknown> {
    return this.get(`/Audio/${itemId}/Lyrics`);
  }

  async getItemFilters(parentId?: string): Promise<{
    Genres?: string[];
    Tags?: string[];
    OfficialRatings?: string[];
    Years?: number[];
  }> {
    return this.get('/Items/Filters', {
      UserId: this.requireUserId(),
      ...(parentId ? { ParentId: parentId } : {}),
    });
  }

  async setFavorite(itemId: string, favorite: boolean): Promise<JellyfinUserData> {
    if (favorite) {
      const res = await this.client.post<JellyfinUserData>(`/UserFavoriteItems/${itemId}`, null, {
        params: { userId: this.requireUserId() },
      });
      return res.data;
    }
    const res = await this.client.delete<JellyfinUserData>(`/UserFavoriteItems/${itemId}`, {
      params: { userId: this.requireUserId() },
    });
    return res.data;
  }

  async getPlaybackInfo(request: PlaybackInfoRequest, timeout?: number): Promise<PlaybackInfoResponse> {
    const params: Record<string, unknown> = {
      userId: this.requireUserId(),
      startTimeTicks: request.startTimeTicks ?? 0,
      isPlayback: request.isPlayback ?? true,
      autoOpenLiveStream: true,
      maxStreamingBitrate: request.maxStreamingBitrate,
    };
    if (request.audioStreamIndex != null) params.audioStreamIndex = request.audioStreamIndex;
    if (request.subtitleStreamIndex != null) params.subtitleStreamIndex = request.subtitleStreamIndex;
    if (request.mediaSourceId) params.mediaSourceId = request.mediaSourceId;
    if (request.liveStreamId) params.liveStreamId = request.liveStreamId;
    if (request.enableDirectPlay != null) params.enableDirectPlay = request.enableDirectPlay;
    if (request.enableDirectStream != null) params.enableDirectStream = request.enableDirectStream;
    if (request.allowVideoStreamCopy != null) params.allowVideoStreamCopy = request.allowVideoStreamCopy;
    if (request.allowAudioStreamCopy != null) params.allowAudioStreamCopy = request.allowAudioStreamCopy;

    const body = {
      DeviceProfile: request.deviceProfile,
      UserId: this.requireUserId(),
      StartTimeTicks: request.startTimeTicks ?? 0,
      IsPlayback: request.isPlayback ?? true,
      AutoOpenLiveStream: true,
      MaxStreamingBitrate: request.maxStreamingBitrate,
      AudioStreamIndex: request.audioStreamIndex,
      SubtitleStreamIndex: request.subtitleStreamIndex,
      MediaSourceId: request.mediaSourceId,
      LiveStreamId: request.liveStreamId,
      EnableDirectPlay: request.enableDirectPlay,
      EnableDirectStream: request.enableDirectStream,
      AllowVideoStreamCopy: request.allowVideoStreamCopy,
      AllowAudioStreamCopy: request.allowAudioStreamCopy,
      AlwaysBurnInSubtitleWhenTranscoding: request.alwaysBurnInSubtitleWhenTranscoding ?? false,
    };

    const res = await this.client.post<PlaybackInfoResponse>(
      `/Items/${request.itemId}/PlaybackInfo`,
      body,
      {
        params,
        headers: this.playbackHeaders(request.deviceId, request.deviceName),
        ...(timeout ? { timeout } : {}),
      },
    );
    return res.data;
  }

  /**
   * Report playback state on the member's own token.
   *
   * /Sessions/Playing* drives Jellyfin's Now Playing / Active Devices view, and
   * Jellyfin saves the resume position from every progress and stop report, as
   * it does for its own clients: the latest report wins, with Jellyfin's resume
   * and played thresholds applied. Each event takes a *different* model and
   * Jellyfin 400s the whole payload on any undeclared property, so each branch
   * sends only what its schema allows. `PlaybackRate` and `MaxStreamingBitrate`
   * have no Jellyfin equivalent and are dropped; shuffle travels as
   * `PlaybackOrder` ('Default' | 'Shuffle'), not `ShuffleMode`.
   */
  async reportPlayback(payload: PlaybackProgressPayload): Promise<void> {
    const headers = this.playbackHeaders(payload.deviceId, payload.deviceName);
    const positionTicks = Math.round(payload.positionTicks ?? 0);

    // PlaybackStopInfo is much narrower than the start/progress models.
    if (payload.event === 'stopped') {
      await this.client.post('/Sessions/Playing/Stopped', {
        ItemId: payload.itemId,
        MediaSourceId: payload.mediaSourceId,
        PlaySessionId: payload.playSessionId,
        PositionTicks: positionTicks,
        LiveStreamId: payload.liveStreamId,
        Failed: false,
      }, { headers });
      return;
    }

    await this.client.post(
      payload.event === 'playing' ? '/Sessions/Playing' : '/Sessions/Playing/Progress',
      {
        ItemId: payload.itemId,
        MediaSourceId: payload.mediaSourceId,
        PlaySessionId: payload.playSessionId,
        PositionTicks: positionTicks,
        IsPaused: payload.isPaused ?? false,
        IsMuted: payload.isMuted ?? false,
        VolumeLevel: payload.volumeLevel ?? 100,
        PlayMethod: payload.playMethod,
        AudioStreamIndex: payload.audioStreamIndex,
        SubtitleStreamIndex: payload.subtitleStreamIndex,
        LiveStreamId: payload.liveStreamId,
        RepeatMode: payload.repeatMode ?? 'RepeatNone',
        PlaybackOrder: payload.shuffleMode === 'Shuffle' ? 'Shuffle' : 'Default',
        CanSeek: payload.canSeek ?? true,
        PlaybackStartTimeTicks: payload.playbackStartTimeTicks,
      },
      { headers },
    );
  }

  /**
   * Release a transcode. Jellyfin exposes this as DELETE /Videos/ActiveEncodings
   * with deviceId and playSessionId both required — a POST to
   * /Videos/ActiveEncodings/Stop returns 405 and leaves ffmpeg running.
   */
  async stopActiveEncodings(playSessionId: string, deviceId: string, deviceName?: string): Promise<void> {
    await this.client.delete('/Videos/ActiveEncodings', {
      params: { deviceId, playSessionId },
      headers: this.playbackHeaders(deviceId, deviceName),
    });
  }

  /**
   * Let go of a live stream one PlaybackInfo call opened. Jellyfin counts who is
   * using a channel's stream and frees the tuner at zero, so call this once for
   * an opening that no Stopped report will name.
   */
  async closeLiveStream(liveStreamId: string, deviceId: string, deviceName?: string): Promise<void> {
    await this.client.post('/LiveStreams/Close', null, {
      params: { liveStreamId },
      headers: this.playbackHeaders(deviceId, deviceName),
    });
  }

  tokenHeader(): Record<string, string> {
    return {
      Authorization: `MediaBrowser Token="${this.token}", Client="${CLIENT_NAME}", Device="${DEVICE_NAME}", DeviceId="${DEVICE_ID}", Version="${CLIENT_VERSION}"`,
    };
  }
}
