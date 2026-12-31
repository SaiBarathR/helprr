import { assertPageAnyCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

export default async function JellyfinGuardLayout({ children }: { children: React.ReactNode }) {
  // Active streams and analytics can be given without the library.
  await assertPageAnyCapability(['jellyfin.view', 'jellyfin.sessions', 'jellyfin.stats']);
  return <>{children}</>;
}
