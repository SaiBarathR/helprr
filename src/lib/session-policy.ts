// Local Helprr sessions use a fixed-lifetime JWT. Database rows older than
// this duration cannot authenticate even if they were recently active.
export const SESSION_DURATION_SECONDS = 30 * 24 * 60 * 60;

// A session nobody has used for this long is refused and revoked, even inside
// its fixed lifetime. lastSeenAt is written at most every few minutes (see
// auth.ts), so it lags real activity by that much at most.
export const SESSION_IDLE_TIMEOUT_SECONDS = 14 * 24 * 60 * 60;

// On every 401 that means "this browser's session has ended", and on no other
// (a wrong password, an API token, another app's refusal), so the browser never
// has to guess. Set by sessionEndedResponse, read by watchForEndedSession.
export const SESSION_ENDED_HEADER = 'x-helprr-session-ended';

// The path and query of the page asked for, which a layout has no other way to
// know: always set by the proxy, read by redirectToSignIn.
export const PAGE_PATH_HEADER = 'x-helprr-page-path';
