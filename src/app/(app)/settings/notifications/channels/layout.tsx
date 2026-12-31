import { assertPageCapability } from '@/lib/page-guard';

export const dynamic = 'force-dynamic';

export default async function NotificationChannelsGuardLayout({ children }: { children: React.ReactNode }) {
  await assertPageCapability('settings.notifications');
  return <>{children}</>;
}
