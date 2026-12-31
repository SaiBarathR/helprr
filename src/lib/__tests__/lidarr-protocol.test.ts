import { expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { create: () => ({ get }) } }));

import { LidarrClient } from '@/lib/lidarr-client';

// The search page shows seeders and links only for protocol "torrent", as Sonarr and Radarr name it.
it.each([
  ['TorrentDownloadProtocol', 'torrent'],
  ['UsenetDownloadProtocol', 'usenet'],
  ['torrent', 'torrent'],
])('Lidarr releases and download clients with protocol %s say %s', async (sent, shown) => {
  get.mockResolvedValue({ data: [{ guid: 'g', id: 1, protocol: sent, seeders: 9 }] });
  const client = new LidarrClient('http://lidarr.local', 'key');
  expect(await client.getReleases({ albumId: 2 })).toMatchObject([{ protocol: shown, seeders: 9 }]);
  expect(await client.getDownloadClients()).toMatchObject([{ protocol: shown }]);
});
