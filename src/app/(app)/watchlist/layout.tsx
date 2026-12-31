import { assertPageCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

export default async function WatchlistGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageCapability('watchlist.view');
  return <>{children}</>;
}
