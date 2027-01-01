/// <reference lib="webworker" />

import type {
  PrecacheEntry,
  RuntimeCaching,
  SerwistGlobalConfig,
  SerwistPlugin,
} from 'serwist';
import {
  CacheableResponsePlugin,
  CacheFirst,
  disableNavigationPreload,
  ExpirationPlugin,
  NetworkFirst,
  NetworkOnly,
  Serwist,
  StaleWhileRevalidate,
} from 'serwist';
import { cacheBrowseSnapshot, READONLY_API_NETWORK_FIRST, SNAPSHOT_REVALIDATE, staleBrowseSnapshot } from '@/lib/offline-snapshot';
import { cacheShellResponse, hasMatchingShellNonce, matchingShellResponse } from '@/lib/shell-cache';
import { CANCEL_IMAGE_MESSAGE_TYPE, createImageLoadCancels } from '@/lib/image-load-cancel';
import { isImageResponseCacheable } from '@/lib/image-response-cache-policy';
import { NOTIFICATION_SUBSCRIPTIONS_CHANGED } from '@/lib/notification-subscriptions';
import { pushFetch, pushSubscribe, withPushLock } from '@/lib/push-lock';
import { createUserCacheFence } from '@/lib/sw-user-cache-fence';
import { rejectionLogLevel } from '@/lib/sw-rejection-log-level';
import { CACHE_PAGE_MESSAGE_TYPE, isCacheablePagePath, pageAssetPaths, pageWarmupRequest } from '@/lib/page-warmup';

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope & typeof globalThis;

const cacheValidatedImageResponses: SerwistPlugin = {
  cacheWillUpdate: async ({ response }) => (
    response && isImageResponseCacheable(response) ? response : null
  ),
};

// Moved to a new epoch by every user-scoped clear (a live 401/403 below, and
// the messages at the end of this file), so a response fetched for a session
// that has since ended is not written into the caches cleared for the next
// one. First in each user-scoped cache's plugins.
const userCacheFence = createUserCacheFence();

const imageLoads = createImageLoadCancels();

// Pages this worker run has already kept (see warmPage), so in-app navigation
// does not fetch and scan them again. Forgotten with the user-scoped caches.
const warmedPages = new Set<string>();

function fenceUserCaches(): void {
  userCacheFence.advance();
  warmedPages.clear();
}

const browseSnapshots: SerwistPlugin = {
  cacheWillUpdate: ({ response }) => cacheBrowseSnapshot(response),
  cachedResponseWillBeUsed: async ({ cachedResponse }) => staleBrowseSnapshot(cachedResponse),
  fetchDidSucceed: async ({ response }) => {
    if (response.status === 401 || response.status === 403) {
      fenceUserCaches();
      await caches.delete('api-readonly');
    }
    return response;
  },
};

// A failed image or cross-origin fetch is routine (the server restarting, a
// phone dropping signal, a third-party avatar host). On those routes, answer
// with a network error, which the page sees exactly as it did the strategy's
// rejection, so it is not reported as an unhandled rejection by the listener
// below. Having a handlerDidError plugin keeps Serwist's offline-page fallback
// off these routes, which serve images and cross-origin requests.
const networkErrorOnFailure: SerwistPlugin = {
  handlerDidError: async () => Response.error(),
};

const shellVersion = process.env.NEXT_PUBLIC_SHELL_CACHE_VERSION ?? '';

const matchingBuildShell: SerwistPlugin = {
  cacheWillUpdate: async ({ response }) => {
    const shell = cacheShellResponse(response, shellVersion);
    return shell && await hasMatchingShellNonce(shell) ? shell : null;
  },
  cachedResponseWillBeUsed: async ({ cachedResponse, cacheName, request }) => {
    const shell = matchingShellResponse(cachedResponse, shellVersion);
    if (!shell || await hasMatchingShellNonce(shell)) return shell;
    // A mismatched CSP blocks hydration; evict the shell and let SWR use the network.
    const cache = await caches.open(cacheName);
    await cache.delete(request);
    return null;
  },
  handlerWillRespond: async ({ request, response }) => {
    if (await hasMatchingShellNonce(response)) return response;
    // Retry once with a plain fetch (a preload response, while a registration
    // still has preload on from an earlier worker, skips fetchDidSucceed).
    try {
      const fresh = await fetch(request);
      if (await hasMatchingShellNonce(fresh)) return fresh;
    } catch {}
    return await serwist.matchPrecache('/offline.html') ?? Response.error();
  },
};

