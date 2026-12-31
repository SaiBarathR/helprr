import type { Tagged } from '@/lib/discover';
import type { SearchDoc, SearchModule } from '@/lib/search/types';
import { getCachedJson, setCachedJson } from '@/lib/cache/json-cache';
import { tryAcquireCacheLock, releaseCacheLock } from '@/lib/cache/state';
import { getSonarrClients, getRadarrClients, getLidarrClients } from '@/lib/service-helpers';
import { seriesToDocs, moviesToDocs, artistsToDocs, watchlistToDocs } from '@/lib/search/normalize';
import { withTimeout } from '@/lib/search/with-timeout';

// Pre-built, cached library index. Libraries are bounded and change slowly, so we
// normalize once into SearchDoc[] and cache it in Redis (generation-versioned, so an
// admin cache-purge invalidates it for free). A keystroke search = one Redis read per
// gated module + an in-memory scan — no *arr/HTTP work in the hot path.

type CachedModule = Exclude<SearchModule, 'watchlist'>; // watchlist is per-user, never cached cross-user
const SCOPE = 'searchindex';
const INDEX_TTL_SECONDS = 300;
const PARTIAL_TTL_SECONDS = 20;
const INSTANCE_FETCH_TIMEOUT_MS = 4_000;
const LOCK_WAIT_MS = 200;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** An index, and whether every instance is in it: one that didn't answer leaves its titles out. */
export interface ModuleIndex {
  docs: SearchDoc[];
  complete: boolean;
}

/** Every instance's items, tagged with where they live. */
async function collect<C, T>(
  instances: Array<{ connection: { id: string; label: string }; client: C }>,
  getItems: (client: C) => Promise<T[]>,
): Promise<{ items: Tagged<T>[]; complete: boolean }> {
  const per = await Promise.all(
    instances.map(({ connection, client }) =>
      withTimeout<Tagged<T>[] | null>(
        getItems(client).then((list) =>
          list.map((item) => ({ ...item, instanceId: connection.id, instanceLabel: connection.label }))),
        INSTANCE_FETCH_TIMEOUT_MS,
        null
      )
    )
  );
  return { items: per.flatMap((list) => list ?? []), complete: !per.includes(null) };
}

async function buildModuleIndex(module: CachedModule): Promise<ModuleIndex> {
  if (module === 'series') {
    const { items, complete } = await collect(await getSonarrClients(), (client) => client.getSeries());
    return { docs: seriesToDocs(items), complete };
  }
  if (module === 'movies') {
    const { items, complete } = await collect(await getRadarrClients(), (client) => client.getMovies());
    return { docs: moviesToDocs(items), complete };
  }
  const { items, complete } = await collect(await getLidarrClients(), (client) => client.getArtists());
  return { docs: artistsToDocs(items), complete };
}

async function readIndex(module: CachedModule): Promise<ModuleIndex | null> {
  const cached = await getCachedJson<SearchDoc[] | ModuleIndex>(SCOPE, module);
  // A complete index is stored as its bare list.
  return Array.isArray(cached) ? { docs: cached, complete: true } : cached;
}

/**
 * Cached, normalized index for one *arr-backed module. Cache hit → instant Redis
 * read. Miss → rebuild under a coalescing lock so concurrent first-searches don't
 * all hammer the *arr instances (thundering-herd guard); a request that loses the
 * lock waits briefly and re-reads the cache the winner populated.
 */
export async function getModuleIndex(module: CachedModule): Promise<ModuleIndex> {
  const cached = await readIndex(module);
  if (cached) return cached;

  const token = await tryAcquireCacheLock(SCOPE, module);
  if (!token) {
    await sleep(LOCK_WAIT_MS);
    const retry = await readIndex(module);
    if (retry) return retry;
    // Builder still running (or caching disabled) — fall through and build ourselves.
  }

  try {
    const index = await buildModuleIndex(module);
    // Never cache an empty index: it's either a genuinely empty library (cheap to
    // rebuild) or every instance failed/timed out — and caching the latter would
    // blank this module for the whole TTL even after the *arr services recover.
    // One with an instance missing is kept only briefly, so its titles come back soon.
    if (index.docs.length > 0) {
      await (index.complete
        ? setCachedJson(SCOPE, module, index.docs, INDEX_TTL_SECONDS)
        : setCachedJson(SCOPE, module, index, PARTIAL_TTL_SECONDS));
    }
    return index;
  } finally {
    if (token) await releaseCacheLock(SCOPE, module, token);
  }
}

/** Per-user watchlist index — queried fresh (cheap, indexed) so it never leaks across users. */
export async function getWatchlistDocs(userId: string): Promise<ModuleIndex> {
  return { docs: await watchlistToDocs(userId), complete: true };
}
