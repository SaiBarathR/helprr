import { assertPageCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

// Adding a torrent requires torrents.add.
export default async function AddTorrentGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageCapability('torrents.add');
  return <>{children}</>;
}
