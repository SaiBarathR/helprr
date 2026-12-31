import { describe, expect, it, vi } from 'vitest';
import type { QBittorrentClient } from '@/lib/qbittorrent-client';
import { createSharedFilesCheck, torrentsLosingFiles } from './shared-files';
import type { CleanupTorrent } from './types';

const torrent = (hash: string, content_path: string, extra: Partial<CleanupTorrent> = {}) =>
  ({ hash, name: hash, save_path: '/data', content_path, qbitInstanceId: 'q1', ...extra }) as CleanupTorrent;

function check(torrents: CleanupTorrent[], files: Record<string, string[]>) {
  const getTorrentFiles = vi.fn(async (hash: string) => files[hash].map((name) => ({ name })));
  const client = { getTorrentFiles } as unknown as QBittorrentClient;
  return { getTorrentFiles, sharedWith: createSharedFilesCheck(new Map([['q1', client], ['q2', client]]), torrents) };
}

describe('createSharedFilesCheck', () => {
  it('finds a torrent holding one file of a bigger one, and the other way round', async () => {
    const pack = torrent('pack', '/data/Show');
    const episode = torrent('episode', '/data/Show/e1.mkv');
    const { sharedWith } = check([pack, episode], { pack: ['Show/e1.mkv', 'Show/e2.mkv'], episode: ['Show/e1.mkv'] });
    await expect(sharedWith(pack)).resolves.toBe('episode');
    await expect(sharedWith(episode)).resolves.toBe('pack');
  });

  it('asks for no files when no path overlaps, a longer name included', async () => {
    const one = torrent('one', '/data/Movie');
    const { sharedWith, getTorrentFiles } = check([one, torrent('two', '/data/Movie 2')], {});
    await expect(sharedWith(one)).resolves.toBeNull();
    expect(getTorrentFiles).not.toHaveBeenCalled();
  });

  it('does not take a torrent without its own folder for one using everything beside it', async () => {
    const loose = torrent('loose', '/data');
    const { sharedWith, getTorrentFiles } = check([loose, torrent('movie', '/data/Movie'), torrent('single', '/data/a.mkv')], { loose: ['a.mkv', 'b.mkv'], single: ['a.mkv'] });
    await expect(sharedWith(loose)).resolves.toBe('single');
    expect(getTorrentFiles).not.toHaveBeenCalledWith('movie');
  });

  it('keeps an unfinished copy in the temporary folder apart', async () => {
    const done = torrent('done', '/data', { download_path: '/data/temp' });
    const unfinished = torrent('unfinished', '/data/temp/Movie', { download_path: '/data/temp' });
    const { sharedWith } = check([done, unfinished], { done: ['Movie/movie.mkv', 'x.mkv'], unfinished: ['Movie/movie.mkv'] });
    await expect(sharedWith(unfinished)).resolves.toBeNull();
    await expect(sharedWith(done)).resolves.toBeNull();
  });

  it('finds a finished copy whose folder is inside the temporary one', async () => {
    const folders = { save_path: '/data/complete', download_path: '/data' };
    const one = torrent('one', '/data/complete/Movie', folders);
    const two = torrent('two', '/data/complete/Movie', { save_path: '/data/complete' });
    const { sharedWith } = check([one, two], { one: ['Movie/movie.mkv'], two: ['Movie/movie.mkv'] });
    await expect(sharedWith(one)).resolves.toBe('two');
    await expect(sharedWith(two)).resolves.toBe('one');
  });

  it('compares within one qBittorrent only', async () => {
    const here = torrent('here', '/data/Movie');
    const { sharedWith } = check([here, torrent('there', '/data/Movie', { qbitInstanceId: 'q2' })], {});
    await expect(sharedWith(here)).resolves.toBeNull();
  });
});

describe('torrentsLosingFiles', () => {
  const listed = [torrent('a', '/data/Movie'), torrent('b', '/data/Movie'), torrent('c', '/data/Movie/movie.mkv'), torrent('d', '/data/Other')];
  const client = {
    getTorrents: async () => listed,
    getTorrentFiles: async (hash: string) => (hash === 'd' ? [{ name: 'Other/x.mkv' }] : [{ name: 'Movie/movie.mkv' }]),
  } as unknown as QBittorrentClient;

  it('names every other torrent once, and none that is deleted too', async () => {
    await expect(torrentsLosingFiles(client, ['A'])).resolves.toEqual({ names: ['b', 'c'], found: ['a'] });
    await expect(torrentsLosingFiles(client, ['a', 'b'])).resolves.toEqual({ names: ['c'], found: ['a', 'b'] });
    await expect(torrentsLosingFiles(client, ['a', 'b', 'c', 'd'])).resolves.toEqual({ names: [], found: ['a', 'b', 'c', 'd'] });
    await expect(torrentsLosingFiles(client, ['gone'])).resolves.toEqual({ names: [], found: [] });
  });

  it('does not answer when qBittorrent cannot', async () => {
    const broken = { ...client, getTorrentFiles: async () => { throw new Error('offline'); } } as unknown as QBittorrentClient;
    await expect(torrentsLosingFiles(broken, ['a'])).rejects.toThrow('offline');
  });
});
