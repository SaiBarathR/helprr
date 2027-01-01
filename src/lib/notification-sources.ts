/** What a notice's `metadata.source` is called in text people read. */
const SOURCE_LABELS: Record<string, string> = {
  sonarr: 'Sonarr',
  radarr: 'Radarr',
  lidarr: 'Lidarr',
  prowlarr: 'Prowlarr',
  qbittorrent: 'qBittorrent',
  jellyfin: 'Jellyfin',
  seerr: 'Seerr',
  twitch: 'Twitch',
  youtube: 'YouTube',
  watchlist: 'Watchlist',
  cleanup: 'Cleanup',
  helprr: 'Helprr',
  'helprr-pending': 'Requests',
  'service-health': 'Service status',
  security: 'Security',
  backup: 'Backup',
  digest: 'Digest',
};

export function notificationSourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}
