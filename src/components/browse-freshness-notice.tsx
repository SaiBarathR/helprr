'use client';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { getBrowseFreshness, subscribeBrowseFreshness } from '@/lib/browse-freshness';
import { formatTime } from '@/lib/date-format';

const RECOVERY_CHECK_MS = 10_000;
// A slow app's data can stay a saved copy while the server is fine: do not ask for
// a page's data over and over.
const RECOVERY_PAUSE_MS = 5 * 60_000;

export function BrowseFreshnessNotice({ onRetry, onRecovered }: { onRetry: () => void; onRecovered: () => void }) {
  // Only the open page's saved copies; the pathname re-reads them on navigation.
  const pathname = usePathname();
  const getSnapshot = useCallback(() => getBrowseFreshness(pathname ?? undefined), [pathname]);
  const at = useSyncExternalStore(subscribeBrowseFreshness, getSnapshot, () => 0);
  const shown = at > 0;
  const recovered = useRef(onRecovered);
  const lastRecovery = useRef<{ pathname: string | null; at: number }>({ pathname: null, at: 0 });
  useEffect(() => { recovered.current = onRecovered; }, [onRecovered]);
  // A server that was only restarting (an update) fires no `online` event, so an
  // open page kept its saved data until someone touched it. Once the server answers,
  // ask again. Not on an edit page: new data would replace what is being typed.
  useEffect(() => {
    if (!shown || pathname?.endsWith('/edit')) return;
    let stopped = false;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      let up = false;
      if (navigator.onLine && document.visibilityState !== 'hidden') {
        request = new AbortController();
        const limit = setTimeout(() => request?.abort(), 5_000);
        up = await fetch('/api/health', { cache: 'no-store', signal: request.signal }).then((res) => res.ok, () => false);
        clearTimeout(limit);
      }
      if (stopped) return;
      if (up) {
        lastRecovery.current = { pathname, at: Date.now() };
        recovered.current();
      }
      timer = setTimeout(() => void check(), up ? RECOVERY_PAUSE_MS : RECOVERY_CHECK_MS);
    };
    const last = lastRecovery.current;
    const pause = last.pathname === pathname ? last.at + RECOVERY_PAUSE_MS - Date.now() : 0;
    timer = setTimeout(() => void check(), Math.max(RECOVERY_CHECK_MS, pause));
    return () => {
      stopped = true;
      clearTimeout(timer);
      request?.abort();
    };
  }, [shown, pathname]);
  if (!at) return null;
  return <BrowseFreshnessBanner at={at} onRetry={onRetry} />;
}

/**
 * A pill fixed just above the bottom tab bar (and the now-playing or a floating
 * action bar), so it stays in view however far the page is scrolled: in the
 * page flow at the top of <main>, Calendar's jump to today scrolled it ~950px
 * out of sight on an offline start, and nothing on screen said the data was
 * old. Toasts come from the top on a phone, so this spot is free; while it
 * shows, <main> adds its height to the bottom padding (globals.css,
 * --browse-notice-clearance) so the page's last row stays clear of it.
 */
export function BrowseFreshnessBanner({ at, onRetry }: { at: number; onRetry: () => void }) {
  return <div
    className="pointer-events-none fixed right-0 z-30 flex justify-center"
    style={{
      left: 'var(--app-main-left, 0px)',
      // Out of <main>'s flow, so it keeps clear of a landscape notch itself;
      // the bottom inset is inside --footer-height.
      paddingLeft: 'max(0.75rem, env(safe-area-inset-left, 0px))',
      paddingRight: 'max(0.75rem, env(safe-area-inset-right, 0px))',
      // Above the bars, and above the mini video player when one floats in the corner.
      bottom: 'calc(var(--footer-height) + var(--player-bar-height, 0px) + var(--floating-bar-clearance, 0px) + var(--mini-player-clearance, 0px) + 8px)',
    }}
  >
    <root-mark name="browse-notice" />
    <div role="status" className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full bg-amber-950 pl-4 text-xs text-amber-100 shadow-lg"
      style={{ position: 'relative' }}>
      <span className="min-w-0">Showing saved browse data from {formatTime(at)}. Updates are unavailable.</span>
      <button type="button" className="underline pr-3" style={{ minHeight: 44, minWidth: 44, flexShrink: 0 }} onClick={onRetry}>Retry</button>
    </div>
  </div>;
}
