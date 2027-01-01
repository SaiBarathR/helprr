import { SESSION_ENDED_HEADER } from '@/lib/session-policy';

const USER_SCOPED_CACHE_NAMES = ['pages', 'api-readonly', 'api-images'] as const;
const CLEAR_USER_CACHES_MESSAGE = { type: 'helprr-clear-user-caches' } as const;
const FENCE_USER_CACHES_MESSAGE = { type: 'helprr-fence-user-caches' } as const;
// The fence only narrows a race, so a worker that does not answer in time
// does not hold up the clear itself.
const CACHE_FENCE_TIMEOUT_MS = 1_000;
const AUTH_BOUNDARY_CHANNEL_NAME = 'helprr-authentication-boundary';
const AUTH_BOUNDARY_STORAGE_KEY = 'helprr:authentication-boundary';
const AUTH_BOUNDARY_MESSAGE_TYPE = 'helprr-authentication-boundary';
const CACHE_CLEAR_TIMEOUT_MS = 5_000;
const SESSION_LOGOUT_TIMEOUT_MS = 5_000;

let authBoundaryChannel: BroadcastChannel | null = null;

interface AuthenticationBoundaryMessage {
  type: typeof AUTH_BOUNDARY_MESSAGE_TYPE;
  id: string;
}

export type SessionLogoutResult = 'success' | 'failed' | 'indeterminate';

function getAuthBoundaryChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (authBoundaryChannel) return authBoundaryChannel;
  try {
    return (authBoundaryChannel = new BroadcastChannel(AUTH_BOUNDARY_CHANNEL_NAME));
  } catch {
    return null;
  }
}

