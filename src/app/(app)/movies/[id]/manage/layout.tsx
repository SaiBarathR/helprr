import { assertPageCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

// The folder scan and the changes require movies.manageFiles.
export default async function ManageFilesGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageCapability('movies.manageFiles');
  return <>{children}</>;
}
