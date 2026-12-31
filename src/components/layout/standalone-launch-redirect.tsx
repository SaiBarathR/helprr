'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { useAppRouter as useRouter } from '@/components/layout/navigation-provider';
import { hasCapability, useMe } from '@/components/permission-provider';
import { navItemAllowed, resolveDefaultPageHref } from '@/lib/nav-config';
import { useUIStore } from '@/lib/store';

function detectStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;

  const iosStandalone = (
    window.navigator as Navigator & { standalone?: boolean }
  ).standalone === true;
  const mediaStandalone = window.matchMedia('(display-mode: standalone)').matches;

  return iosStandalone || mediaStandalone;
}

/**
 * Redirect old installed PWAs that still open at /dashboard to the configured default page.
 *
 * Runs once on initial app-shell load in standalone mode, so normal in-app navigation to
 * Dashboard is unaffected.
 */
export function StandaloneLaunchRedirect() {
  const router = useRouter();
  const pathname = usePathname();
  const me = useMe();
  const navOrder = useUIStore((s) => s.navOrder);
  const disabledNavItems = useUIStore((s) => s.disabledNavItems);
  const defaultPage = useUIStore((s) => s.defaultPage);
  const hydrated = useUIStore((s) => s.hasHydrated);
  const standaloneMode = detectStandaloneMode();

  const hasCheckedInitialLaunch = useRef(false);

  useEffect(() => {
    if (hasCheckedInitialLaunch.current) return;
    if (!hydrated) return;

    hasCheckedInitialLaunch.current = true;

    // Only the initial /dashboard launch is redirected; share-target and
    // protocol-handler launches open directly on /share or /protocol and are
    // left untouched by the pathname check below.
    if (!standaloneMode || pathname !== '/dashboard') return;

    const targetHref = resolveDefaultPageHref({
      defaultPage,
      navOrder,
      disabledNavItems,
      isAllowed: (item) => navItemAllowed(item, (cap) => hasCapability(me, cap), me),
    });

    if (targetHref !== '/dashboard') {
      router.replace(targetHref);
    }
  }, [defaultPage, disabledNavItems, hydrated, me, navOrder, pathname, router, standaloneMode]);

  return null;
}
