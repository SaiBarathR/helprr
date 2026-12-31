'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useMe, type MePayload } from '@/components/permission-provider';
import { REQUEST_REFUSED } from '@/lib/query-client';

const RECHECK_MS = 10_000;

const accessOf = (me: Pick<MePayload, 'role' | 'capabilities'> | null) => JSON.stringify([me?.role, me?.capabilities]);

/**
 * The server renders this user's access into the shell once per page load, so
 * an app left open would keep the old menu and buttons after an admin changes
 * it. Asks again when the app comes back to the front or a request is refused,
 * and has the shell rendered anew only when the access really differs.
 */
export function AccessRefresh() {
  const router = useRouter();
  const access = accessOf(useMe());
  const shown = useRef(access);
  useEffect(() => {
    shown.current = access;
  }, [access]);
  useEffect(() => {
    let checkedAt = 0;
    const check = async () => {
      if (document.visibilityState === 'hidden' || Date.now() - checkedAt < RECHECK_MS) return;
      checkedAt = Date.now();
      try {
        const res = await fetch('/api/me', { cache: 'no-store' });
        if (res.ok && accessOf((await res.json()) as MePayload) !== shown.current) router.refresh();
      } catch {
        // Offline: the next return asks again.
      }
    };
    const onChange = () => void check();
    document.addEventListener('visibilitychange', onChange);
    window.addEventListener(REQUEST_REFUSED, onChange);
    return () => {
      document.removeEventListener('visibilitychange', onChange);
      window.removeEventListener(REQUEST_REFUSED, onChange);
    };
  }, [router]);
  return null;
}
