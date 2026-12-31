import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { NAV_ITEMS, navItemAllowed } from '@/lib/nav-config';
import { getAppShellServiceFlags } from '@/lib/app-shell-services';
import { HomeRedirect } from './home-redirect';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const [user, serviceFlags] = await Promise.all([getCurrentUser(), getAppShellServiceFlags()]);
  if (!user) redirect('/login');

  // The default page is saved on the device, so it can name a section this
  // person may not open (their permissions changed, or someone else signed in).
  const allowed = NAV_ITEMS.filter((item) => navItemAllowed(item, (cap) => can(user, cap), serviceFlags));
  return <HomeRedirect allowedNavItems={allowed.map((item) => item.id)} />;
}