// The page-shell cache's rules, for document navigations and for the pages the
// app shell asks to keep (the message handler below). Each strategy gets its
// own array: Serwist appends the offline fallback to a route's plugins.
const pagePlugins = (): SerwistPlugin[] => [
  userCacheFence.plugin,
  matchingBuildShell,
  new CacheableResponsePlugin({ statuses: [200] }),
  new ExpirationPlugin({
    maxEntries: 64,
    maxAgeSeconds: 24 * 60 * 60,
    maxAgeFrom: 'last-used',
  }),
];

// A page opened in the app: a cached copy fetched within the last day is kept
// as it is (no network); anything else is fetched and cached like a
// navigation. The day matters because a page used daily never reaches the
// last-used expiry, and CacheFirst alone would keep its first copy for good.
const pageWarmup = new CacheFirst({ cacheName: 'pages', plugins: pagePlugins() });
const pageRefresh = new NetworkFirst({ cacheName: 'pages', plugins: pagePlugins() });
const PAGE_REFRESH_MS = 24 * 60 * 60 * 1000;

// The document, then the build assets it loads, through their usual routes
// (precache or next-static-assets), which skip anything already cached.
async function warmPage(request: Request, event: ExtendableEvent): Promise<void> {
  const cached = await (await caches.open('pages')).match(request);
  const fetchedAt = Date.parse(cached?.headers.get('date') ?? '');
  const strategy = Date.now() - fetchedAt < PAGE_REFRESH_MS ? pageWarmup : pageRefresh;
  const response = await strategy.handle({ request, event });
  // A redirect (signed out) or an error was not kept; a later visit tries again.
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
    warmedPages.delete(request.url);
    return;
  }
  const assets = pageAssetPaths(await response.text(), self.location.origin);
  await Promise.all(assets.map((path) => (
    serwist.handleRequest({ request: new Request(new URL(path, self.location.origin)), event })?.catch(() => {})
  )));
}

const revalidateLabelledReads: SerwistPlugin = {
  requestWillFetch: async ({ request }) => (
    SNAPSHOT_REVALIDATE.test(new URL(request.url).pathname) ? new Request(request, { cache: 'no-cache' }) : request
  ),
};

