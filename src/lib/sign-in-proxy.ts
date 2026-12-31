// A proxy in front of Helprr that asks for its own sign-in (Authelia, Cloudflare
// Access) answers a request whose session there has ended with a redirect to its own
// site. The browser blocks that for a fetch, which then fails as if offline.

const OPENED_KEY = 'helprr-sign-in-proxy-opened';
let checking: Promise<boolean> | null = null;
let leaving = false;

function onLeaving() {
  leaving = true;
  // Still here then: a download, or "Stay" on a page's "Leave site?" question.
  setTimeout(() => { leaving = false; }, 5000);
}

/** After a fetch failed: whether the proxy wants a sign-in. One check at a time. */
export function signInProxyAsks(send: typeof fetch = fetch): Promise<boolean> {
  if (navigator.onLine === false) return Promise.resolve(false);
  window.addEventListener('beforeunload', onLeaving);
  // The health check is public and never redirects, so a redirect there is the proxy's.
  return (checking ??= send('/api/health', {
    cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(5_000),
  })
    .then((response) => response.type === 'opaqueredirect', () => false)
    .finally(() => { checking = null; }));
}

/** False just after openSignInProxy: a proxy that redirects only the API must not cause a reload loop. */
export function mayOpenSignInProxy(): boolean {
  try {
    return Date.now() - Number(sessionStorage.getItem(OPENED_KEY)) > 60_000;
  } catch {
    return false;
  }
}

/**
 * Loads this page again, so the proxy can show its sign-in and come back here. Without
 * the saved pages, or the service worker would answer and the proxy never be asked.
 */
export function openSignInProxy(): void {
  try {
    sessionStorage.setItem(OPENED_KEY, String(Date.now()));
  } catch {
    // mayOpenSignInProxy refuses then too; a tap on Sign in may still reload.
  }
  const reload = () => {
    // A tapped link that also failed is loading its own page: the proxy asks there.
    if (leaving) {
      sessionStorage.removeItem(OPENED_KEY);
      return;
    }
    window.removeEventListener('beforeunload', onLeaving);
    window.location.reload();
  };
  if ('caches' in window) caches.delete('pages').then(reload, reload);
  else reload();
}
