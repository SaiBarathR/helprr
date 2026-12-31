import { assertPageAnyCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

// The same rights that show Edit on the artist's page.
export default async function EditGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageAnyCapability(['music.editMonitoring', 'music.editTags', 'music.changePath']);
  return <>{children}</>;
}