const runtimeCaching: RuntimeCaching[] =
  process.env.NODE_ENV !== 'production'
    ? [
        {
          matcher: /.*/i,
          handler: new NetworkOnly(),
        },
      ]
    : [
        {
          // Read-only library/dashboard reads → fresh online, offline last-known-good.
          // networkTimeoutSeconds falls back to cache only if the network stalls.
          // `browseSnapshots` replaced CacheableResponsePlugin here: cacheBrowseSnapshot
          // returns null for any status but 200, so 401/403/3xx are never written. That
          // alone does not make an older cached 200 belong to whoever is signed in now:
          // isolation comes from clearing user-scoped caches on sign-in (login page)
          // and from fetchDidSucceed dropping the whole cache on a live 401/403.
          matcher: ({ sameOrigin, url: { pathname } }) => sameOrigin && READONLY_API_NETWORK_FIRST.test(pathname),
          method: 'GET',
          handler: new NetworkFirst({
            cacheName: 'api-readonly',
            // A stalled read may show a clearly labelled saved snapshot;
            // healthy network responses (including 401/403) stay authoritative.
            networkTimeoutSeconds: 2,
            plugins: [
              userCacheFence.plugin,
              // Calendar, Library Gaps, History: past the browser's own copy (SNAPSHOT_REVALIDATE).
              revalidateLabelledReads,
              browseSnapshots,
              new ExpirationPlugin({
                maxEntries: 128,
                maxAgeSeconds: 5 * 60,
                maxAgeFrom: 'last-fetched',
              }),
            ],
          }),
        },
        {
          // Proxied poster/artwork images. CacheFirst: the URL carries a
          // ?v=<imageCacheGeneration> stamp (src/lib/image.ts), so an admin purge
          // changes every URL and stale entries age out via LRU — no revalidation
          // needed per load. This is what makes posters instant (and available
          // offline) on a cold PWA start instead of a re-download over mobile data.
          // Auth-gated content, so the cache is user-scoped and cleared on logout.
          matcher: ({ sameOrigin, url: { pathname } }) => sameOrigin && pathname.startsWith('/api/image'),
          method: 'GET',
          handler: new CacheFirst({
            cacheName: 'api-images',
            plugins: [
              userCacheFence.plugin,
              imageLoads.plugin,
              // A Redis/accounting bypass is returned with no-store and must
              // remain uncached even though the image bytes were validated.
              cacheValidatedImageResponses,
              networkErrorOnFailure,
              new ExpirationPlugin({
                maxEntries: 750,
                maxAgeSeconds: 7 * 24 * 60 * 60,
                // Fixed from the network fetch, rather than extended on every
                // read, so frequently viewed artwork still refreshes.
                maxAgeFrom: 'last-fetched',
              }),
            ],
          }),
        },
        {
          // Everything else under /api stays network-only (mutations are POST/DELETE
          // and excluded by method anyway; this is the catch-all for non-allowlisted reads).
          matcher: ({ sameOrigin, url: { pathname } }) => sameOrigin && pathname.startsWith('/api/'),
          method: 'GET',
          handler: new NetworkOnly(),
        },
        {
          // RSC (page-data) fetches MUST stay network-only: the payload shape depends
          // on the Next-Router-State-Tree header, so URL-keyed caching would serve a
          // wrong-shaped subtree and corrupt React reconciliation. Instant intra-app
          // nav comes from prefetch + loading.tsx skeletons instead.
          matcher: ({ request, sameOrigin, url: { pathname } }) =>
            sameOrigin && !pathname.startsWith('/api/') && request.headers.get('RSC') === '1',
          method: 'GET',
          handler: new NetworkOnly(),
        },
        {
          // HTML document navigations → SWR so the installed PWA cold-opens the
          // last-seen shell instantly (and offline). The data inside is fetched
          // separately and every API/RSC call independently re-auths, so a revoked
          // session at worst sees a stale shell for one navigation. The invite page
          // is left out: it is only ever opened from a single-use link. Pages
          // reached by in-app navigation are added by the app shell (pageWarmup).
          matcher: ({ request, sameOrigin, url: { pathname } }) =>
            sameOrigin && isCacheablePagePath(pathname) && request.mode === 'navigate',
          method: 'GET',
          handler: new StaleWhileRevalidate({
            cacheName: 'pages',
            plugins: pagePlugins(),
          }),
        },
        {
          matcher: ({ sameOrigin, url: { pathname } }) => sameOrigin && pathname.startsWith('/_next/static/'),
          method: 'GET',
          handler: new CacheFirst({
            cacheName: 'next-static-assets',
            plugins: [
              new ExpirationPlugin({
                // A route loads 30-50 hashed, immutable chunks, so 96 filled after
                // about a third of the app. Every page's initial chunks together
                // are ~300 files, ~8 MB; this is still small beside api-images.
                maxEntries: 300,
                maxAgeSeconds: 7 * 24 * 60 * 60,
                maxAgeFrom: 'last-used',
              }),
            ],
          }),
        },
        {
          matcher: ({ sameOrigin, url: { pathname } }) => sameOrigin && pathname.startsWith('/_next/image'),
          method: 'GET',
          handler: new StaleWhileRevalidate({
            cacheName: 'next-image-assets',
            plugins: [
              networkErrorOnFailure,
              new ExpirationPlugin({
                maxEntries: 96,
                maxAgeSeconds: 24 * 60 * 60,
                maxAgeFrom: 'last-used',
              }),
            ],
          }),
        },
        {
          matcher: /\.(?:png|jpg|jpeg|svg|gif|webp|ico|avif)$/i,
          method: 'GET',
          handler: new StaleWhileRevalidate({
            cacheName: 'static-image-assets',
            plugins: [
              networkErrorOnFailure,
              new ExpirationPlugin({
                maxEntries: 96,
                maxAgeSeconds: 30 * 24 * 60 * 60,
                maxAgeFrom: 'last-used',
              }),
            ],
          }),
        },
        {
          matcher: /\.(?:woff|woff2|ttf|otf)$/i,
          method: 'GET',
          handler: new StaleWhileRevalidate({
            cacheName: 'font-assets',
            plugins: [
              new ExpirationPlugin({
                maxEntries: 12,
                maxAgeSeconds: 7 * 24 * 60 * 60,
                maxAgeFrom: 'last-used',
              }),
            ],
          }),
        },
        {
          matcher: ({ sameOrigin }) => !sameOrigin,
          method: 'GET',
          handler: new NetworkOnly({ plugins: [networkErrorOnFailure] }),
        },
        {
          matcher: /.*/i,
          method: 'GET',
          handler: new NetworkOnly(),
        },
      ];

