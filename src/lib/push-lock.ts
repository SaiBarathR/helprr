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
