import type { ServiceConnection, ServiceType } from '@prisma/client';
import { ConfigurationError } from '@/lib/config-error';
import { SonarrClient } from '@/lib/sonarr-client';
import { RadarrClient } from '@/lib/radarr-client';
import { LidarrClient } from '@/lib/lidarr-client';
import { qbittorrentClientFor } from '@/lib/service-helpers';
import { ProwlarrClient } from '@/lib/prowlarr-client';
import { JellyfinClient } from '@/lib/jellyfin-client';
import { TmdbClient } from '@/lib/tmdb-client';
import { SeerrClient } from '@/lib/seerr-client';
import { getConnectionHeaders } from '@/lib/service-connection-secrets';
import { isKeyRefusal, rememberKeyAnswer } from '@/lib/key-answers';
import { expectServiceVersion, NotServiceApiError } from '@/lib/service-response';
import { verifyTwitchAppToken } from '@/lib/twitch/helix';
import { youtubeReachable } from '@/lib/youtube/api';

export const SERVICE_LABELS: Record<ServiceType, string> = {
  SONARR: 'Sonarr',
  RADARR: 'Radarr',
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

// Reachability probe for a single connection — the lightest call per service
// type that confirms it's up and authenticated. Throws on failure, also when a
// web page answers in a self-hosted app's place (a proxy's error or login page
// comes with HTTP 200), which every poll of that app then fails on. Used by both
// the /api/services/health board and the polling reachability watcher.
async function checkConnection(connection: ServiceConnection): Promise<void> {
  switch (connection.type) {
    case 'SONARR': {
      const baseUrl = connection.url?.replace(/\/+$/, '');
      if (!baseUrl) throw new ConfigurationError('Sonarr URL is not configured');
      const client = new SonarrClient(baseUrl, connection.apiKey, getConnectionHeaders(connection));
      expectServiceVersion((await client.getSystemStatus())?.version);
      return;
    }
    case 'RADARR': {
      const baseUrl = connection.url?.replace(/\/+$/, '');
      if (!baseUrl) throw new ConfigurationError('Radarr URL is not configured');
      const client = new RadarrClient(baseUrl, connection.apiKey, getConnectionHeaders(connection));
      expectServiceVersion((await client.getSystemStatus())?.version);
      return;
    }
    case 'LIDARR': {
      const baseUrl = connection.url?.replace(/\/+$/, '');
      if (!baseUrl) throw new ConfigurationError('Lidarr URL is not configured');
      const client = new LidarrClient(baseUrl, connection.apiKey, getConnectionHeaders(connection));
      expectServiceVersion((await client.getSystemStatus())?.version);
      return;
    }
    case 'QBITTORRENT': {
      const baseUrl = connection.url?.replace(/\/+$/, '');
      if (!baseUrl) throw new ConfigurationError('qBittorrent URL is not configured');
      // The instance's shared client (its session), not a new one per probe.
      expectServiceVersion(await qbittorrentClientFor(connection).getVersion());
      return;
    }
    case 'PROWLARR': {
      const baseUrl = connection.url?.replace(/\/+$/, '');
      if (!baseUrl) throw new ConfigurationError('Prowlarr URL is not configured');
      const client = new ProwlarrClient(baseUrl, connection.apiKey, getConnectionHeaders(connection));
      expectServiceVersion((await client.getSystemStatus())?.version);
      return;
    }
    case 'JELLYFIN': {
      const baseUrl = connection.url?.replace(/\/+$/, '');
      if (!baseUrl) throw new ConfigurationError('Jellyfin URL is not configured');
      const client = new JellyfinClient(baseUrl, connection.apiKey, connection.username || '', getConnectionHeaders(connection));
      expectServiceVersion((await client.getSystemInfo())?.Version);
      return;
    }
    case 'TMDB': {
      const baseUrl = connection.url?.replace(/\/+$/, '');
      if (!baseUrl) throw new ConfigurationError('TMDB URL is not configured');
      const client = new TmdbClient(baseUrl, connection.apiKey);
      await client.validateConnection();
      return;
    }
    case 'ANILIST': {
      // OAuth-based; consider healthy if an access token is stored and not obviously expired.
      if (!connection.accessToken) throw new Error('AniList not authorized');
      if (connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() < Date.now()) {
        throw new Error('AniList token expired');
      }
      return;
    }
    case 'SEERR': {
      const baseUrl = connection.url?.replace(/\/+$/, '');
      if (!baseUrl) throw new ConfigurationError('Seerr URL is not configured');
      const client = new SeerrClient(baseUrl, connection.apiKey, getConnectionHeaders(connection));
      if (typeof (await client.verify())?.id !== 'number') throw new NotServiceApiError();
      return;
    }
    case 'TWITCH': {
      // Only the token: the reachability poller probes every connection, so no Helix sweep here.
      await verifyTwitchAppToken();
      return;
    }
    case 'YOUTUBE': {
      // The poller probes every connection often, and any real call spends daily quota.
      await youtubeReachable();
      return;
    }
    default: {
      // Exhaustiveness: adding a ServiceType without a probe here is a compile
      // error, and at runtime an unknown type is reported unhealthy rather than
      // silently healthy.
      const _exhaustive: never = connection.type;
      throw new Error(`Unhandled service type: ${String(_exhaustive)}`);
    }
  }
}

// Non-throwing wrapper: returns { ok, error? } so callers can render/notify
// without their own try/catch.
export async function probeServiceHealth(
  connection: ServiceConnection,
): Promise<{ ok: boolean; error?: string }> {
  const asked = { ...connection, headers: getConnectionHeaders(connection) };
  try {
    await checkConnection(connection);
    // TMDB can answer from the cache and qBittorrent from an old session, which says
    // nothing about the key now.
    const heardAt = connection.type === 'TMDB' ? null
      : connection.type === 'QBITTORRENT' ? qbittorrentClientFor(connection).signedInAt
      : Date.now();
    if (heardAt) rememberKeyAnswer(asked, 'accepted', heardAt);
    return { ok: true };
  } catch (err) {
    // Any other failure says nothing about the key.
    if (isKeyRefusal(connection.type, err)) rememberKeyAnswer(asked, 'refused');
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
