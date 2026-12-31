import { assertPageCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

// The folder scan and the changes require series.manageFiles.
export default async function ManageFilesGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageCapability('series.manageFiles');
  return <>{children}</>;
}
