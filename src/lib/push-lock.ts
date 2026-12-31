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

const PUSH_SUBSCRIBE_TIMEOUT_MS = 60_000;

/**
 * Subscribes this device, with a time limit for the same reason as pushFetch
 * below: the browser's own push service can hang. The limit never cuts short
 * the permission question: the page asks that before it takes the lock, and a
 * service worker cannot ask. A minute, since a slow connection to the push
 * service is not a hang. One that still finishes later is harmless: asking
 * again gives the same subscription, and the page's next check registers it.
 * unsubscribe() has no limit on purpose: finishing late, it would remove the
 * subscription made after it.
 */
export async function pushSubscribe(manager: PushManager, applicationServerKey: BufferSource): Promise<PushSubscription> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The browser's push service took too long to answer. Try again.")), PUSH_SUBSCRIBE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([manager.subscribe({ userVisibleOnly: true, applicationServerKey }), limit]);
  } finally {
    clearTimeout(timer);
  }
}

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