const serwist = new Serwist({
  // `@serwist/next` auto-globs everything under public/ (incl. offline.html) into
  // __SW_MANIFEST with a file-hash revision, so the offline shell is already
  // precached and available to PrecacheFallbackPlugin (wired via `fallbacks` below).
  // Don't append it manually — a second /offline.html entry with a different
  // revision makes Serwist throw add-to-cache-list-conflicting-entries, the SW
  // never installs, and push notifications break.
  precacheEntries: self.__SW_MANIFEST ?? [],
  skipWaiting: true,
  clientsClaim: true,
  runtimeCaching,
  // Offline fallback for document navigations with no cached entry (e.g. a route
  // never visited before going offline). Only navigations match, so API/asset
  // handlers are unaffected.
  fallbacks: {
    entries: [
      {
        url: '/offline.html',
        matcher: ({ request }) => request.mode === 'navigate',
      },
    ],
  },
});

function logToClients(level: 'debug' | 'info' | 'warn' | 'error', message: string, metadata?: unknown) {
  self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: 'helprr-sw-log', level, message, metadata });
      }
    })
    .catch(() => {});
}

async function notifySubscriptionListChanged(): Promise<void> {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    client.postMessage({ type: NOTIFICATION_SUBSCRIPTIONS_CHANGED });
  }
}

// Pull the live unread count for this device's session and mirror it onto the
// home-screen app icon. Same-origin fetch carries the session cookie, so the
// count is scoped to whoever is signed in here. Feature-detected.
async function updateAppBadge(): Promise<void> {
  const nav = self.navigator as WorkerNavigator & {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  if (!nav.setAppBadge) return;
  // Bound the fetch so a hanging request can't keep the push handler (and thus
  // the service worker) alive via waitUntil.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch('/api/badges', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
    if (!res.ok) {
      // Session expired — clear the stale icon badge instead of leaving it.
      if (res.status === 401 || res.status === 403) await nav.clearAppBadge?.();
      return;
    }
    const data = (await res.json()) as { notifications?: { total?: number } };
    const count = data.notifications?.total ?? 0;
    if (count > 0) await nav.setAppBadge(count);
    else await nav.clearAppBadge?.();
  } catch (error) {
    logToClients('error', 'Service worker app-badge update failed', { error: String(error) });
  } finally {
    clearTimeout(timeout);
  }
}

// Push notification handler. Every push MUST end in showNotification: iOS
// counts a push that displays nothing as a "silent push" and silently revokes
// the subscription after three strikes, so a missing or unparseable payload
// falls back to a generic notification instead of returning early.
self.addEventListener('push', (event) => {
  let data: {
    body?: string;
    tag?: string;
    url?: string;
    title?: string;
    actions?: { action: string; title: string }[];
    data?: Record<string, unknown>;
  } = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch (error) {
      logToClients('error', 'Service worker push payload parse failed', { error: String(error) });
    }
  }
  const options: NotificationOptions = {
    body: data.body ?? 'You have a new notification — open Helprr to see it.',
    icon: '/icons/icon-192.png',
    // White on transparent: Android masks the badge to one colour, and the
    // opaque app icon became a white square in the status bar.
    badge: '/icons/badge-96.png',
    tag: data.tag || 'helprr-notification',
    // Action buttons (Approve/Decline, Retry, Remove from watchlist) render on Android/desktop Chrome.
    // iOS Web Push ignores `actions`, so iPhone users fall back to tapping the
    // notification body, which deep-links straight to the relevant action view.
    data: { url: data.url || '/notifications', ...(data.data ?? {}) },
    ...(data.actions ? { actions: data.actions } : {}),
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(data.title || 'Helprr', options),
      updateAppBadge(),
    ])
  );
});

