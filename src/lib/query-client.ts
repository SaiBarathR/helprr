import { QueryClient, QueryCache, MutationCache, isServer } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ARR_RELEASE_TIMEOUT_MS } from '@/lib/arr-release-timeout';
import { OFFLINE_MESSAGE, OfflineError } from '@/lib/network-error';
import { afterOverlayHistory } from '@/lib/overlay-history';
import { ApiError } from '@/lib/query-fetch';
import { SESSION_ENDED_HEADER } from '@/lib/session-policy';
import { mayOpenSignInProxy, openSignInProxy, signInProxyAsks } from '@/lib/sign-in-proxy';
import { hasUnsavedInput, trackTypedInput } from '@/lib/unsaved-input';

// Canonical App Router pattern: a fresh client per request on the server, a
// stable singleton in the browser. We don't currently prefetch on the server
// (all consumers are 'use client' pages), so the server client is effectively
// unused — but keeping the split is correct and cheap.
function makeQueryClient() {
  return new QueryClient({
    // A session revoked mid-session returns 401 JSON from the API route; the
    // request proxy only redirects full navigations, not in-page
    // fetches. Catch it here so a revoked session redirects instead of leaving
    // the page stranded on an error.
    queryCache: new QueryCache({
      onError: (error) => {
        handleAuthError(error);
        reportRefusal(error);
      },
    }),
    // Same redirect for a 401 thrown by a mutation (a PUT/POST/DELETE after the
    // session was revoked): QueryCache.onError only covers reads, so without this
    // a write would just toast "failed" and strand the user on an authed page.
    // Mutations must throw an ApiError carrying the status for this to fire.
    mutationCache: new MutationCache({
      // Runs before the mutation's own onError, which is what shows the message.
      onError: (error) => {
        nameOfflineFailure(error);
        handleAuthError(error);
        reportRefusal(error);
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000, // baseline; reference hooks raise this, live hooks lower it
        gcTime: 5 * 60_000, // keep data warm so back-navigation paints from cache
        refetchOnWindowFocus: false, // iOS PWA focus churn would hammer the *arr instances
        refetchOnReconnect: false, // QueryProvider bounds and prioritizes reconnect reads.
        // Local *arr — fast-fail, one retry. Never retry a refusal or other
        // client error (401 redirects above; a 403 or 404 answers the same
        // twice), only a timeout or rate limit among the 4xx.
        retry: (count, error) => !isFinalClientError(error) && count < 1,
      },
      // 'always': by default an action tapped offline waits without a word and is
      // sent on its own when the connection returns, a confirmed delete included.
      mutations: { retry: 0, networkMode: 'always' },
    },
  });
}

/** Sent on window when the server answers 403: what this user may do may have changed since the page loaded. */
export const REQUEST_REFUSED = 'helprr:request-refused';

function reportRefusal(error: unknown) {
  if (error instanceof ApiError && error.status === 403 && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(REQUEST_REFUSED));
  }
}

/** The browser's own text for a request that never left ("Load failed") says nothing useful offline. */
function nameOfflineFailure(error: unknown) {
  const unsent = error instanceof TypeError && typeof navigator !== 'undefined' && navigator.onLine === false;
  if (unsent || error instanceof OfflineError) error.message = OFFLINE_MESSAGE;
}

/**
 * A client error asking again won't change (a refusal, not found, a conflict):
 * no automatic retry, and no Retry button. A timeout (408) or rate limit (429)
 * is worth another try.
 */
export function isFinalClientError(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500
    && error.status !== 408 && error.status !== 429;
}

let redirectingToLogin = false;
// Requests that may end this session (deferLoginRedirect) and whether a 401
// came while one ran.
let loginRedirectDeferrals = 0;
let deferredLoginRedirect = false;

// Exported so imperative fetches that don't flow through useQuery/useMutation
// (e.g. infinite-scroll "load more" paginators) can honor the same 401→/login
// redirect invariant: call this in their catch with the thrown ApiError.
export function handleAuthError(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 401) return;
  if (typeof window === 'undefined') return;
  if (loginRedirectDeferrals > 0) {
    deferredLoginRedirect = true;
    return;
  }
  redirectToLogin();
}

let watchingForEndedSession = false;

// Past the longest wait the server allows an app, a grab's. Without a limit a
// connection that takes the request and never answers left the button busy, or
// the row changed, until the app was closed (an iPhone gives up by itself).
const WRITE_ANSWER_LIMIT_MS = ARR_RELEASE_TIMEOUT_MS + 60_000;

/** A time limit for a write's answer. Not for an upload, or a caller with its own. */
function limitWrite(init: RequestInit | undefined): { init: RequestInit; done: () => void } | null {
  if (!init?.method || init.method.toUpperCase() === 'GET' || init.signal || init.body instanceof FormData) return null;
  const limit = new AbortController();
  const timer = setTimeout(
    () => limit.abort(new Error('No answer from Helprr. It may still have gone through: check before you try again.')),
    WRITE_ANSWER_LIMIT_MS,
  );
  return { init: { ...init, signal: limit.signal }, done: () => clearTimeout(timer) };
}

/**
 * Every fetch from the signed-in app, in React Query or not, leads to Login when
 * the server says the session has ended. The server marks that 401
 * (sessionEndedResponse), so a wrong password or another app's refusal is left to
 * the caller, and an outage, which never carries the mark, ends nothing. The
 * caller still gets the response. A fetch that fails because a proxy in front of
 * Helprr wants its own sign-in leads there. A write that is never answered fails
 * after WRITE_ANSWER_LIMIT_MS. Called by QueryProvider, before any page fetches.
 */
