export interface SpeedLimitTarget {
  hash: string;
  name: string;
  category?: string;
  share_limit_action?: string;
  dl_limit: number;
  up_limit: number;
  // The torrent's own share limits (-2 uses the global one); missing on a
  // qBittorrent too old to report them.
  ratio_limit?: number;
  seeding_time_limit?: number;
  inactive_seeding_time_limit?: number;
  // The limits in force (qBittorrent's max_*): the global ones where the torrent uses them.
  max_ratio?: number;
  max_seeding_time?: number;
  max_inactive_seeding_time?: number;
}

// The list hands its selection to /torrents/speed-limits in memory: a selection
// can hold hundreds of 40-character hashes, more than a URL safely carries.
// After a reload the page finds none and says so.
let targets: SpeedLimitTarget[] = [];

export function setSpeedLimitTargets(next: SpeedLimitTarget[]): void {
  targets = next;
}

export function getSpeedLimitTargets(): SpeedLimitTarget[] {
  return targets;
}