// Some user agents (notably iOS) periodically rotate the push subscription
// endpoint. Without handling pushsubscriptionchange the old endpoint silently
// dies: the server keeps sending to a dead endpoint and a later manual
// re-subscribe creates a duplicate "device". Re-subscribe with the same VAPID key
// and hand the server BOTH endpoints so it migrates the existing row in place
// (preserving this device's per-event notification preferences).
// The key is runtime config served by the app (session cookie authenticates the
// fetch), so rotation keeps working after the server's key pair changes.
async function fetchVapidPublicKey(): Promise<string | null> {
  try {
    const res = await pushFetch('/api/push/public-key', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const data = await res.json();
    return data.publicKey ?? null;
  } catch {
    return null;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) output[i] = rawData.charCodeAt(i);
  return output;
}

async function rotateSubscription(event: {
  oldSubscription?: PushSubscription | null;
  newSubscription?: PushSubscription | null;
}): Promise<void> {
  try {
    const oldEndpoint = event.oldSubscription?.endpoint;
    let sub = event.newSubscription ?? null;
    if (!sub) {
      let applicationServerKey =
        event.oldSubscription?.options?.applicationServerKey ?? undefined;
      if (!applicationServerKey) {
        const key = await fetchVapidPublicKey();
        if (key) applicationServerKey = urlBase64ToUint8Array(key).buffer as ArrayBuffer;
      }
      if (!applicationServerKey) return;
      sub = await pushSubscribe(self.registration.pushManager, applicationServerKey);
    }
    const json = sub.toJSON();
    if (!json.keys?.p256dh || !json.keys?.auth) return;
    const res = await pushFetch('/api/push/subscribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint: sub.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        oldEndpoint,
      }),
    });
    if (res.ok) await notifySubscriptionListChanged();
  } catch (error) {
    logToClients('error', 'Service worker pushsubscriptionchange failed', { error: String(error) });
  }
}

self.addEventListener('pushsubscriptionchange', (event) => {
  const e = event as ExtendableEvent & {
    oldSubscription?: PushSubscription | null;
    newSubscription?: PushSubscription | null;
  };
  e.waitUntil(withPushLock(() => rotateSubscription(e)));
});

// `url` is the page behind the button that failed: "open the app" on Android
// opened the Dashboard, not the request to try again.
async function confirm(body: string, tag: string, url?: unknown): Promise<void> {
  await self.registration.showNotification('Helprr', {
    body,
    icon: '/icons/icon-192.png',
    // White on transparent: Android masks the badge to one colour, and the
    // opaque app icon became a white square in the status bar.
    badge: '/icons/badge-96.png',
    tag,
    ...(typeof url === 'string' ? { data: { url } } : {}),
  });
}

// Acts on a pending Seerr request straight from the notification (no app open).
// Same-origin fetch carries the helprr-session cookie automatically.
async function handleRequestAction(action: string, pendingId: string, url: unknown): Promise<void> {
  try {
    const res = action === 'approve'
      ? await fetch(`/api/seerr/pending-requests/${pendingId}/approve`, { method: 'POST', credentials: 'include' })
      : await fetch(`/api/seerr/pending-requests/${pendingId}`, { method: 'DELETE', credentials: 'include' });
    await confirm(
      res.ok
        ? action === 'approve' ? 'Request approved' : 'Request declined'
        : 'Could not complete — open the app',
      `request-action-${pendingId}`,
      res.ok ? undefined : url,
    );
  } catch {
    await confirm('Could not complete — open the app', `request-action-${pendingId}`, url);
  }
}

// Re-searches a failed download (Sonarr episode / Radarr movie) from the
// notification. instanceId scopes the search to the right multi-instance server.
async function handleRetryAction(data: Record<string, unknown>): Promise<void> {
  try {
    const source = data.source;
    const qs = data.instanceId ? `?instanceId=${encodeURIComponent(String(data.instanceId))}` : '';
    let ok = false;
    if (source === 'sonarr' && data.episodeId != null) {
      const res = await fetch(`/api/sonarr/command${qs}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'EpisodeSearch', episodeIds: [data.episodeId] }),
      });
      ok = res.ok;
    } else if (source === 'radarr' && data.movieId != null) {
      const res = await fetch(`/api/radarr/command${qs}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'MoviesSearch', movieIds: [data.movieId] }),
      });
      ok = res.ok;
    }
    await confirm(ok ? 'Retry triggered — searching again' : 'Could not retry — open the app', 'retry-action', ok ? undefined : data.url);
  } catch {
    await confirm('Could not retry — open the app', 'retry-action', data.url);
  }
}

