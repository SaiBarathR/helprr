import type { QBittorrentClient } from '@/lib/qbittorrent-client';
import type { CleanupTorrent } from './types';

const clean = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '');
const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/**
 * Finds torrents that use the same files on disk (a cross-seed: one download,
 * several trackers). qBittorrent deletes a torrent's files without looking at
 * the others, which then lose their data. Only one qBittorrent's own torrents
 * are compared: paths of two instances can't be.
 */
function createSharingCheck(clients: Map<string, QBittorrentClient>, torrents: CleanupTorrent[]) {
  const listed = torrents.map((torrent) => ({ torrent, path: clean(torrent.content_path || torrent.save_path || '') }));
  const files = new Map<CleanupTorrent, Promise<string[]>>();

  function filesOf(torrent: CleanupTorrent, contentPath: string): Promise<string[]> {
    let paths = files.get(torrent);
    if (!paths) {
      // A finished torrent still reports its temporary folder, and either one can be inside the other.
      const saved = clean(torrent.save_path);
      const base = [saved, clean(torrent.download_path ?? '')]
        .filter((folder) => folder && inside(contentPath, folder))
        .sort((a, b) => b.length - a.length)[0] ?? saved;
      paths = clients.get(torrent.qbitInstanceId)!.getTorrentFiles(torrent.hash)
        .then((entries) => entries.map((entry) => `${base}/${clean(entry.name)}`));
      files.set(torrent, paths);
    }
    return paths;
  }

  /** Other torrents using any of this one's files, up to `limit`. Throws when qBittorrent can't say. */
  return async function sharing(torrent: CleanupTorrent, ignoring: ReadonlySet<string>, limit = Infinity): Promise<CleanupTorrent[]> {
    const path = clean(torrent.content_path || torrent.save_path || '');
    const hash = torrent.hash.toLowerCase();
    if (!path) return [];
    // The paths rule out nearly every torrent, so files are read for the rest only.
    const near = listed.filter((other) => other.path
      && other.torrent.qbitInstanceId === torrent.qbitInstanceId
      && other.torrent.hash.toLowerCase() !== hash
      && !ignoring.has(other.torrent.hash.toLowerCase())
      && (inside(other.path, path) || inside(path, other.path)));
    if (near.length === 0) return [];
    const found: CleanupTorrent[] = [];
    const own = new Set(await filesOf(torrent, path));
    for (const other of near) {
      // A torrent without a folder of its own reports its whole save folder.
      if (![...own].some((file) => inside(file, other.path))) continue;
      if ((await filesOf(other.torrent, other.path)).some((file) => own.has(file))) found.push(other.torrent);
      if (found.length >= limit) break;
    }
    return found;
  };
}

const nameOf = (torrent: CleanupTorrent) => torrent.name || torrent.hash;

/** For the cleaners: the name of one other torrent using any of a torrent's files, or null. */
export function createSharedFilesCheck(clients: Map<string, QBittorrentClient>, torrents: CleanupTorrent[]) {
  const sharing = createSharingCheck(clients, torrents);
  return async function sharedWith(torrent: CleanupTorrent, ignoring: ReadonlySet<string> = new Set()): Promise<string | null> {
    const [other] = await sharing(torrent, ignoring, 1);
    return other ? nameOf(other) : null;
  };
}

/** For a delete by hand: the names of the torrents in this qBittorrent that would lose their files, the deleted ones left out. */
export async function torrentsLosingFiles(client: QBittorrentClient, hashes: string[]): Promise<{ names: string[]; found: string[] }> {
  const listed = (await client.getTorrents()).map((torrent) => ({ ...torrent, qbitInstanceId: '' }));
  const sharing = createSharingCheck(new Map([['', client]]), listed);
  const deleted = new Set(hashes.map((hash) => hash.toLowerCase()));
  const losing = new Map<string, string>();
  const found: string[] = [];
  for (const torrent of listed) {
    if (!deleted.has(torrent.hash.toLowerCase())) continue;
    found.push(torrent.hash.toLowerCase());
    for (const other of await sharing(torrent, deleted)) losing.set(other.hash, nameOf(other));
  }
  return { names: [...losing.values()], found };
}

/**
 * Marks each decision whose files must stay because another torrent uses them.
 * Removals then run in this order, so of several torrents going together the
 * last one takes the files. A decision qBittorrent can't answer for is left out
 * and counted.
 */
export async function markSharedFiles<D extends { torrent: CleanupTorrent; reason: string; sharedWith?: string }>(
  decisions: D[],
  deletesFiles: (decision: D) => boolean,
  clients: Map<string, QBittorrentClient>,
  listed: CleanupTorrent[],
): Promise<{ decisions: D[]; unknown: number }> {
  const check = createSharedFilesCheck(clients, listed);
  // qBittorrent's order changes between reads, and a preview must match its run.
  const ordered = [...decisions].sort((a, b) => a.torrent.hash.localeCompare(b.torrent.hash));
  const removedBefore = new Set<string>();
  const kept: D[] = [];
  let unknown = 0;
  for (const decision of ordered) {
    if (deletesFiles(decision)) {
      try {
        const sharedWith = await check(decision.torrent, removedBefore);
        kept.push(sharedWith ? keepFilesFor(decision, sharedWith) : decision);
      } catch {
        unknown++;
        continue;
      }
      removedBefore.add(decision.torrent.hash.toLowerCase());
    } else {
      kept.push(decision);
    }
  }
  return { decisions: kept, unknown };
}

export function keepFilesFor<D extends { reason: string; sharedWith?: string }>(decision: D, sharedWith: string): D {
  return { ...decision, sharedWith, reason: `${decision.reason} (files stay: "${sharedWith}" uses them too)` };
}

export function sharedFilesUnknownWarning(count: number): string {
  return `${count} torrent${count === 1 ? '' : 's'} skipped: qBittorrent could not say whether another torrent uses the same files`;
}
