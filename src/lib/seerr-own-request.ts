import type { SeerrRequest } from '@/types/seerr';
import type { PermissionUser } from '@/lib/permissions';

/**
 * A request as the member who made it may read it. Seerr's own record also names
 * the account that last changed it (often an admin, with their email), and its
 * title brings service addresses and, for a new request, everyone else's requests
 * for it. So the title is copied field by field.
 */
export function ownSeerrRequest(request: SeerrRequest): SeerrRequest {
  const shown = { ...request };
  delete shown.modifiedBy;
  if (request.media) {
    const {
      id, mediaType, tmdbId, tvdbId, imdbId, status, status4k,
      createdAt, updatedAt, lastSeasonChange, jellyfinMediaId, jellyfinMediaId4k,
    } = request.media;
    shown.media = {
      id, mediaType, tmdbId, tvdbId, imdbId, status, status4k,
      createdAt, updatedAt, lastSeasonChange, jellyfinMediaId, jellyfinMediaId4k,
    };
  }
  return shown;
}

/** Seerr's answer as this user may read it: whole for an admin, else as above, also for a member who approves requests. */
export function seerrRequestFor(user: Pick<PermissionUser, 'role'>, request: SeerrRequest): SeerrRequest {
  return user.role === 'admin' ? request : ownSeerrRequest(request);
}
