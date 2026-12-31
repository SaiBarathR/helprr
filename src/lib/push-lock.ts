/**
 * Runs `task` while no other page of Helprr, nor its service worker, is
 * registering this device for push. When notifications are allowed again,
 * Chrome tells the worker the subscription changed at the moment the page
 * subscribes: both subscribing at once made two devices, and the page kept the
 * one that no longer gets push. In turn, the second gets the first's.
 */
export async function withPushLock<T>(task: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return task();
  return navigator.locks.request('helprr-push-subscribe', task);
}

const PUSH_REQUEST_TIMEOUT_MS = 15_000;

/**
 * A push registration call to Helprr's server, with a time limit: one that
 * hung would keep the lock above, and the page and the service worker would
 * wait for each other without end.
 */
export async function pushFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(PUSH_REQUEST_TIMEOUT_MS) });
  } catch (error) {
    if ((error as Error | null)?.name === 'TimeoutError') throw new Error('The server took too long to answer. Try again.');
    throw error;
  }
}
