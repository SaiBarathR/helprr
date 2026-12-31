'use client';

import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNotificationPermission } from '@/hooks/use-notification-permission';
import { useIsStandalone } from '@/hooks/use-is-standalone';
import { pushFetch, withPushLock } from '@/lib/push-lock';
import {
  syncRegisteredNotificationDevice,
  syncRemovedNotificationDevices,
} from '@/lib/notification-subscription-cache';
import {
  NOTIFICATION_SUBSCRIPTIONS_CHANGED,
  type NotificationDeviceSummary,
} from '@/lib/notification-subscriptions';

const PUSH_ENABLED_FLAG = 'helprr-push-enabled';
const PUSH_OLD_ENDPOINT = 'helprr-push-old-endpoint';
const PUSH_STATE_CHANGED = 'helprr-push-state-changed';
const pendingRegistrations = new WeakMap<ServiceWorkerRegistration, Promise<PushSubscription>>();

class SubscriptionReplacementError extends Error {}

function setPushEnabledFlag(on: boolean): void {
  try {
    if (on) localStorage.setItem(PUSH_ENABLED_FLAG, '1');
    else localStorage.removeItem(PUSH_ENABLED_FLAG);
  } catch {
    /* localStorage unavailable — ignore */
  }
}

function getOldEndpoint(): string | undefined {
  try {
    return localStorage.getItem(PUSH_OLD_ENDPOINT) ?? undefined;
  } catch {
    return undefined;
  }
}

function setOldEndpoint(endpoint: string | null): void {
  try {
    if (endpoint) localStorage.setItem(PUSH_OLD_ENDPOINT, endpoint);
    else localStorage.removeItem(PUSH_OLD_ENDPOINT);
  } catch {
    /* localStorage unavailable — ignore */
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function appServerKeyMatches(existing: ArrayBuffer | null, expected: Uint8Array): boolean {
  if (!existing) return false;
  const bytes = new Uint8Array(existing);
  if (bytes.length !== expected.length) return false;
  return bytes.every((b, i) => b === expected[i]);
}

function waitForServiceWorker(timeoutMs = 10000): Promise<ServiceWorkerRegistration> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Service worker registration timed out'));
    }, timeoutMs);

    navigator.serviceWorker.ready.then((reg) => {
      clearTimeout(timer);
      resolve(reg);
    });
  });
}

function getSubscription(registration: ServiceWorkerRegistration): Promise<PushSubscription | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Push is not responding in this browser. Try refreshing the page.'));
    }, 5000);
    registration.pushManager.getSubscription().then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function getAppServerKey(): Promise<Uint8Array> {
  const res = await pushFetch('/api/push/public-key');
  const publicKey = res.ok ? (await res.json()).publicKey : null;
  if (!publicKey) {
    throw new Error('Push is not set up on this server yet. See Settings → Notifications.');
  }
  return urlBase64ToUint8Array(publicKey);
}

async function registerWithServer(
  sub: PushSubscription,
  oldEndpoint = getOldEndpoint(),
): Promise<{ device: NotificationDeviceSummary } | { refused: string }> {
  const json = sub.toJSON();
  const res = await pushFetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      endpoint: sub.endpoint,
      keys: {
        p256dh: json.keys?.p256dh,
        auth: json.keys?.auth,
      },
      oldEndpoint,
    }),
  });
  if (!res.ok) {
    const reason = (await res.json().catch(() => null) as { error?: unknown } | null)?.error;
    return { refused: typeof reason === 'string' ? reason : 'Failed to save subscription on server.' };
  }
  const device = (await res.json()) as NotificationDeviceSummary;
  setOldEndpoint(null);
  return { device };
}

