import { assertPageCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

export default async function MusicListGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageCapability('music.view');
  return <>{children}</>;
}
