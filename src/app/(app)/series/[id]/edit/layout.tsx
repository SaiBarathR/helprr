import { assertPageAnyCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

// The same rights that show Edit on the series' page.
export default async function EditGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageAnyCapability(['series.editMonitoring', 'series.editTags', 'series.changePath']);
  return <>{children}</>;
}
