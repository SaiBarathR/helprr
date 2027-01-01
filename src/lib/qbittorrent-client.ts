import axios, { AxiosInstance } from 'axios';
import { keepAliveHttpAgent, keepAliveHttpsAgent } from '@/lib/http-agents';
import { refuseRedirectToAnotherHost } from '@/lib/redirect-guard';
import { NotServiceApiError } from '@/lib/service-response';
import { QUEUE_SEEDING_KEYS, pickQueueSeeding, type QueueSeedingPatch, type QueueSeedingPreferences } from '@/lib/qbittorrent-queue-seeding';
import { normalizeTransferInfo } from '@/lib/qbittorrent-summary';
import { sha256Hex, stableStringify } from '@/lib/cache/keys';
import type { QBittorrentTorrentInfo, QBittorrentTransferInfo } from '@/types';

/** qBittorrent turned the Web UI username or password down ("Fails.", or a 401 in newer versions). */
export class QBittorrentLoginError extends Error {}

const WRONG_LOGIN = 'qBittorrent authentication failed: wrong username or password';

export interface TorrentFile {
  index: number;
  name: string;
  size: number;
  progress: number;
  priority: number;
  is_seed: boolean;
  availability: number;
}

export interface TorrentTracker {
  url: string;
  status: number;
  tier: number;
  num_peers: number;
  num_seeds: number;
  num_leeches: number;
  num_downloaded: number;
  msg: string;
}

/** A peer as sync/torrentPeers sends it; a delta sends only the fields that changed. */
export interface TorrentPeer {
  ip: string;
  port: number;
  client: string;
  peer_id_client: string;
  /** BT, μTP or Web. */
  connection: string;
  /** Only while qBittorrent resolves peer countries (`show_flags`). */
  country?: string;
  country_code?: string;
  flags: string;
  flags_desc: string;
  progress: number;
  relevance: number;
  dl_speed: number;
  up_speed: number;
  downloaded: number;
  uploaded: number;
  files: string;
}

/** sync/torrentPeers: peers keyed by `ip:port` (`[ipv6]:port`). */
export interface TorrentPeersSync {
  rid: number;
  full_update?: boolean;
  show_flags?: boolean;
  peers?: Record<string, Partial<TorrentPeer>>;
  peers_removed?: string[];
}

export interface QBittorrentCategory {
  name: string;
  /** Empty: qBittorrent's default save path plus the name (in subcategory mode, the parent's folder plus the last part). */
  savePath: string;
  /** qBittorrent 5: its own incomplete-downloads folder, false for none, absent or null for the global setting. */
  download_path?: string | false | null;
  /** Share limits for its torrents, -2 where it sets none; qBittorrent 5.2 and newer. */
  ratio_limit?: number;
  seeding_time_limit?: number;
  inactive_seeding_time_limit?: number;
}

/** qBittorrent's settings for where torrents save (getSavePathPreferences). */
export interface SavePathPreferences {
  /** "Use subcategories": "a/b" is then a child of "a". */
  subcategories: boolean;
  /** "Default Torrent Management Mode" is Automatic. */
  autoTmmByDefault: boolean | null;
  /** "Use Category paths in Manual Mode". */
  categoryPathsInManualMode: boolean | null;
  /** "When Category Save Path changed" is Relocate (else: switch to manual). */
  relocateOnCategoryPathChange: boolean | null;
}

export type QueueMove = 'topPrio' | 'increasePrio' | 'decreasePrio' | 'bottomPrio';

export type ContentLayout = 'Original' | 'Subfolder' | 'NoSubfolder';

/** The torrents/add options beyond category, save path and start/stop; each is sent only when set. */
export interface AddTorrentOptions {
  tags?: string[];
  /** The torrent's name in qBittorrent; the files keep theirs. */
  rename?: string;
  sequentialDownload?: boolean;
  firstLastPiecePrio?: boolean;
  autoTMM?: boolean;
  contentLayout?: ContentLayout;
  skipChecking?: boolean;
  addToTopOfQueue?: boolean;
  /** Bytes per second. */
  dlLimit?: number;
  upLimit?: number;
}

