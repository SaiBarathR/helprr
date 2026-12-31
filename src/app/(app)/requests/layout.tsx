import { assertPageCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

export default async function RequestsGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageCapability('requests.view');
  return <>{children}</>;
}
