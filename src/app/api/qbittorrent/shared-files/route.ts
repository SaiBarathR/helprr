import { NextRequest, NextResponse } from 'next/server';
import { requireUserAllCapabilities } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { torrentsLosingFiles } from '@/lib/cleanup/shared-files';
import { getQBittorrentClient, getQBittorrentClients } from '@/lib/service-helpers';
import { qbittorrentInstanceOf } from '@/lib/server/qbittorrent-instance';

/** Under the dialog's own limit, so one that hangs doesn't hide what the others found. */
const LOOK_TIMEOUT_MS = 8_000;
const HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

/**
 * Before torrents are deleted with their files: the names of the others that use the same
 * files (a cross-seed). Reads only. `instanceId=all` looks in every qBittorrent, for a
 * download whose qBittorrent Helprr does not know. `complete` is false when a qBittorrent
 * didn't answer or none has one of the torrents, so no names then doesn't mean none.
 */
async function postHandler(request: NextRequest) {
  const auth = await requireUserAllCapabilities(['torrents.view', 'torrents.delete']);
  if (!auth.ok) return auth.response;
  const body = (await request.json().catch(() => null)) as { hashes?: unknown } | null;
  const hashes = body?.hashes;
  if (!Array.isArray(hashes) || hashes.length === 0 || !hashes.every((hash): hash is string => typeof hash === 'string' && HASH.test(hash))) {
    return NextResponse.json({ error: 'hashes needs at least one torrent hash' }, { status: 400 });
  }

  try {
    let clients;
    if (request.nextUrl.searchParams.get('instanceId') === 'all') {
      clients = (await getQBittorrentClients()).map(({ client }) => client);
    } else {
      const instance = await qbittorrentInstanceOf(request);
      if (!instance.ok) return instance.response;
      clients = [await getQBittorrentClient(instance.instanceId)];
    }
    const looks = await Promise.allSettled(clients.map((client) => Promise.race([
      torrentsLosingFiles(client, hashes),
      new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('qBittorrent took too long to answer')), LOOK_TIMEOUT_MS); }),
    ])));
    const answers = looks.flatMap((look) => (look.status === 'fulfilled' ? [look.value] : []));
    const failed = looks.find((look) => look.status === 'rejected');
    if (answers.length === 0 && failed) throw failed.reason;
    const found = new Set(answers.flatMap((answer) => answer.found));
    return NextResponse.json({
      names: answers.flatMap((answer) => answer.names),
      complete: !failed && hashes.every((hash) => found.has(hash.toLowerCase())),
    });
  } catch (error) {
    return upstreamErrorResponse(error, 'Failed to compare torrent files');
  }
}

export const POST = withApiLogging(postHandler, 'api/qbittorrent/shared-files');