// qBittorrent's own field names (checked against 5.1.4); booleans go as "true"/"false".
function appendAddOptions(append: (key: string, value: string) => void, options: AddTorrentOptions): void {
  if (options.tags?.length) append('tags', options.tags.join(','));
  if (options.rename) append('rename', options.rename);
  if (options.sequentialDownload !== undefined) append('sequentialDownload', String(options.sequentialDownload));
  if (options.firstLastPiecePrio !== undefined) append('firstLastPiecePrio', String(options.firstLastPiecePrio));
  if (options.autoTMM !== undefined) append('autoTMM', String(options.autoTMM));
  if (options.contentLayout) append('contentLayout', options.contentLayout);
  if (options.skipChecking !== undefined) {
    // qBittorrent 5.3 renamed the param to "seedMode"; send both, unknown params are ignored.
    append('skip_checking', String(options.skipChecking));
    append('seedMode', String(options.skipChecking));
  }
  if (options.addToTopOfQueue !== undefined) append('addToTopOfQueue', String(options.addToTopOfQueue));
  if (options.dlLimit) append('dlLimit', String(options.dlLimit));
  if (options.upLimit) append('upLimit', String(options.upLimit));
}

/** qBittorrent's regular and alternative-mode speed limits, in bytes per second (0 = unlimited). */
export const SPEED_LIMIT_PREFERENCES = ['dl_limit', 'up_limit', 'alt_dl_limit', 'alt_up_limit'] as const;
export type SpeedLimitPreference = (typeof SPEED_LIMIT_PREFERENCES)[number];
export type SpeedLimits = Record<SpeedLimitPreference, number>;

interface TorrentProperties {
  save_path: string;
  creation_date: number;
  piece_size: number;
  comment: string;
  total_wasted: number;
  total_uploaded: number;
  total_downloaded: number;
  up_limit: number;
  dl_limit: number;
  time_elapsed: number;
  seeding_time: number;
  nb_connections: number;
  share_ratio: number;
  addition_date: number;
  completion_date: number;
  created_by: string;
  dl_speed_avg: number;
  dl_speed: number;
  eta: number;
  last_seen: number;
  peers: number;
  peers_total: number;
  pieces_have: number;
  pieces_num: number;
  reannounce: number;
  seeds: number;
  seeds_total: number;
  total_size: number;
  up_speed_avg: number;
  up_speed: number;
}

/**
 * The session from a response's Set-Cookie, as the Cookie header to send back, or null
 * without one. The cookie is "SID" up to qBittorrent 5.1 and "QBT_SID_<port>" in newer
 * versions, which accept only that name.
 */
function sessionCookie(setCookieHeader: string[] | undefined): string | null {
  for (const cookie of setCookieHeader ?? []) {
    const session = /^(?:QBT_SID_\d+|SID)=[^;]+/.exec(cookie);
    if (session) return session[0];
  }
  return null;
}

export class QBittorrentClient {
  private client: AxiosInstance;
  private baseUrl: string;
  private username: string;
  private password: string;
  private cookie: string | null = null;
  /** When qBittorrent last took the username and password; later reads only use the session. */
  signedInAt = 0;
  private authPromise: Promise<void> | null = null;
  private torrentControlMode: 'unknown' | 'startStop' | 'pauseResume' = 'unknown';
  /** One per connection setting, hashed so the password isn't in it (src/lib/qbittorrent-sync.ts). */
  readonly connectionKey: string;
  /**
   * The ServiceConnection this client is for (unset for a connection being
   * tested). Helprr can have several qBittorrents: what is kept per instance
   * (sync state, cache version) is kept under this id.
   */
  readonly instanceId: string | undefined;