// Takes a title that just arrived in the library off the watchlist, from the
// "Now in your library" notification. iOS shows no buttons; its tap opens
// /watchlist?focus=<id>, which offers the same Remove.
async function handleRemoveWatchlistAction(watchlistItemId: string, url: unknown): Promise<void> {
  const tag = `watchlist-remove-${watchlistItemId}`;
  try {
    const res = await fetch(`/api/watchlist/${encodeURIComponent(watchlistItemId)}`, { method: 'DELETE', credentials: 'include' });
    await confirm(res.ok ? 'Removed from watchlist' : 'Could not remove — open the app', tag, res.ok ? undefined : url);
  } catch {
    await confirm('Could not remove — open the app', tag, url);
  }
}

function isSameOrigin(clientUrl: string): boolean {
  try {
    return new URL(clientUrl).origin === self.location.origin;
  } catch {
    return false;
  }
}

function focusOrOpen(url: string): Promise<unknown> {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    for (const client of clients) {
      if (isSameOrigin(client.url) && 'focus' in client) {
        client.focus();
        (client as WindowClient).navigate(url);
        return;
      }
    }
    return self.clients.openWindow(url);
  });
}

// Notification click handler
self.addEventListener('notificationclick', (event) => {
  const data = (event.notification.data ?? {}) as Record<string, unknown>;
  const action = event.action;
  event.notification.close();

  if ((action === 'approve' || action === 'decline') && typeof data.pendingId === 'string') {
    event.waitUntil(handleRequestAction(action, data.pendingId, data.url));
    return;
  }
  if (action === 'retry') {
    event.waitUntil(handleRetryAction(data));
    return;
  }
  if (action === 'removeWatchlist' && typeof data.watchlistItemId === 'string') {
    event.waitUntil(handleRemoveWatchlistAction(data.watchlistItemId, data.url));
    return;
  }

  const url = typeof data.url === 'string' ? data.url : '/dashboard';
  event.waitUntil(focusOrOpen(url));
});

self.addEventListener('error', (event) => {
  logToClients('error', event.message || 'Service worker error', {
    filename: event.filename,
    lineno: event.lineno,
    colno: event.colno,
  });
});

self.addEventListener('unhandledrejection', (event) => {
  logToClients(rejectionLogLevel(event.reason), 'Service worker unhandled rejection', { reason: String(event.reason) });
});

// Clear user-scoped caches on logout so the next person to sign in on this
// installed PWA never sees the previous user's cached shell or read data. Asset
// caches (static/image/font) are user-agnostic and intentionally kept.
// api-images holds auth-gated posters, so it's user-scoped too.
const USER_SCOPED_CACHES = ['pages', 'api-readonly', 'api-images'];
self.addEventListener('message', (event) => {
  const type = (event.data as { type?: string } | undefined)?.type;
  // A page clearing the caches itself asks for the fence first, and waits for this answer.
  if (type === 'helprr-fence-user-caches') {
    fenceUserCaches();
    event.ports[0]?.postMessage({ ok: true });
    return;
  }
  if (type === CANCEL_IMAGE_MESSAGE_TYPE) {
    imageLoads.cancel((event.source as Client | null)?.id, (event.data as { urls?: unknown }).urls);
    return;
  }
  if (type === CACHE_PAGE_MESSAGE_TYPE) {
    const request = pageWarmupRequest((event.data as { url?: unknown }).url, self.location.origin);
    if (!request || warmedPages.has(request.url)) return;
    warmedPages.add(request.url);
    // Offline or a server error: the page stays uncached, and a later visit tries again.
    event.waitUntil(warmPage(request, event).catch(() => { warmedPages.delete(request.url); }));
    return;
  }
  if (type === 'helprr-clear-user-caches') {
    const replyPort = event.ports[0];
    fenceUserCaches();
    event.waitUntil(
      Promise.all(USER_SCOPED_CACHES.map((name) => caches.delete(name)))
        .then(() => {
          replyPort?.postMessage({ ok: true });
          return logToClients('info', 'Cleared user-scoped caches on logout');
        })
        .catch((error) => {
          replyPort?.postMessage({ ok: false });
          return logToClients('error', 'Cache clear failed', { error: String(error) });
        })
    );
  }
});

// Navigation preload stays off. After a cached page is served, WebKit cancels the
// preload request and Serwist's wait on event.preloadResponse never settles, so
// the worker keeps an unfinished fetch event and the next one stays "waiting"
// (skipWaiting included) until the app is force-quit. The flag lives on the
// registration, so turn off what earlier workers left on rather than just not
// enabling it. Cached pages are instant without it.
disableNavigationPreload();

serwist.addEventListeners();
