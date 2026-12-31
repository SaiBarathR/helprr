// After a deploy, an open PWA still runs the old JS. When it lazy-loads a
// chunk the new server no longer has, React's "Try again" re-imports the same
// missing file forever; only a full reload picks up the new build.

const AUTO_RELOAD_KEY = 'helprr:chunk-reload';
const AUTO_RELOAD_WINDOW_MS = 30_000;

export function isChunkLoadError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return (
    name === 'ChunkLoadError' ||
    (typeof message === 'string' &&
      /Loading (CSS )?chunk \S+ failed|Failed to load chunk|Failed to fetch dynamically imported module|Importing a module script failed/i
        .test(message))
  );
}

// Automatic reloads run at most once per window in this tab, so a chunk that is
// really gone cannot loop (even through a redirect to another path). Without
// session storage there is no guard, so skip.
function claimAutoReload(): boolean {
  try {
    const age = Date.now() - Number(globalThis.sessionStorage.getItem(AUTO_RELOAD_KEY));
    if (age >= 0 && age < AUTO_RELOAD_WINDOW_MS) return false;
    globalThis.sessionStorage.setItem(AUTO_RELOAD_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

function clearPagesAndReload(): void {
  const reload = () => globalThis.location.reload();
  if (!('caches' in globalThis)) {
    reload();
    return;
  }
  void globalThis.caches.delete('pages').then(reload, reload);
}

// navigator.onLine stays true on Wi-Fi with no route to the server. A chunk
// that failed there is not a new deploy, and wiping the saved page shells would
// lose the offline start, so an automatic reload first checks the server answers.
async function serverAnswers(): Promise<boolean> {
  try {
    const res = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * For an error boundary to call on its own (no tap): when `error` is a chunk
 * load failure and the device is online, drops the cached page shell and
 * reloads once the server answers, at most once per window in this tab.
 * Returns true when that check was started.
 */
export function reloadForChunkLoadError(error: unknown): boolean {
  if (!isChunkLoadError(error) || !globalThis.navigator.onLine) return false;
  if (!claimAutoReload()) return false;
  void serverAnswers().then((answers) => {
    if (answers) clearPagesAndReload();
  });
  return true;
}

/**
 * For a tap on Retry: reloads (dropping the cached page shell) when `error` is a
 * chunk load failure, the device is online and the server answers, which picks
 * up a new deploy's chunks. Resolves false otherwise, so the caller retries in
 * place. No loop guard: it only runs when tapped.
 */
export async function reloadWhenServerAnswers(error: unknown): Promise<boolean> {
  if (!isChunkLoadError(error) || !globalThis.navigator.onLine) return false;
  if (!(await serverAnswers())) return false;
  clearPagesAndReload();
  return true;
}

/**
 * Written to run on its own: THEME_BOOTSTRAP_SCRIPT carries its source, so it
 * may use nothing from this module.
 *
 * A code file in the page's own markup that fails to load left the page stuck
 * with nothing to press. A shared one: React never starts, so the page is only
 * a picture. The page's own: webpack finds the failed <script>, and waits two
 * minutes for its load or error event, which has already been. So this does
 * what reloadForChunkLoadError does, once the page's load event comes. It never
 * comes after a tap on a link or on the browser's Stop, which cancel files too.
 * Files that webpack itself asks for (data-webpack) report their own errors.
 */
function reloadForFailedPageScript(key: string, windowMs: number) {
  const started = Date.now();
  let failed = false;
  const isPageScript = (target: EventTarget | null): target is HTMLScriptElement =>
    target instanceof HTMLScriptElement && target.src.includes('/_next/static/') && !target.hasAttribute('data-webpack');
  const onError = (event: Event) => { if (isPageScript(event.target)) failed = true; };
  window.addEventListener('error', onError, true);
  window.addEventListener('load', () => {
    window.removeEventListener('error', onError, true);
    // This script waits for the stylesheets, so a file may have failed before
    // the listener was there. The browser's own record still has it.
    const requests = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const didFail = (request: PerformanceResourceTiming) =>
      request.responseStatus >= 400 || (request.responseStatus === 0 && request.decodedBodySize === 0);
    for (const script of document.querySelectorAll('script[src]')) {
      if (!isPageScript(script)) continue;
      const own = requests.filter((request) => request.name === script.src);
      if (own.length > 0 && own.every(didFail)) failed = true;
    }
    if (!failed || !navigator.onLine) return;
    try {
      // From this page's start: a file can take longer than the window to fail.
      if (Math.abs(started - Number(sessionStorage.getItem(key))) < windowMs) return;
      sessionStorage.setItem(key, String(Date.now()));
    } catch {
      return;
    }
    // A link tapped while the server is asked wins over the reload.
    let leaving = false;
    window.addEventListener('beforeunload', () => { leaving = true; });
    const reload = () => { if (!leaving) location.reload(); };
    fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5_000) }).then((response) => {
      if (!response.ok) return;
      if ('caches' in window) caches.delete('pages').then(reload, reload);
      else reload();
    }, () => undefined);
  }, { once: true });
}

/** In THEME_BOOTSTRAP_SCRIPT, the first script to run. */
export const PAGE_SCRIPT_RECOVERY = `(${reloadForFailedPageScript})(${JSON.stringify(AUTO_RELOAD_KEY)},${AUTO_RELOAD_WINDOW_MS});`;
