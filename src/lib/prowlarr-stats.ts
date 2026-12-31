import type { ProwlarrIndexerStat } from '@/lib/prowlarr-client';

/** Everything an indexer was asked: searches, RSS reads and sign-ins. */
export function queryCount(stat: ProwlarrIndexerStat): number {
  return stat.numberOfQueries + stat.numberOfRssQueries + stat.numberOfAuthQueries;
}

/** How many of those failed. */
export function failedQueryCount(stat: ProwlarrIndexerStat): number {
  return stat.numberOfFailedQueries + stat.numberOfFailedRssQueries + stat.numberOfFailedAuthQueries;
}
