'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useUIStore } from '@/lib/store';
import { resolveDefaultPageHref, type NavItemId } from '@/lib/nav-config';

// An in-app redirect waits for the server. On a connection that accepts the
// request and never answers, that left the launch screen blank for good.
const STALLED_REDIRECT_MS = 3000;

/**
 * Client component that performs a client-side redirect to the user's configured default page.
 *
 * After persisted UI preferences hydrate, resolves the effective default route from navigation
 * settings and redirects there.
 *
 * @param allowedNavItems - The sections this person may open.
 * @returns The rendered React node — always `null`.
 */
export function HomeRedirect({ allowedNavItems }: { allowedNavItems: NavItemId[] }) {
  const router = useRouter();
  const navOrder = useUIStore((s) => s.navOrder);
  const disabledNavItems = useUIStore((s) => s.disabledNavItems);
  const defaultPage = useUIStore((s) => s.defaultPage);
  const hydrated = useUIStore((s) => s.hasHydrated);

  useEffect(() => {
    if (!hydrated) return;
    const href = resolveDefaultPageHref({
      defaultPage,
      navOrder,
      disabledNavItems,
      isAllowed: (item) => allowedNavItems.includes(item.id),
    });
    router.replace(href);
    // A full page load, which the service worker answers from its saved copy.
    const stalled = setTimeout(() => window.location.replace(href), STALLED_REDIRECT_MS);
    return () => clearTimeout(stalled);
  }, [allowedNavItems, defaultPage, disabledNavItems, hydrated, navOrder, router]);

  return null;
}