// Environment facts that never change within a session — read them as external
// stores (server snapshot: unsupported/null) instead of setState-on-mount.
const emptySubscribe = () => () => {};
const getIsSupported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export function usePushNotifications() {
  const queryClient = useQueryClient();
  const isSupported = useSyncExternalStore(emptySubscribe, getIsSupported, () => false);
  const [isSubscribed, setIsSubscribed] = useState(false);
  const isStandalone = useIsStandalone();
  const [checking, setLoading] = useState(true);
  // Unsupported browsers have nothing to check — resolve loading immediately.
  const loading = isSupported && checking;
  const [error, setError] = useState<string | null>(null);
  const [subscriptionEndpoint, setSubscriptionEndpoint] = useState<string | null>(null);
  const [wasReregistered, setWasReregistered] = useState(false);
  // Tracks whether THIS device ever had push turned on (localStorage), so we can
  // tell "never enabled" apart from "was enabled but iOS/permission dropped it".
  const [previouslyEnabled, setPreviouslyEnabled] = useState(() => {
    try {
      return typeof window !== 'undefined' && localStorage.getItem(PUSH_ENABLED_FLAG) === '1';
    } catch {
      return false; // localStorage unavailable (private mode) — banner just won't fire
    }
  });
  const permission = useNotificationPermission();
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearRetry = useCallback(() => {
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
  }, []);

  const registerSubscription = useCallback((registration: ServiceWorkerRegistration, appServerKey: Uint8Array) => {
    const pending = pendingRegistrations.get(registration);
    if (pending) return pending;
    // The app banner and settings each use this hook. Share the replacement so
    // simultaneous checks cannot unsubscribe each other's new subscription.
    const task = withPushLock(async () => {
      const existing = await getSubscription(registration);
      let oldEndpoint = getOldEndpoint();
      if (existing && !appServerKeyMatches(existing.options.applicationServerKey, appServerKey)) {
        oldEndpoint ??= existing.endpoint;
        // Keep the original device row through a failed replacement or app reopen.
        setOldEndpoint(oldEndpoint);
        if (!await existing.unsubscribe()) throw new Error('Could not remove the old push subscription.');
      }
      const sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey.buffer as ArrayBuffer,
      });
      const saved = await registerWithServer(sub, oldEndpoint);
      if ('refused' in saved) throw new Error(saved.refused);
      return { sub, device: saved.device };
    }).then(async ({ sub, device }) => {
      await syncRegisteredNotificationDevice(queryClient, device);
      return sub;
    }).finally(() => pendingRegistrations.delete(registration));
    pendingRegistrations.set(registration, task);
    return task;
  }, [queryClient]);

  const reconcileSubscription = useCallback(async (registration: ServiceWorkerRegistration, sub: PushSubscription): Promise<{ done: boolean; revoked?: boolean; subscription?: PushSubscription }> => {
    const res = await pushFetch('/api/notifications/subscription/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
    if (!res.ok) return { done: false };
    const data = (await res.json()) as { exists?: boolean; revoked?: boolean };
    if (data.revoked) {
      setPreviouslyEnabled(false);
      setPushEnabledFlag(false);
      setWasReregistered(false);
      try {
        await sub.unsubscribe();
      } catch (err) {
        console.warn('[Push] could not unsubscribe revoked browser subscription:', err);
      }
      return { done: true, revoked: true };
    }
    const appServerKey = await getAppServerKey();
    if (!appServerKeyMatches(sub.options.applicationServerKey, appServerKey)) {
      setWasReregistered(false);
      setPreviouslyEnabled(true);
      setPushEnabledFlag(true);
      try {
        if (Notification.permission !== 'granted') {
          throw new Error('Turn notifications on again to update this device\'s push subscription.');
        }
        const subscription = await registerSubscription(registration, appServerKey);
        return { done: true, subscription };
      } catch (err) {
        throw new SubscriptionReplacementError(err instanceof Error ? err.message : 'Turn notifications on again on this device.');
      }
    }
    if (data.exists === false) {
      const reregistered = await registerWithServer(sub);
      if ('device' in reregistered) {
        await syncRegisteredNotificationDevice(queryClient, reregistered.device);
        setWasReregistered(true);
      }
    }
    return { done: true, subscription: sub };
  }, [queryClient, registerSubscription]);

  const checkSubscription = useCallback(async () => {
    clearRetry();
    try {
      const registration = await waitForServiceWorker();
      const sub = await getSubscription(registration);
      if (!sub) {
        setIsSubscribed(false);
        setSubscriptionEndpoint(null);
        setLoading(false);
        return;
      }
      // The browser still holds the subscription, but the server may have
      // pruned it (consecutiveFailures cleanup, manual wipe, or a 410). Ask
      // the server whether the row still exists and silently re-register if
      // not — otherwise the toggle keeps showing "enabled" while no pushes
      // ever land. Retry once after 5s on transient failure so a brief
      // network hiccup doesn't leave the toggle "enabled" but pushes silent.
      const scheduleRetry = () => {
        retryTimerRef.current = setTimeout(() => {
          void reconcileSubscription(registration, sub)
            .then((result) => {
              setError(null);
              // Apply the retry's outcome: if the server says the subscription
              // was revoked, reflect it in the UI (reconcileSubscription already
              // unsubscribed the browser) instead of keeping "enabled" shown.
              if (result.done && result.revoked) {
                setIsSubscribed(false);
                setSubscriptionEndpoint(null);
              } else if (result.subscription) {
                setIsSubscribed(true);
                setSubscriptionEndpoint(result.subscription.endpoint);
              }
            })
            .catch((err) => {
              console.warn('[Push] subscription check retry failed:', err);
              if (err instanceof SubscriptionReplacementError) {
                setIsSubscribed(false);
                setSubscriptionEndpoint(null);
                setError(err.message);
              } else setError(null);
            });
        }, 5000);
      };
      let revoked = false;
      let current: PushSubscription | undefined = sub;
      try {
        const result = await reconcileSubscription(registration, sub);
        setError(null);
        if (result.subscription) current = result.subscription;
        if (!result.done) scheduleRetry();
        else if (result.revoked) {
          revoked = true;
        }
      } catch (err) {
        console.warn('[Push] subscription check failed:', err);
        if (err instanceof SubscriptionReplacementError) {
          current = undefined;
          setError(err.message);
        } else {
          setError(null);
          scheduleRetry();
        }
      }

      if (revoked || !current) {
        setIsSubscribed(false);
        setSubscriptionEndpoint(null);
      } else {
        setIsSubscribed(true);
        setSubscriptionEndpoint(current.endpoint);
        // An active subscription means this device is opted in — remember it so a
        // later silent drop (iOS revoking permission) surfaces the re-enable nudge.
        setPreviouslyEnabled(true);
        setPushEnabledFlag(true);
      }
    } catch (err) {
      console.warn('[Push] Could not check subscription:', err);
      setError(err instanceof Error ? err.message : 'Could not check push notifications.');
    }
    setLoading(false);
  }, [clearRetry, reconcileSubscription]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reconcile the browser subscription with the server when push support is available
    if (isSupported) checkSubscription();
    return clearRetry;
  }, [isSupported, checkSubscription, clearRetry]);
  // Taking the permission away also drops the browser's subscription. Look
  // again then, or an app that stayed open goes on saying push is on.
  const permissionLost = isSubscribed && permission !== null && permission !== 'granted';
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reconcile with the browser after the permission changed outside the app
    if (permissionLost) checkSubscription();
  }, [permissionLost, checkSubscription]);
  useEffect(() => {
    if (!isSupported) return;
    const refreshEndpoint = () => {
      void checkSubscription();
    };
    const refreshState = (event: Event) => {
      clearRetry();
      const endpoint = (event as CustomEvent<string | null>).detail;
      setWasReregistered(false);
      setIsSubscribed(Boolean(endpoint));
      setSubscriptionEndpoint(endpoint);
      setPreviouslyEnabled(Boolean(endpoint));
      setError(null);
    };
    window.addEventListener(NOTIFICATION_SUBSCRIPTIONS_CHANGED, refreshEndpoint);
    window.addEventListener(PUSH_STATE_CHANGED, refreshState);
    return () => {
      window.removeEventListener(NOTIFICATION_SUBSCRIPTIONS_CHANGED, refreshEndpoint);
      window.removeEventListener(PUSH_STATE_CHANGED, refreshState);
    };
  }, [isSupported, checkSubscription, clearRetry]);

  const subscribe = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    clearRetry();
    setLoading(true);
    setError(null);
    setWasReregistered(false);

    try {
      // 1. Fetch the VAPID key (runtime config — not baked into the bundle, so
      // one prebuilt image serves every install's own key)
      const appServerKey = await getAppServerKey();

      // 2. Request notification permission
      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (permission !== 'granted') {
        const msg = permission === 'denied'
          ? 'Notification permission denied. Please enable it in your browser settings.'
          : 'Notification permission was dismissed.';
        setError(msg);
        setLoading(false);
        return { success: false, error: msg };
      }

      // 3. Wait for service worker
      let registration: ServiceWorkerRegistration;
      try {
        registration = await waitForServiceWorker();
      } catch {
        const msg = 'Service worker not available. Try refreshing the page.';
        setError(msg);
        setLoading(false);
        return { success: false, error: msg };
      }

      // 4. Subscribe to push. If the browser still holds a subscription made
      // under a different applicationServerKey (server VAPID keys rotated),
      // subscribe() throws InvalidStateError forever — drop the stale one first.
      const sub = await registerSubscription(registration, appServerKey);

      setIsSubscribed(true);
      setSubscriptionEndpoint(sub.endpoint);
      setWasReregistered(false);
      setPreviouslyEnabled(true);
      setPushEnabledFlag(true);
      window.dispatchEvent(new CustomEvent(PUSH_STATE_CHANGED, { detail: sub.endpoint }));
      setLoading(false);
      return { success: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to enable notifications.';
      setError(msg);
      setLoading(false);
      return { success: false, error: msg };
    }
  }, [registerSubscription, clearRetry]);

  const unsubscribe = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    clearRetry();
    setLoading(true);
    setError(null);
    setWasReregistered(false);
    try {
      const registration = await waitForServiceWorker();
      const sub = await getSubscription(registration);
      if (sub) {
        await sub.unsubscribe();
      }
      setIsSubscribed(false);
      setSubscriptionEndpoint(null);
      setWasReregistered(false);
      // Explicit opt-out: clear the flag so we don't nag them to re-enable,
      // and let a later Enable start fresh rather than take over an old row.
      setPreviouslyEnabled(false);
      setPushEnabledFlag(false);
      setOldEndpoint(null);
      window.dispatchEvent(new CustomEvent(PUSH_STATE_CHANGED, { detail: null }));
      if (sub) {
        const res = await pushFetch('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        if (!res.ok) throw new Error('Failed to remove subscription from server.');
        await syncRemovedNotificationDevices(
          queryClient,
          (device) => device.endpoint === sub.endpoint,
        );
      }
      setLoading(false);
      return { success: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to disable notifications.';
      setError(msg);
      setLoading(false);
      return { success: false, error: msg };
    }
  }, [queryClient, clearRetry]);

  const dismissReregisteredNotice = useCallback(() => setWasReregistered(false), []);

  // This device opted in before but is no longer subscribed (iOS dropped the
  // permission/subscription, or the server pruned it and the browser sub is
  // gone). permissionDenied distinguishes "tap to re-enable" from "must re-allow
  // in OS settings" — once denied, the browser won't show the prompt again.
  const permissionDenied = permission === 'denied';
  const needsReenable = isSupported && !loading && previouslyEnabled && !isSubscribed;

  return {
    isSupported,
    isSubscribed,
    isStandalone,
    subscribe,
    unsubscribe,
    loading,
    error,
    subscriptionEndpoint,
    wasReregistered,
    dismissReregisteredNotice,
    needsReenable,
    permissionDenied,
  };
}
