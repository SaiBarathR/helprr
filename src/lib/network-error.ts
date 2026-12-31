import type { FetchStatus } from '@tanstack/react-query';

export const OFFLINE_MESSAGE = "You're offline";

/** A request that never got a response: the device is offline, or on Wi-Fi with no route to Helprr. */
export class OfflineError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Network request failed', { cause });
    this.name = 'OfflineError';
  }
}

/**
 * fetch() that marks a request that never reached the server. fetch() rejects
 * only for that (or an abort, passed through as is), but the wording differs by
 * browser, and in the installed PWA it is the service worker's failure that
 * surfaces, so the error text can't be relied on. An HTTP error still resolves,
 * so a page keeps its "check Settings" hint for those.
 */
export async function fetchOrOffline(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new OfflineError(error);
  }
}

/**
 * What a sign-in screen shows when its request throws. fetch() rejects with a
 * TypeError whose text is the browser's own ("Failed to fetch", "Load failed").
 */
export function requestFailureMessage(error: unknown): string {
  if (error instanceof TypeError) return "Couldn't reach Helprr. It may be restarting: wait a moment, then try again.";
  return error instanceof Error ? error.message : 'Something went wrong';
}

/** Whether a failed request means "offline" rather than a server or config error. */
export function isOfflineError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return error instanceof OfflineError;
}

/**
 * Whether a query has nothing to show because the device is offline. While
 * offline, TanStack pauses a fetch (fetchStatus 'paused') instead of failing
 * it, so a query that never loaded has no error and no data, and a page would
 * otherwise show its empty state ("Add your connection in Settings").
 */
export function isQueryOffline(query: { isError: boolean; error: unknown; fetchStatus: FetchStatus; data: unknown }): boolean {
  if (query.isError) return isOfflineError(query.error);
  return query.fetchStatus === 'paused' && query.data === undefined;
}

/**
 * What to say in place of a list that could not load, offline or not. Null once
 * anything has loaded: a refresh or a next page that fails must not take the
 * list away.
 */
export function loadFailure(query: Parameters<typeof isQueryOffline>[0], message: string): string | null {
  if (query.data !== undefined) return null;
  if (isQueryOffline(query)) return OFFLINE_MESSAGE;
  return query.isError ? message : null;
}
