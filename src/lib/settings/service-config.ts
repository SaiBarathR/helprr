import { Film, Tv, Download, Search, MonitorPlay, Compass, Inbox, Disc3 } from 'lucide-react';

export const SERVICE_CONFIG = [
  {
    type: 'RADARR' as const,
    slug: 'radarr',
    label: 'Radarr',
    icon: Film,
    dotColor: 'bg-purple-500',
    iconBg: 'bg-purple-500/10',
    iconColor: 'text-purple-400',
    placeholder: 'http://192.168.1.10:7878',
    // Where the key (or qBittorrent's password) lives, and the page that shows it.
    keyHelp: { where: 'Settings → General → API Key', path: '/settings/general', href: null },
    supportsExternalUrl: true,
    supportsMultiInstance: true,
    supportsCustomHeaders: true,
  },
  {
    type: 'SONARR' as const,
    slug: 'sonarr',
    label: 'Sonarr',
    icon: Tv,
    dotColor: 'bg-blue-500',
    iconBg: 'bg-blue-500/10',
    iconColor: 'text-blue-400',
    placeholder: 'http://192.168.1.10:8989',
    keyHelp: { where: 'Settings → General → API Key', path: '/settings/general', href: null },
    supportsExternalUrl: true,
    supportsMultiInstance: true,
    supportsCustomHeaders: true,
  },
  {
    type: 'LIDARR' as const,
    slug: 'lidarr',
    label: 'Lidarr',
    icon: Disc3,
    dotColor: 'bg-emerald-500',
    iconBg: 'bg-emerald-500/10',
    iconColor: 'text-emerald-400',
    placeholder: 'http://192.168.1.10:8686',
    keyHelp: { where: 'Settings → General → API Key', path: '/settings/general', href: null },
    supportsExternalUrl: true,
    supportsMultiInstance: true,
    supportsCustomHeaders: true,
  },
  {
    type: 'QBITTORRENT' as const,
    slug: 'qbittorrent',
    label: 'qBittorrent',
    icon: Download,
    dotColor: 'bg-green-500',
    iconBg: 'bg-green-500/10',
    iconColor: 'text-green-400',
    placeholder: 'http://192.168.1.10:8080',
    keyHelp: { where: 'your Web UI username and password, set in Tools → Options → Web UI → Authentication', path: null, href: null },
    supportsExternalUrl: false,
    supportsMultiInstance: true,
    supportsCustomHeaders: true,
  },
  {
    type: 'PROWLARR' as const,
    slug: 'prowlarr',
    label: 'Prowlarr',
    icon: Search,
    dotColor: 'bg-orange-500',
    iconBg: 'bg-orange-500/10',
    iconColor: 'text-orange-400',
    placeholder: 'http://192.168.1.10:9696',
    keyHelp: { where: 'Settings → General → API Key', path: '/settings/general', href: null },
    supportsExternalUrl: false,
    supportsMultiInstance: false,
    supportsCustomHeaders: true,
  },
  {
    type: 'JELLYFIN' as const,
    slug: 'jellyfin',
    label: 'Jellyfin',
    icon: MonitorPlay,
    dotColor: 'bg-[var(--hpr-cyan)]',
    iconBg: 'bg-cyan-500/10',
    iconColor: 'text-cyan-400',
    placeholder: 'http://192.168.1.10:8096',
    keyHelp: { where: 'Dashboard → Advanced → API Keys, as an admin', path: '/web/#/dashboard/keys', href: null },
    supportsExternalUrl: true,
    supportsMultiInstance: false,
    supportsCustomHeaders: true,
  },
  {
    type: 'TMDB' as const,
    slug: 'tmdb',
    label: 'TMDB',
    icon: Compass,
    dotColor: 'bg-cyan-500',
    iconBg: 'bg-cyan-500/10',
    iconColor: 'text-cyan-400',
    placeholder: 'https://api.themoviedb.org/3',
    keyHelp: { where: 'your TMDB account → Settings → API (the API key or the read access token)', path: null, href: 'https://www.themoviedb.org/settings/api' },
    supportsExternalUrl: false,
    supportsMultiInstance: false,
    supportsCustomHeaders: false,
  },
  {
    type: 'SEERR' as const,
    slug: 'seerr',
    label: 'Seerr',
    icon: Inbox,
    dotColor: 'bg-amber-500',
    iconBg: 'bg-amber-500/10',
    iconColor: 'text-amber-400',
    placeholder: 'http://192.168.1.10:5055',
    keyHelp: { where: 'Settings → General → API Key', path: '/settings/main', href: null },
    supportsExternalUrl: true,
    supportsMultiInstance: false,
    supportsCustomHeaders: true,
  },
] as const;

export type ServiceConfig = (typeof SERVICE_CONFIG)[number];
export type ServiceConfigType = ServiceConfig['type'];
export type ServiceSlug = ServiceConfig['slug'];

export function findServiceBySlug(slug: string): ServiceConfig | undefined {
  return SERVICE_CONFIG.find((c) => c.slug === slug);
}

/** The words for a key the app turned down; qBittorrent has a username and password instead. */
export function keyRefusedLabel(type: ServiceConfigType): string {
  return type === 'QBITTORRENT' ? 'Sign-in refused' : 'Key refused';
}

export function findServiceByType(type: string): ServiceConfig | undefined {
  return SERVICE_CONFIG.find((c) => c.type === type);
}
