import type { SeerrServiceData } from '@/types/seerr';

/** What can be chosen for a request besides its seasons. Null, undefined or no tags: not chosen. */
export interface SeerrChoices {
  serverId?: number | null;
  profileId?: number | null;
  rootFolder?: string | null;
  languageProfileId?: number | null;
  tags?: number[] | null;
}

/**
 * The choices Seerr does not offer; empty when all are fine. `offered` is what
 * Seerr answered for the chosen server: it is another server's when Seerr does
 * not offer that one, and then no choice counts, since ids and folders belong
 * to one server. A server's own defaults are always fine: Seerr uses them for a
 * request without choices. The routes and the request sheet share this rule.
 */
export function unofferedChoices(offered: SeerrServiceData, choices: SeerrChoices): SeerrChoices {
  const otherServer = choices.serverId != null && choices.serverId !== offered.serverId;
  const has = (ids: { id: number }[], id: number) => !otherServer && ids.some((entry) => entry.id === id);

  const refused: SeerrChoices = {};
  if (otherServer) refused.serverId = choices.serverId;
  if (choices.profileId != null && !has([...offered.profiles, { id: offered.defaultProfileId ?? NaN }], choices.profileId)) {
    refused.profileId = choices.profileId;
  }
  if (choices.rootFolder && (otherServer
    || ![offered.defaultRootFolder, ...offered.rootFolders.map((folder) => folder.path)].includes(choices.rootFolder))) {
    refused.rootFolder = choices.rootFolder;
  }
  if (choices.languageProfileId != null && !has(offered.languageProfiles, choices.languageProfileId)) {
    refused.languageProfileId = choices.languageProfileId;
  }
  const known = [...offered.tags, ...offered.defaultTags.map((id) => ({ id }))];
  const tags = (choices.tags ?? []).filter((id) => !has(known, id));
  if (tags.length > 0) refused.tags = tags;
  return refused;
}

/** "server", or "quality profile and root folder", for a message; null when nothing is refused. */
export function choiceNames(refused: SeerrChoices): string | null {
  // Without its server the other choices mean nothing, so the server says it all.
  if (refused.serverId != null) return 'server';
  const names = [
    refused.profileId != null && 'quality profile',
    refused.rootFolder && 'root folder',
    refused.languageProfileId != null && 'language profile',
    refused.tags && (refused.tags.length === 1 ? 'tag' : 'tags'),
  ].filter((name): name is string => !!name);
  if (names.length === 0) return null;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
