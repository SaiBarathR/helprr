import { NextRequest, NextResponse } from 'next/server';
import { getSonarrClient } from '@/lib/service-helpers';
import { requireUserAllCapabilities } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';

/**
 * Handles GET requests for Sonarr download clients.
 *
 * @returns The JSON response containing the list of download clients on success; on failure an error object `{ error: string }` — 404 when the upstream returned 404, otherwise 500 with a generic message.
 */
async function getHandler(request: NextRequest): Promise<NextResponse> {
  // Only the interactive-release flow consumes this, which is activity.manage-gated.
  const auth = await requireUserAllCapabilities(['activity.manage', 'series.view']);
  if (!auth.ok) return auth.response;

  try {
    const instanceId = request.nextUrl.searchParams.get('instanceId') ?? undefined;
    const client = await getSonarrClient(instanceId);
    const clients = await client.getDownloadClients();
    // What the download-client choice shows, not the settings: `fields` holds the
    // client's host, port and user name.
    return NextResponse.json((Array.isArray(clients) ? clients : []).map(
      ({ id, name, enable, protocol, priority, implementation, tags, removeCompletedDownloads, removeFailedDownloads }) => (
        { id, name, enable, protocol, priority, implementation, tags, removeCompletedDownloads, removeFailedDownloads }
      ),
    ));
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to fetch download clients');
  }
}

export const GET = withApiLogging(getHandler, 'api/sonarr/downloadclient');