  constructor(url: string, password: string, username: string = 'admin', customHeaders?: Record<string, string>, instanceId?: string) {
    this.instanceId = instanceId;
    this.baseUrl = url.replace(/\/+$/, '');
    this.username = username;
    this.password = password;
    this.connectionKey = sha256Hex(stableStringify([this.baseUrl, username, password, customHeaders ?? null]));

    this.client = axios.create({
      baseURL: this.baseUrl,
      headers: {
        ...customHeaders,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      timeout: 30_000,
      // Keep-alive socket pooling — orthogonal to the cookie auth flow below,
      // which sets headers/cookies per request regardless of the underlying socket.
      httpAgent: keepAliveHttpAgent,
      httpsAgent: keepAliveHttpsAgent,
      beforeRedirect: refuseRedirectToAnotherHost,
    });
    // qBittorrent can open a new session without a sign-in: with "bypass
    // authentication" for localhost or listed subnets it answers a stale cookie
    // (after a restart) with a fresh one and no 403. Keep the session it hands
    // back, or every request starts another one, and sync/maindata, whose rid
    // belongs to one session, would answer each read in full.
    this.client.interceptors.response.use((response) => {
      if (response.config.url !== '/api/v2/auth/login') {
        const session = sessionCookie(response.headers['set-cookie']);
        if (session) this.cookie = session;
      }
      return response;
    });
  }

  private async ensureAuthenticated(): Promise<void> {
    if (this.cookie) return;

    if (this.authPromise) {
      await this.authPromise;
      return;
    }

    this.authPromise = this.login();
    try {
      await this.authPromise;
    } finally {
      this.authPromise = null;
    }
  }

  private async login(): Promise<void> {
    const params = new URLSearchParams();
    params.append('username', this.username);
    params.append('password', this.password);

    const response = await this.client.post('/api/v2/auth/login', params.toString(), {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    }).catch((error: unknown) => {
      if (axios.isAxiosError(error) && error.response?.status === 401) throw new QBittorrentLoginError(WRONG_LOGIN);
      throw error;
    });

    const session = sessionCookie(response.headers['set-cookie']);
    if (session) {
      this.cookie = session;
      this.signedInAt = Date.now();
    }

    if (!this.cookie) {
      // "Fails." is qBittorrent refusing the username or password. Anything else with no
      // session is not qBittorrent's sign-in (a sign-in page, the wrong port).
      const body = typeof response.data === 'string' ? response.data.trim() : '';
      if (body === 'Fails.') throw new QBittorrentLoginError(WRONG_LOGIN);
      // Newer versions answer a sign-in with an empty 204 instead of "Ok.".
      if (body === 'Ok.' || response.status === 204) throw new Error('qBittorrent authentication failed: no session cookie received');
      throw new NotServiceApiError();
    }
  }

  private async get<T>(
    endpoint: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
    raw?: { responseType: 'arraybuffer'; maxContentLength: number },
  ): Promise<T> {
    signal?.throwIfAborted();
    await this.ensureAuthenticated();
    const sent = this.cookie;
    try {
      const response = await this.client.get<T>(endpoint, {
        params,
        signal,
        ...raw,
        headers: { Cookie: sent! },
      });
      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 403) {
        // Only the session this request used: another may already have signed in again.
        if (this.cookie === sent) this.cookie = null;
        await this.ensureAuthenticated();
        const response = await this.client.get<T>(endpoint, {
          params,
        signal,
          ...raw,
          headers: { Cookie: this.cookie! },
        });
        return response.data;
      }
      throw error;
    }
  }

