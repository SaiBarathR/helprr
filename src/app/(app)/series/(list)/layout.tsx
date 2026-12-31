import { assertPageCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

export default async function SeriesListGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageCapability('series.view');
  return <>{children}</>;
}
