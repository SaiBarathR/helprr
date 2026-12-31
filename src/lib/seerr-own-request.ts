import type { SeerrRequest } from '@/types/seerr';

/**
 * A request as the member who made it may read it. Seerr's own record also names
 * the account that last changed it (often an admin, with their email) and the
 * title's address in Radarr or Sonarr; neither is the member's to see.
 */
export function ownSeerrRequest(request: SeerrRequest): SeerrRequest {
  const shown = { ...request, media: { ...request.media } } as SeerrRequest & { media: { serviceUrl4k?: string } };
  delete shown.modifiedBy;
  delete shown.media.serviceUrl;
  delete shown.media.serviceUrl4k;
  return shown;
}