  private async post<T>(endpoint: string, data?: string): Promise<T> {
    await this.ensureAuthenticated();
    const sent = this.cookie;
    try {
      const response = await this.client.post<T>(endpoint, data, {
        headers: {
          Cookie: sent!,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      });
      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 403) {
        // Only the session this request used: another may already have signed in again.
        if (this.cookie === sent) this.cookie = null;
        await this.ensureAuthenticated();
        const response = await this.client.post<T>(endpoint, data, {
          headers: {
            Cookie: this.cookie!,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        });
        return response.data;
      }
      throw error;
    }
  }

  private async postMultipart<T>(endpoint: string, formData: FormData): Promise<T> {
    await this.ensureAuthenticated();
    const response = await this.client.post<T>(endpoint, formData, {
      headers: {
        Cookie: this.cookie!,
        'Content-Type': 'multipart/form-data',
      },
    });
    return response.data;
  }

  // Torrents
  async getTorrents(
    filter?: string,
    category?: string,
    sort?: string,
    reverse?: boolean,
    hashes?: string,
    signal?: AbortSignal
  ): Promise<QBittorrentTorrentInfo[]> {
    const params: Record<string, unknown> = {};
    if (filter !== undefined) params.filter = filter;
    if (category !== undefined) params.category = category;
    if (sort !== undefined) params.sort = sort;
    if (reverse !== undefined) params.reverse = reverse;
    if (hashes !== undefined) params.hashes = hashes;
    return this.get<QBittorrentTorrentInfo[]>('/api/v2/torrents/info', params, signal);
  }

  async getTorrentProperties(hash: string, signal?: AbortSignal): Promise<TorrentProperties> {
    return this.get<TorrentProperties>('/api/v2/torrents/properties', { hash }, signal);
  }

  async getTorrentFiles(hash: string, signal?: AbortSignal): Promise<TorrentFile[]> {
    return this.get<TorrentFile[]>('/api/v2/torrents/files', { hash }, signal);
  }

  async getTorrentTrackers(hash: string, signal?: AbortSignal): Promise<TorrentTracker[]> {
    return this.get<TorrentTracker[]>('/api/v2/torrents/trackers', { hash }, signal);
  }

  /**
   * The torrent's .torrent file as qBittorrent would save it (torrents/export,
   * 4.5+), trackers and their passkeys included. qBittorrent answers 404 for a
   * hash it doesn't have and 409 while a magnet has no metadata yet.
   */
  async exportTorrent(hash: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const data = await this.get<ArrayBuffer>('/api/v2/torrents/export', { hash }, signal, {
      responseType: 'arraybuffer',
      maxContentLength: maxBytes,
    });
    return new Uint8Array(data);
  }

  /**
   * One torrent's peers, always in full (rid 0): qBittorrent keeps one sync
   * state per Web UI session for every torrent, and this client is one
   * session for all of Helprr, so a rid could name another torrent's list.
   * Helprr works out the deltas itself (src/lib/cache/qbittorrent-peer-delta.ts).
   */
  async getTorrentPeers(hash: string, signal?: AbortSignal): Promise<TorrentPeersSync> {
    return this.get<TorrentPeersSync>('/api/v2/sync/torrentPeers', { hash, rid: 0 }, signal);
  }

  /**
   * `ip:port` each (`[ipv6]:port`); qBittorrent answers how many it added and
   * how many failed, 'missing' when it doesn't have the torrent (it skips an
   * unknown hash and answers `{}`), null when the answer has no counts.
   */
  async addPeers(hash: string, peers: string[]): Promise<{ added: number; failed: number } | 'missing' | null> {
    const params = new URLSearchParams();
    params.append('hashes', hash);
    params.append('peers', peers.join('|'));
    const result = await this.post<Record<string, { added?: unknown; failed?: unknown }> | string>('/api/v2/torrents/addPeers', params.toString());
    if (!result || typeof result !== 'object') return null;
    const counts = Object.values(result)[0];
    if (!counts) return 'missing';
    return typeof counts.added === 'number' && typeof counts.failed === 'number'
      ? { added: counts.added, failed: counts.failed }
      : null;
  }

  /** Bans `ip:port` peers for every torrent, kept in qBittorrent's banned IP list (by IP) until removed there. */
  async banPeers(peers: string[]): Promise<void> {
    if (peers.length === 0) throw new Error('banPeers needs at least one peer');
    const params = new URLSearchParams();
    params.append('peers', peers.join('|'));
    await this.post('/api/v2/transfer/banPeers', params.toString());
  }

  private isNotFound(error: unknown): boolean {
    return axios.isAxiosError(error) && error.response?.status === 404;
  }

  private async postTorrentControlAction(hashes: string, action: 'start' | 'stop'): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    const body = params.toString();

    const endpoints = action === 'start'
      ? { startStop: '/api/v2/torrents/start', pauseResume: '/api/v2/torrents/resume' }
      : { startStop: '/api/v2/torrents/stop', pauseResume: '/api/v2/torrents/pause' };

    const modesToTry: Array<'startStop' | 'pauseResume'> =
      this.torrentControlMode === 'unknown'
        ? ['startStop', 'pauseResume']
        : this.torrentControlMode === 'startStop'
          ? ['startStop', 'pauseResume']
          : ['pauseResume', 'startStop'];

    for (let i = 0; i < modesToTry.length; i++) {
      const mode = modesToTry[i];
      try {
        await this.post(endpoints[mode], body);
        this.torrentControlMode = mode;
        return;
      } catch (error) {
        const canFallback = i === 0 && this.isNotFound(error);
        if (!canFallback) throw error;
      }
    }
  }

