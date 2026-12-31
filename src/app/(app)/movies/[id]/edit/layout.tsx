import { assertPageAnyCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

// The same rights that show Edit on the movie's page.
export default async function EditGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageAnyCapability(['movies.editMonitoring', 'movies.editTags', 'movies.changePath']);
  return <>{children}</>;
}
