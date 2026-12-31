import type { QBittorrentCategory } from '@/lib/qbittorrent-client';
import type { QBittorrentTorrent } from '@/types';
import type { ShareLimitField } from './share-limits-section';

type LimitedTorrent = Pick<QBittorrentTorrent, 'share_limit_action'> & { category?: string };
export type LimitCategories = Record<string, Pick<QBittorrentCategory, ShareLimitField>>;

/**
 * Whose limit a torrent without its own follows; 'either' while that isn't
 * known, or when several torrents differ.
 */
export type ShareLimitSource = 'global' | 'category' | 'either';

/** Whether this torrent's category could set its limits: qBittorrent 5.2 and newer. */
export const mayHaveCategoryLimits = (torrent: LimitedTorrent) =>
  torrent.share_limit_action !== undefined && !!torrent.category;

/** The limit a category sets, its own or its nearest parent's ("a" for "a/b"); null when none sets one. */
export function categoryShareLimit(categories: LimitCategories, category: string, field: ShareLimitField): number | null {
  for (let name = category; name; name = name.slice(0, Math.max(0, name.lastIndexOf('/')))) {
    const limit = categories[name]?.[field];
    if (typeof limit === 'number' && limit !== -2) return limit;
  }
  return null;
}

/** `categories` is undefined until they are read. */
export function shareLimitSource(torrent: LimitedTorrent, field: ShareLimitField, categories: LimitCategories | undefined): ShareLimitSource {
  if (!mayHaveCategoryLimits(torrent)) return 'global';
  if (!categories) return 'either';
  return categoryShareLimit(categories, torrent.category!, field) === null ? 'global' : 'category';
}
