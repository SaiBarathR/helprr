import type { ArchivePlatform, User } from '@prisma/client';
import { getJellyfinUserContext } from '@/lib/service-helpers';
import { getTwitchSettings } from '@/lib/twitch/settings';
import { getYoutubeSettings } from '@/lib/youtube/settings';

const plain = (id: string) => id.replaceAll('-', '').toLowerCase();

/**
 * Whether Jellyfin keeps this platform's library from this user, so that marking there would be
 * refused. Read from the user's folders, as listing items by id answers for hidden ones too.
 * False when Jellyfin cannot say.
 */
export async function libraryHiddenFrom(user: Pick<User, 'role' | 'jellyfinUserId'>, platform: ArchivePlatform): Promise<boolean> {
  try {
    const { jellyfinLibraryItemId } = await (platform === 'YOUTUBE' ? getYoutubeSettings() : getTwitchSettings());
    if (!jellyfinLibraryItemId) return false;
    const { client, jellyfinUserId } = await getJellyfinUserContext(user);
    const { Policy } = await client.getUser(jellyfinUserId);
    return Policy?.EnableAllFolders === false && !(Policy.EnabledFolders ?? []).map(plain).includes(plain(jellyfinLibraryItemId));
  } catch {
    return false;
  }
}