function authenticationBoundaryId(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // An opaque uniqueness token is enough; this is not a security credential.
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function parseAuthenticationBoundaryMessage(
  value: unknown,
): AuthenticationBoundaryMessage | null {
  if (!value || typeof value !== 'object') return null;
  const message = value as { type?: unknown; id?: unknown };
  if (
    message.type !== AUTH_BOUNDARY_MESSAGE_TYPE
    || typeof message.id !== 'string'
    || message.id.length === 0
    || message.id.length > 256
  ) {
    return null;
  }
  return {
    type: AUTH_BOUNDARY_MESSAGE_TYPE,
    id: message.id,
  };
}

export function broadcastAuthenticationBoundary(): void {
  if (typeof window === 'undefined') return;
  const message: AuthenticationBoundaryMessage = {
    type: AUTH_BOUNDARY_MESSAGE_TYPE,
    id: authenticationBoundaryId(),
  };
  const channel = getAuthBoundaryChannel();
  if (channel) {
    try {
      channel.postMessage(message);
    } catch {
      // The storage transport below remains available.
    }
  }
  // Always publish to both transports. Browser privacy modes and mixed-version
  // tabs can make BroadcastChannel available in one realm but not another.
  try {
    window.localStorage.setItem(AUTH_BOUNDARY_STORAGE_KEY, JSON.stringify(message));
  } catch {
    // Cache clearing still protects future navigations in this tab.
  }
}

export function subscribeToAuthenticationBoundaries(
  onBoundary: () => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const channel = getAuthBoundaryChannel();
  const seenIds = new Set<string>();
  const deliver = (value: unknown) => {
    const message = parseAuthenticationBoundaryMessage(value);
    if (!message || seenIds.has(message.id)) return;
    seenIds.add(message.id);
    // Bound memory even if a realm remains open through many authentication
    // changes. Removing the oldest entry is sufficient for transport dedupe.
    if (seenIds.size > 32) {
      const oldest = seenIds.values().next().value;
      if (oldest) seenIds.delete(oldest);
    }
    onBoundary();
  };
  const channelListener = (event: MessageEvent<unknown>) => deliver(event.data);
  const storageListener = (event: StorageEvent) => {
    if (event.key !== AUTH_BOUNDARY_STORAGE_KEY || !event.newValue) return;
    try {
      deliver(JSON.parse(event.newValue));
    } catch {
      // Ignore malformed or unrelated storage events.
    }
  };

  channel?.addEventListener('message', channelListener);
  window.addEventListener('storage', storageListener);
  return () => {
    channel?.removeEventListener('message', channelListener);
    window.removeEventListener('storage', storageListener);
  };
}

const sessionEndListeners = new Set<() => void>();

/** QueryProvider registers here to run the boundary when this tab's session ends. */
export function subscribeToSessionEnd(onSessionEnd: () => void): () => void {
  sessionEndListeners.add(onSessionEnd);
  return () => {
    sessionEndListeners.delete(onSessionEnd);
  };
}

/** Set just before leaving for Login after deleting your own account; Login reads it once. */
export const ACCOUNT_DELETED_KEY = 'helprr:account-deleted';

/**
 * This browser's own session has ended: Account sign-out, or revoking the
 * current session from Sessions. Tells other tabs, then hands over to
 * QueryProvider, which replaces the whole app with a neutral screen, clears the
 * query cache and the user-scoped caches, and only then opens Login. It does
 * not depend on the page that called it staying mounted.
 */
export function endSessionInThisBrowser(): void {
  if (typeof window === 'undefined') return;
  broadcastAuthenticationBoundary();
  if (sessionEndListeners.size === 0) {
    // Outside the app shell; Login clears the caches before signing in again.
    window.location.replace('/login');
    return;
  }
  for (const listener of [...sessionEndListeners]) listener();
}

// Set when signing out could not be confirmed. The cookie is out of reach of
// scripts, so without this the browser shows Login, and the next person to open
// Helprr with a connection is signed in as the one who left.
const SIGN_OUT_PENDING_KEY = 'helprr:sign-out-pending';

export function signOutPending(): boolean {
  try {
    return window.localStorage.getItem(SIGN_OUT_PENDING_KEY) !== null;
  } catch {
    return false;
  }
}

export function rememberPendingSignOut(): void {
  try {
    window.localStorage.setItem(SIGN_OUT_PENDING_KEY, '1');
  } catch {
    // Private mode: the session then ends when it expires.
  }
}

/** Signed out for certain, or a new session took the old one's place. */
export function forgetPendingSignOut(): void {
  try {
    window.localStorage.removeItem(SIGN_OUT_PENDING_KEY);
  } catch {
    // Unreadable storage never held it.
  }
}

let finishingSignOut: Promise<void> | null = null;

/**
 * Login signs out again first when the last attempt could not be confirmed. A
 * retry only ever forgets: by its end another tab may have signed someone in.
 */
export function finishPendingSignOut(): Promise<void> {
  if (!signOutPending()) return Promise.resolve();
  finishingSignOut ??= sendSessionLogout().then((result) => {
    if (result === 'success') forgetPendingSignOut();
    finishingSignOut = null;
  });
  return finishingSignOut;
}

export async function requestSessionLogout(): Promise<SessionLogoutResult> {
  const result = await sendSessionLogout();
  if (result === 'success') forgetPendingSignOut();
  if (result === 'indeterminate') rememberPendingSignOut();
  return result;
}

async function sendSessionLogout(): Promise<SessionLogoutResult> {
  if (typeof window === 'undefined') return 'failed';

  const controller = new AbortController();
  let timeout: ReturnType<typeof globalThis.setTimeout> | undefined;
  try {
    return await Promise.race([
      fetch('/api/auth/logout', {
        method: 'POST',
        signal: controller.signal,
      })
        .then((response): SessionLogoutResult => (
          // The second: there was no session left to end.
          response.ok || response.headers.has(SESSION_ENDED_HEADER) ? 'success' : 'failed'
        ))
        // A network error cannot prove whether the server revoked the session.
        .catch((): SessionLogoutResult => 'indeterminate'),
      new Promise<SessionLogoutResult>((resolve) => {
        timeout = globalThis.setTimeout(() => {
          controller.abort();
          resolve('indeterminate');
        }, SESSION_LOGOUT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeout !== undefined) globalThis.clearTimeout(timeout);
  }
}

async function askWorkerToClearUserCaches(worker: ServiceWorker): Promise<void> {
  if (typeof MessageChannel === 'undefined') {
    throw new Error('Cannot confirm user-scoped cache clearing');
  }

  await new Promise<void>((resolve, reject) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      channel.port1.close();
      if (error) reject(error);
      else resolve();
    };
    const timeout = window.setTimeout(
      () => finish(new Error('Timed out clearing user-scoped caches')),
      CACHE_CLEAR_TIMEOUT_MS,
    );
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const acknowledgement = event.data as { ok?: unknown } | null;
      finish(
        acknowledgement?.ok === true
          ? undefined
          : new Error('Service worker failed to clear user-scoped caches'),
      );
    };
    channel.port1.start();
    try {
      worker.postMessage(CLEAR_USER_CACHES_MESSAGE, [channel.port2]);
    } catch {
      finish(new Error('Could not request user-scoped cache clearing'));
    }
  });
}

/**
 * Before the page deletes the caches itself: move the worker's fence, so a
 * response it is still fetching for the old session is not written into
 * them afterwards. Best effort, and bounded by CACHE_FENCE_TIMEOUT_MS.
 */
async function fenceWorkerCacheWrites(): Promise<void> {
  if (typeof MessageChannel === 'undefined' || !navigator.serviceWorker) return;
  const worker = navigator.serviceWorker.controller
    ?? (await navigator.serviceWorker.getRegistration?.().catch(() => undefined))?.active;
  if (!worker) return;

  await new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    const done = () => {
      window.clearTimeout(timeout);
      channel.port1.close();
      resolve();
    };
    const timeout = window.setTimeout(done, CACHE_FENCE_TIMEOUT_MS);
    channel.port1.onmessage = done;
    channel.port1.start();
    try {
      worker.postMessage(FENCE_USER_CACHES_MESSAGE, [channel.port2]);
    } catch {
      done();
    }
  });
}

