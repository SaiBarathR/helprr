import { isAxiosError } from 'axios';
import type { JellyfinClient } from '@/lib/jellyfin-client';
import type { JellyfinItem } from '@/types/jellyfin';

const WRITES_AT_ONCE = 5;

const partWatched = (item: JellyfinItem) => (
  !item.UserData?.Played && (item.UserData?.PlaybackPositionTicks ?? 0) > 0
);

async function inBatches(items: JellyfinItem[], write: (item: JellyfinItem) => Promise<unknown>): Promise<void> {
  for (let start = 0; start < items.length; start += WRITES_AT_ONCE) {
    await Promise.all(items.slice(start, start + WRITES_AT_ONCE).map(write));
  }
}

/**
 * Mark a title, or everything a series or season holds, watched or not watched.
 *
 * The rule for one item is `setPlayed`'s in `archive/video-state.ts`: what is
 * marked gets today's date, or Jellyfin keeps the date of an unfinished play
 * from weeks ago; what is already in the wanted state is left alone, because
 * marking again moves its watched date and unmarking a part-watched one loses
 * its place.
 *
 * One call on a series breaks that rule either way: with a date it moves every
 * watched episode's date, without one it keeps the old dates, and unmarking
 * wipes the place in every part-watched episode. So the episodes it would get
 * wrong are written one by one, and the rest are left to that one call.
 *
 * False when this account has no such item.
 */
export async function setWatched(client: JellyfinClient, itemId: string, played: boolean): Promise<boolean> {
  // Not a list by id: that leaves out the other versions of a film, which
  // Continue Watching can show.
  const item = await client.getItem(itemId, '').catch((error: unknown) => {
    if (isAxiosError(error) && error.response?.status === 404) return null;
    throw error;
  });
  if (!item) return false;
  const now = new Date();

  if (!item.IsFolder) {
    if (played && !(item.UserData?.Played && item.UserData.LastPlayedDate)) await client.markPlayed(itemId, now);
    else if (!played && item.UserData?.Played) await client.markUnplayed(itemId);
    return true;
  }

  const held = (await client.queryItems({
    ParentId: itemId, Recursive: true, Filters: 'IsNotFolder', EnableUserData: true, EnableImages: false,
  })).Items ?? [];
  if (played) {
    await inBatches(
      held.filter((child) => !child.UserData?.Played && child.UserData?.LastPlayedDate),
      (child) => client.markPlayed(child.Id, now),
    );
    await client.markPlayed(itemId);
  } else if (held.some(partWatched)) {
    await inBatches(held.filter((child) => child.UserData?.Played), (child) => client.markUnplayed(child.Id));
  } else {
    await client.markUnplayed(itemId);
  }
  return true;
}