export function watchForEndedSession(): void {
  if (watchingForEndedSession || typeof window === 'undefined') return;
  watchingForEndedSession = true;
  trackTypedInput();
  const send = window.fetch;
  window.fetch = async (...args) => {
    let response: Response;
    const limited = limitWrite(args[1]);
    try {
      response = await send.apply(window, limited ? [args[0], limited.init] : args);
    } catch (error) {
      if (error instanceof TypeError) {
        void signInProxyAsks(send.bind(window)).then((asks) => {
          if (asks && mayOpenSignInProxy()) redirectToLogin(openSignInProxy);
        });
      }
      throw error;
    } finally {
      limited?.done();
    }
    if (response.status === 401 && response.headers.has(SESSION_ENDED_HEADER)) {
      handleAuthError(new ApiError(401, 'Session ended'));
    }
    return response;
  };
}

const SESSION_ENDED_TOAST = 'session-ended';
/** The message that is up, or null. */
let askedToSignIn: string | number | null = null;

/**
 * An open dialog or drawer turns every tap outside it off, or takes it as Close,
 * which would drop the text the message is about. Its own taps never get that far.
 */
function keepTapFromOpenDialog(event: PointerEvent) {
  if (event.target instanceof Element && event.target.closest(`.${SESSION_ENDED_TOAST}`)) event.stopPropagation();
}

/** `load` leaves the page: to Login, or to the sign-in of a proxy in front of Helprr. */
function redirectToLogin(load: () => void = loadLogin) {
  // Already on a page for signed-out visitors (or mid-redirect) — don't loop.
  if (redirectingToLogin || /^\/(login|setup|invite)(\/|$)/.test(window.location.pathname)) return;
  // Leaving would lose what the person entered: say so once, and let them choose when.
  if (hasUnsavedInput()) {
    if (askedToSignIn !== null) return;
    window.addEventListener('pointerdown', keepTapFromOpenDialog, true);
    askedToSignIn = toast.warning('Your session has ended', {
      className: SESSION_ENDED_TOAST,
      style: { pointerEvents: 'auto' },
      description: 'What you entered here cannot be saved. Copy what you need, then sign in again.',
      duration: Infinity,
      // On a phone it can cover what was typed. The next refused request brings it back.
      // A new one each time (no id of its own): Sonner is still taking the closed one away then.
      onDismiss: ({ id }) => {
        if (id !== askedToSignIn) return;
        askedToSignIn = null;
        redirectingToLogin = false;
      },
      action: {
        label: 'Sign in',
        onClick: (event) => {
          // Stays up: a page with its own "Leave site?" question may be kept.
          event.preventDefault();
          leaveToSignIn(load);
        },
      },
    });
    return;
  }
  // A dialog that closes on the refused request goes a step back in the browser's
  // history, which would stop the page load: wait until open ones have left it.
  redirectingToLogin = true;
  afterOverlayHistory(() => leaveToSignIn(load));
}

/** The app has left the screen without a page load (a link that led to Login): take the message above with it. */
export function dismissSessionEndedMessage(): void {
  // "Stay" on a page's "Leave site?" question kept this set.
  redirectingToLogin = false;
  if (askedToSignIn === null) return;
  const message = askedToSignIn;
  askedToSignIn = null;
  window.removeEventListener('pointerdown', keepTapFromOpenDialog, true);
  toast.dismiss(message);
}

function leaveToSignIn(load: () => void) {
  redirectingToLogin = true;
  // Still here then: something stopped the page load, so the next refused request may try again.
  setTimeout(() => { redirectingToLogin = false; }, 5000);
  load();
}

function loadLogin() {
  // Preserve the full location (path + query + hash) so the user lands back on
  // the exact view — filters/state live in search/hash, not just the pathname.
  const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  // A full document load on purpose: this runs outside React (no router), and a
  // dead session must drop every cached query and in-memory store with it.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/login?next=${encodeURIComponent(next)}`);
}

/**
 * Called when this browser's session has ended on purpose (sign-out, revoking
 * the current session). Queries that refetch with the dead cookie must not
 * jump to Login while the user-scoped caches are still being cleared; the
 * caller navigates once the clear has finished.
 */
export function holdLoginRedirect(): void {
  redirectingToLogin = true;
}

/** For tests that run several cases in one module: forget redirects, holds and deferrals. */
export function resetLoginRedirect(): void {
  redirectingToLogin = false;
  askedToSignIn = null;
  loginRedirectDeferrals = 0;
  deferredLoginRedirect = false;
}

/**
 * For a request that may end this browser's session (a settings import that
 * changes the importer's account): a 401 that arrives while it runs waits,
 * so it cannot load Login and abort the request before its answer is shown.
 * The returned release (safe to call twice) goes to Login then for a 401 that
 * came meanwhile, unless holdLoginRedirect was called first.
 */
export function deferLoginRedirect(): () => void {
  loginRedirectDeferrals += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    loginRedirectDeferrals -= 1;
    if (loginRedirectDeferrals > 0 || !deferredLoginRedirect) return;
    deferredLoginRedirect = false;
    if (typeof window !== 'undefined') redirectToLogin();
  };
}

let browserQueryClient: QueryClient | undefined;

export function getQueryClient(): QueryClient {
  if (isServer) return makeQueryClient();
  return (browserQueryClient ??= makeQueryClient());
}