  async pauseTorrent(hashes: string): Promise<void> {
    await this.postTorrentControlAction(hashes, 'stop');
  }

  async resumeTorrent(hashes: string): Promise<void> {
    await this.postTorrentControlAction(hashes, 'start');
  }

  async forceStartTorrent(hashes: string, value: boolean = true): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    params.append('value', String(value));
    await this.post('/api/v2/torrents/setForceStart', params.toString());
  }

  async deleteTorrent(hashes: string, deleteFiles: boolean = false): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    params.append('deleteFiles', String(deleteFiles));
    await this.post('/api/v2/torrents/delete', params.toString());
  }

  async setFilePriority(hash: string, fileIds: number[], priority: 0 | 1 | 6 | 7): Promise<void> {
    const params = new URLSearchParams();
    params.append('hash', hash);
    params.append('id', fileIds.join('|'));
    params.append('priority', String(priority));
    await this.post('/api/v2/torrents/filePrio', params.toString());
  }

  async addMagnet(urls: string, options?: AddTorrentOptions & { category?: string; savepath?: string; paused?: boolean; stopCondition?: 'MetadataReceived' | 'FilesChecked' }): Promise<string> {
    const params = new URLSearchParams();
    params.append('urls', urls);
    if (options?.category) params.append('category', options.category);
    if (options?.savepath) params.append('savepath', options.savepath);
    // Auto-stop after metadata fetch (qBittorrent 4.6+; ignored by older versions).
    if (options?.stopCondition) params.append('stopCondition', options.stopCondition);
    if (options?.paused !== undefined) {
      // qBittorrent 5 renamed the param to "stopped"; send both, unknown params are ignored.
      params.append('paused', String(options.paused));
      params.append('stopped', String(options.paused));
    }
    if (options) appendAddOptions((key, value) => params.append(key, value), options);
    return this.post<string>('/api/v2/torrents/add', params.toString());
  }

  async addTorrentFile(fileBuffer: Uint8Array<ArrayBuffer>, filename: string, options?: AddTorrentOptions & { category?: string; savepath?: string; paused?: boolean }): Promise<void> {
    const formData = new FormData();
    // Pass the view itself, not .buffer — a view over a pooled/offset buffer would
    // otherwise upload the whole backing allocation instead of the file bytes.
    const blob = new Blob([fileBuffer], { type: 'application/x-bittorrent' });
    formData.append('torrents', blob, filename);
    if (options?.category) formData.append('category', options.category);
    if (options?.savepath) formData.append('savepath', options.savepath);
    if (options?.paused !== undefined) {
      // qBittorrent 5 renamed the param to "stopped"; send both, unknown params are ignored.
      formData.append('paused', String(options.paused));
      formData.append('stopped', String(options.paused));
    }
    if (options) appendAddOptions((key, value) => formData.append(key, value), options);
    await this.postMultipart('/api/v2/torrents/add', formData);
  }

  /**
   * The full path of each folder in `dirPath` (qBittorrent 5; hidden ones are
   * left out, and symbolic links are followed). qBittorrent answers 404 when
   * the folder is not there, and an older one 404s the endpoint itself.
   */
  async getDirectoryContent(dirPath: string): Promise<unknown> {
    return this.get<unknown>('/api/v2/app/getDirectoryContent', { dirPath, mode: 'dirs' });
  }

  async getCategories(): Promise<Record<string, QBittorrentCategory>> {
    return this.get('/api/v2/torrents/categories');
  }

  /** An empty save path is qBittorrent's default: <default save path>/<name>. */
  async createCategory(name: string, savePath: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('category', name);
    params.append('savePath', savePath);
    await this.post('/api/v2/torrents/createCategory', params.toString());
  }

  /**
   * qBittorrent 5 resets a category's download path to the global one when
   * editCategory leaves downloadPathEnabled out, so the category's own
   * (`download_path` as categories reports it) is sent back unchanged.
   */
  async editCategory(name: string, savePath: string, downloadPath: QBittorrentCategory['download_path']): Promise<void> {
    const params = new URLSearchParams();
    params.append('category', name);
    params.append('savePath', savePath);
    if (typeof downloadPath === 'string') {
      params.append('downloadPathEnabled', 'true');
      params.append('downloadPath', downloadPath);
    } else if (downloadPath === false) {
      params.append('downloadPathEnabled', 'false');
    }
    await this.post('/api/v2/torrents/editCategory', params.toString());
  }

  /** Its torrents lose the category (their files stay); in subcategory mode its subcategories go too. */
  async removeCategories(names: string[]): Promise<void> {
    if (names.length === 0) throw new Error('removeCategories needs at least one category');
    const params = new URLSearchParams();
    params.append('categories', names.join('\n'));
    await this.post('/api/v2/torrents/removeCategories', params.toString());
  }

  /** qBittorrent's "Use subcategories": "a/b" is then a child of "a". Always on, and no longer sent, from 5.2. */
  async isSubcategoriesEnabled(): Promise<boolean> {
    const preferences = await this.get<{ use_subcategories?: unknown }>('/api/v2/app/preferences');
    return preferences.use_subcategories !== false;
  }

  /**
   * The preferences that decide where a torrent saves, copied out one by one:
   * app/preferences also carries the Web UI and proxy passwords. null where
   * qBittorrent doesn't send one (an older version).
   */
  async getSavePathPreferences(): Promise<SavePathPreferences> {
    const preferences = await this.get<Record<string, unknown>>('/api/v2/app/preferences');
    const flag = (value: unknown) => (typeof value === 'boolean' ? value : null);
    return {
      subcategories: preferences.use_subcategories !== false,
      autoTmmByDefault: flag(preferences.auto_tmm_enabled),
      categoryPathsInManualMode: flag(preferences.use_category_paths_in_manual_mode),
      // qBittorrent's "When Category Save Path changed": true relocates the
      // category's automatically managed torrents, false switches them to manual.
      relocateOnCategoryPathChange: flag(preferences.category_changed_tmm_enabled),
    };
  }

  async getDefaultSavePath(): Promise<string> {
    return this.get<string>('/api/v2/app/defaultSavePath');
  }

  // Per-torrent speed limits
  async setTorrentDownloadLimit(hashes: string, limit: number): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    params.append('limit', String(limit));
    await this.post('/api/v2/torrents/setDownloadLimit', params.toString());
  }

  async setTorrentUploadLimit(hashes: string, limit: number): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    params.append('limit', String(limit));
    await this.post('/api/v2/torrents/setUploadLimit', params.toString());
  }

  // Torrent options
  async toggleSequentialDownload(hashes: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    await this.post('/api/v2/torrents/toggleSequentialDownload', params.toString());
  }

  async toggleFirstLastPiecePrio(hashes: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    await this.post('/api/v2/torrents/toggleFirstLastPiecePrio', params.toString());
  }

  async setCategory(hashes: string, category: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    params.append('category', category);
    await this.post('/api/v2/torrents/setCategory', params.toString());
  }

  /**
   * Newer versions also require what a torrent does at its limits (5.2) and how the
   * limits combine (5.3), so each torrent's own are read and sent back unchanged: one
   * request per distinct pair, and one without them on an older version.
   */
  async setShareLimits(hashes: string, ratioLimit: number, seedingTimeLimit: number, inactiveSeedingTimeLimit: number): Promise<void> {
    const groups = new Map<string, { hashes: string[]; action?: string; mode?: string }>();
    // torrents/info has no "all", which the other calls take for every torrent.
    const only = hashes === 'all' ? undefined : hashes;
    for (const torrent of await this.getTorrents(undefined, undefined, undefined, undefined, only)) {
      const { share_limit_action: action, share_limits_mode: mode } = torrent;
      const key = `${action}|${mode}`;
      const group = groups.get(key) ?? { hashes: [], action, mode };
      group.hashes.push(torrent.hash);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      const params = new URLSearchParams();
      params.append('hashes', group.hashes.join('|'));
      params.append('ratioLimit', String(ratioLimit));
      params.append('seedingTimeLimit', String(seedingTimeLimit));
      params.append('inactiveSeedingTimeLimit', String(inactiveSeedingTimeLimit));
      if (group.action !== undefined) params.append('shareLimitAction', group.action);
      if (group.mode !== undefined) params.append('shareLimitsMode', group.mode);
      await this.post('/api/v2/torrents/setShareLimits', params.toString());
    }
  }

  async recheckTorrent(hashes: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    await this.post('/api/v2/torrents/recheck', params.toString());
  }

  async reannounceTorrent(hashes: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    await this.post('/api/v2/torrents/reannounce', params.toString());
  }

  async setAutoManagement(hashes: string, enable: boolean): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    params.append('enable', String(enable));
    await this.post('/api/v2/torrents/setAutoManagement', params.toString());
  }

  async renameTorrent(hash: string, name: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hash', hash);
    params.append('name', name);
    await this.post('/api/v2/torrents/rename', params.toString());
  }

  /** Paths inside the torrent, as torrents/files names them; qBittorrent answers 409 when `newPath` is taken. */
  async renameFile(hash: string, oldPath: string, newPath: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hash', hash);
    params.append('oldPath', oldPath);
    params.append('newPath', newPath);
    await this.post('/api/v2/torrents/renameFile', params.toString());
  }

  /** As renameFile, for a folder and everything in it. */
  async renameFolder(hash: string, oldPath: string, newPath: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hash', hash);
    params.append('oldPath', oldPath);
    params.append('newPath', newPath);
    await this.post('/api/v2/torrents/renameFolder', params.toString());
  }

  /** Moves the torrents' files; qBittorrent also turns their automatic management off. */
  async setLocation(hashes: string, location: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    params.append('location', location);
    await this.post('/api/v2/torrents/setLocation', params.toString());
  }

  /** One URL per line, all in tier 0 (a blank line would start the next tier); ones the torrent has are skipped. */
  async addTrackers(hash: string, urls: string[]): Promise<void> {
    const params = new URLSearchParams();
    params.append('hash', hash);
    params.append('urls', urls.join('\n'));
    await this.post('/api/v2/torrents/addTrackers', params.toString());
  }

  /** qBittorrent answers 409 when `origUrl` is not on the torrent or `newUrl` already is. */
  async editTracker(hash: string, origUrl: string, newUrl: string): Promise<void> {
    const params = new URLSearchParams();
    params.append('hash', hash);
    // qBittorrent 5.2 renamed the param to "url"; send both, unknown params are ignored.
    params.append('origUrl', origUrl);
    params.append('url', origUrl);
    params.append('newUrl', newUrl);
    await this.post('/api/v2/torrents/editTracker', params.toString());
  }

  /** qBittorrent splits `urls` on `|` and skips any it does not have. */
  async removeTrackers(hash: string, urls: string[]): Promise<void> {
    const params = new URLSearchParams();
    params.append('hash', hash);
    params.append('urls', urls.join('|'));
    await this.post('/api/v2/torrents/removeTrackers', params.toString());
  }

  async getTags(): Promise<string[]> {
    return this.get<string[]>('/api/v2/torrents/tags');
  }

  /** New tags on no torrent yet; one that exists already is left as it is. */
  async createTags(tags: string[]): Promise<void> {
    if (tags.length === 0) throw new Error('createTags needs at least one tag');
    const params = new URLSearchParams();
    params.append('tags', tags.join(','));
    await this.post('/api/v2/torrents/createTags', params.toString());
  }

  /** Deletes the tags outright: qBittorrent takes them off every torrent that has them. */
  async deleteTags(tags: string[]): Promise<void> {
    if (tags.length === 0) throw new Error('deleteTags needs at least one tag');
    const params = new URLSearchParams();
    params.append('tags', tags.join(','));
    await this.post('/api/v2/torrents/deleteTags', params.toString());
  }

  /** qBittorrent creates a tag it does not know yet. */
  async addTags(hashes: string, tags: string[]): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    params.append('tags', tags.join(','));
    await this.post('/api/v2/torrents/addTags', params.toString());
  }

  /** `tags` must not be empty: qBittorrent removes every tag when it is. */
  async removeTags(hashes: string, tags: string[]): Promise<void> {
    if (tags.length === 0) throw new Error('removeTags needs at least one tag');
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    params.append('tags', tags.join(','));
    await this.post('/api/v2/torrents/removeTags', params.toString());
  }

  async isQueueingEnabled(): Promise<boolean> {
    const preferences = await this.get<{ queueing_enabled?: unknown }>('/api/v2/app/preferences');
    return preferences.queueing_enabled === true;
  }

  /** qBittorrent refuses these (409) while torrent queueing is off. */
  async moveInQueue(hashes: string, move: QueueMove): Promise<void> {
    const params = new URLSearchParams();
    params.append('hashes', hashes);
    await this.post(`/api/v2/torrents/${move}`, params.toString());
  }

  // Transfer
  /**
   * Copied out field by field (normalizeTransferInfo): qBittorrent also sends
   * its last external IPv4 and IPv6 address, the owner's public IP.
   */
  async getTransferInfo(): Promise<QBittorrentTransferInfo> {
    return normalizeTransferInfo(await this.get<QBittorrentTransferInfo>('/api/v2/transfer/info'));
  }

  /**
   * sync/maindata as qBittorrent answers it, for src/lib/qbittorrent-sync.ts
   * only: it holds every magnet, tracker URL (passkeys) and the public IP, and
   * its rid is one per session, so a second reader would break the merge.
   */
  async getMaindata(rid: number): Promise<unknown> {
    return this.get<unknown>('/api/v2/sync/maindata', { rid });
  }

  // Global speed limits. Read and written as preferences, not through
  // transfer/(set)DownloadLimit: those follow the active mode, so with
  // alternative speed mode on they read and overwrite the alternative limits.
  async getSpeedLimits(): Promise<SpeedLimits> {
    // app/preferences also carries the Web UI and proxy passwords: copy out the
    // four limits only.
    const preferences = await this.get<Record<string, unknown>>('/api/v2/app/preferences');
    const limits = {} as SpeedLimits;
    for (const key of SPEED_LIMIT_PREFERENCES) {
      const value = preferences[key];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new NotServiceApiError();
      }
      limits[key] = value;
    }
    return limits;
  }

  /** Bytes per second; 0 is unlimited. Keys outside the four limits are never sent. */
  async setSpeedLimits(limits: Partial<SpeedLimits>): Promise<void> {
    // setPreferences also changes the Web UI password and the program run on
    // completion, so the payload is rebuilt from the allow-list.
    const json: Partial<SpeedLimits> = {};
    for (const key of SPEED_LIMIT_PREFERENCES) {
      const value = limits[key];
      if (value !== undefined) json[key] = value;
    }
    if (Object.keys(json).length === 0) throw new Error('setSpeedLimits needs at least one limit');
    const params = new URLSearchParams();
    params.append('json', JSON.stringify(json));
    await this.post('/api/v2/app/setPreferences', params.toString());
  }

  /** Queueing and the global seeding limits, copied out key by key (pickQueueSeeding). */
  async getQueueSeedingPreferences(): Promise<QueueSeedingPreferences> {
    const picked = pickQueueSeeding(await this.get<Record<string, unknown>>('/api/v2/app/preferences'));
    if (!picked) throw new NotServiceApiError();
    return picked;
  }

  /** Writes only the allow-listed keys present in `patch`; the caller validated them (parseQueueSeedingPatch). */
  async setQueueSeedingPreferences(patch: QueueSeedingPatch): Promise<void> {
    const json: Record<string, unknown> = {};
    for (const key of QUEUE_SEEDING_KEYS) {
      if (patch[key] !== undefined) json[key] = patch[key];
    }
    if (Object.keys(json).length === 0) throw new Error('setQueueSeedingPreferences needs at least one preference');
    const params = new URLSearchParams();
    params.append('json', JSON.stringify(json));
    await this.post('/api/v2/app/setPreferences', params.toString());
  }

  async getSpeedLimitsMode(): Promise<number> {
    return this.get<number>('/api/v2/transfer/speedLimitsMode');
  }

  async toggleSpeedLimitsMode(): Promise<void> {
    await this.post('/api/v2/transfer/toggleSpeedLimitsMode');
  }

  /**
   * qBittorrent's main log (log/main) at the given levels, oldest first: the
   * entries after `lastKnownId`, or all it keeps (-1). Raw: the caller
   * rebuilds and redacts each entry (src/lib/server/qbittorrent-log.ts).
   */
  async getMainLog(levels: { normal: boolean; info: boolean; warning: boolean; critical: boolean }, lastKnownId = -1): Promise<unknown> {
    return this.get<unknown>('/api/v2/log/main', { ...levels, last_known_id: lastKnownId });
  }

  // App
  async getVersion(): Promise<string> {
    return this.get<string>('/api/v2/app/version');
  }
}
