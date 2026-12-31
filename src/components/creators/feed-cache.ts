import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query';
import type { FeedGroupPage } from './feed-groups';
import type { CreatorPlatform } from './platform';
import type { CreatorVideoItem, CreatorVideoPage } from './types';

/**
 * The New list stays as it was loaded: scrolling past a video makes it seen, and its row must
 * not go while the user is on the page. So every later read, the next page included, asks for
 * the list as it stood then. Kept with the list itself, so Back finds the same rows.
 */
interface HeldList {
  /** When the first page was read, by the server's clock. */
  asOf?: string;
  /** Marked seen by hand, which does take a row out. */
  without?: string[];
}
type FeedPageData = (CreatorVideoPage | FeedGroupPage) & HeldList;
type FeedData = InfiniteData<FeedPageData>;

/** What fits in an address. */
const MAX_WITHOUT = 100;

const feedKey = (platform: CreatorPlatform['id']) => [platform, 'feed'];
const isFeed = (data: unknown): data is FeedData => Array.isArray((data as Partial<FeedData> | undefined)?.pages);

export async function fetchFeedPage<T extends CreatorVideoPage | FeedGroupPage>(
  queryClient: QueryClient, queryKey: QueryKey, url: string, page: number, signal: AbortSignal,
): Promise<T & HeldList> {
  const { asOf, without } = queryClient.getQueryData<FeedData>(queryKey)?.pages[0] ?? {};
  const params = new URLSearchParams({ page: String(page), ...(asOf && { asOf }), ...(without && { without: without.join(',') }) });
  const res = await fetch(`${url}&${params}`, { signal });
  if (!res.ok) throw new Error('Failed to load');
  const data = await res.json() as T & HeldList;
  return { ...data, asOf: asOf ?? data.asOf, without };
}

/** A new video moves the rest down, so the next page starts with a row the last one ended with. It is shown once. */
export function uniqueRows<T>(rows: T[], idOf: (row: T) => string): T[] {
  const shown = new Set<string>();
  return rows.filter((row) => !shown.has(idOf(row)) && shown.add(idOf(row)));
}

/** Lets go of every list as it was held, so that the next read shows what is new now. Says whether there was one. */
export function releaseFeed(queryClient: QueryClient, platform: CreatorPlatform['id']): boolean {
  const held = queryClient.getQueriesData<FeedData>({ queryKey: feedKey(platform) }).some(([, data]) => isFeed(data) && data.pages[0]?.asOf);
  queryClient.setQueriesData<FeedData>({ queryKey: feedKey(platform) }, (data) => (isFeed(data)
    ? { ...data, pages: data.pages.map((page) => ({ ...page, asOf: undefined, without: undefined })) }
    : data));
  return held;
}

/** Marked by hand: a seen one is gone from the New list at its next read, not only when the list is let go. An unseen one is back. */
export function markedByHand(queryClient: QueryClient, platform: CreatorPlatform['id'], videoIds: string[], seen: boolean) {
  const ids = new Set(videoIds);
  queryClient.setQueriesData<FeedData>({ queryKey: feedKey(platform) }, (data) => {
    if (!isFeed(data) || !data.pages[0]) return data;
    const [first, ...rest] = data.pages;
    const without = [...(first.without ?? []).filter((id) => !ids.has(id)), ...(seen ? ids : [])];
    // Too many to name: the list starts over, and leaves out everything seen.
    const held: HeldList = without.length > MAX_WITHOUT ? { asOf: undefined, without: undefined } : { without: without.length > 0 ? without : undefined };
    return { ...data, pages: [{ ...first, ...held }, ...rest] };
  });
}

/** Scrolled past: seen from now on, in the rows on screen and in each channel's "N new". */
export function markScrolled(queryClient: QueryClient, platform: CreatorPlatform['id'], videoIds: string[]) {
  patchScrolled(queryClient, platform, videoIds);
  // A page being loaded is added to the list as it was when that began, so what it brings is marked once more.
  const loading = { queryKey: feedKey(platform), fetchStatus: 'fetching' } as const;
  if (queryClient.isFetching(loading) === 0) return;
  void queryClient.refetchQueries(loading, { cancelRefetch: false }).then(() => patchScrolled(queryClient, platform, videoIds));
}

function patchScrolled(queryClient: QueryClient, platform: CreatorPlatform['id'], videoIds: string[]) {
  const ids = new Set(videoIds);
  const patch = (video: CreatorVideoItem): CreatorVideoItem => (
    ids.has(video.id) ? { ...video, seen: true, isNew: false, unread: false } : video
  );
  queryClient.setQueriesData<FeedData>({ queryKey: feedKey(platform) }, (data) => (isFeed(data) ? {
    ...data,
    pages: data.pages.map((page) => ('groups' in page ? {
      ...page,
      groups: page.groups.map((group) => ({
        ...group,
        newCount: group.newCount - group.videos.filter((video) => ids.has(video.id) && video.isNew).length,
        videos: group.videos.map(patch),
      })),
    } : { ...page, videos: page.videos.map(patch) })),
  } : data));
  queryClient.setQueriesData<Record<string, { seen: boolean }>>({ queryKey: [platform, 'video-states'] }, (states) => states && Object.fromEntries(
    Object.entries(states).map(([id, state]) => [id, ids.has(id) ? { ...state, seen: true } : state]),
  ));
}