async function withCacheClearTimeout<T>(operation: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof globalThis.setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timeout = globalThis.setTimeout(
          () => reject(new Error('Timed out clearing user-scoped caches')),
          CACHE_CLEAR_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timeout !== undefined) globalThis.clearTimeout(timeout);
  }
}

/**
 * Remove browser/PWA data that can outlive a session. Cache Storage is
 * available to windows as well as service workers, so prefer deleting it
 * directly and await completion before crossing an authentication boundary.
 */
async function clearUserScopedBrowserCachesImpl(): Promise<void> {
  let directClearError: unknown;
  if ('caches' in window) {
    await fenceWorkerCacheWrites();
    try {
      await Promise.all(USER_SCOPED_CACHE_NAMES.map((name) => window.caches.delete(name)));
      return;
    } catch (error) {
      directClearError = error;
      // Fall back to asking the active worker.
    }
  }

  if (navigator.serviceWorker?.controller) {
    await askWorkerToClearUserCaches(navigator.serviceWorker.controller);
    return;
  }

  const registrations = await navigator.serviceWorker?.getRegistrations();
  const workers = (registrations ?? [])
    .map((registration) => registration.active ?? registration.installing)
    .filter((worker): worker is ServiceWorker => Boolean(worker));
  if (workers.length === 0) {
    if (directClearError instanceof Error) throw directClearError;
    if (directClearError) throw new Error('Could not clear user-scoped caches');
    return;
  }
  await Promise.all(workers.map(askWorkerToClearUserCaches));
}

export async function clearUserScopedBrowserCaches(): Promise<void> {
  if (typeof window === 'undefined') return;
  await withCacheClearTimeout(clearUserScopedBrowserCachesImpl());
  try {
    window.localStorage.removeItem(USER_CACHES_MARKER_KEY);
  } catch {
    // Unreadable storage already counts as "may be in use".
  }
}

// Set while this browser may hold a signed-in user's cached pages and reads:
// the signed-in app shell sets it, and a confirmed clear removes it. Login
// asks the server whether a session ended only while it is set, so a browser
// that never signed in here, or already cleared on signing out, sends no
// request that can only 401. Storage that can't be read counts as set.
const USER_CACHES_MARKER_KEY = 'helprr:user-caches';

export function markUserScopedCachesInUse(): void {
  try {
    window.localStorage.setItem(USER_CACHES_MARKER_KEY, '1');
  } catch {
    // Login then asks the server, as it would anyway with unreadable storage.
  }
}

export function userScopedCachesMayBeInUse(): boolean {
  try {
    return window.localStorage.getItem(USER_CACHES_MARKER_KEY) !== null;
  } catch {
    return true;
  }
}

/**
 * The marker, or a user's caches still there without it: a browser from
 * before the marker existed, or storage cleared on its own. Not 'pages', which
 * the service worker also fills with the signed-out /login shell.
 */
export async function userScopedCachesMayRemain(): Promise<boolean> {
  if (userScopedCachesMayBeInUse()) return true;
  try {
    if (!window.caches) return false;
    const present = await Promise.all(['api-readonly', 'api-images'].map((name) => window.caches.has(name)));
    return present.some(Boolean);
  } catch {
    return true;
  }
}
