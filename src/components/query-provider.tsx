'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { refreshAfterReconnect } from '@/lib/reconnect-queries';
import { dismissSessionEndedMessage, getQueryClient, holdLoginRedirect, watchForEndedSession } from '@/lib/query-client';
import {
  clearUserScopedBrowserCaches,
  markUserScopedCachesInUse,
  signOutPending,
  subscribeToAuthenticationBoundaries,
  subscribeToSessionEnd,
} from '@/lib/client-cache';
import { invalidateExternalUrls } from '@/lib/hooks/use-external-urls';
import { invalidateNotificationSubscriptions } from '@/lib/notification-subscription-cache';
import {
  isNotificationSubscriptionsChangedMessage,
  NOTIFICATION_SUBSCRIPTIONS_CHANGED,
} from '@/lib/notification-subscriptions';

export function QueryProvider({ children }: { children: React.ReactNode }) {
  // Singleton on the client (see getQueryClient); safe to call during render.
  const queryClient = getQueryClient();
  // Here and not in an effect: the effects of the pages below run first, and fetch.
  watchForEndedSession();
  const router = useRouter();
  // Where to go once the caches are clear: reload when another tab's session
  // changed, Login when this tab's own session ended.
  const [authenticationBoundary, setAuthenticationBoundary] = useState<'reload' | 'login' | null>(null);
  const [authenticationBoundaryError, setAuthenticationBoundaryError] = useState(false);
  const boundaryClearStarted = useRef(false);
  // Set once signing out or another tab's change begins: from then on that
  // clean-up decides where the page goes, not a reconnect refresh.
  const boundaryStarted = useRef(false);
  // This shell renders only for a session, and from here on fills the
  // user-scoped caches Login clears once that session has ended.
  useEffect(() => {
    markUserScopedCachesInUse();
    return dismissSessionEndedMessage;
  }, []);
  useEffect(() => {
    let controller: AbortController | null = null;
    let pending = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // Once the server answers, refetch the queries and refresh what it
    // rendered into the layout (the user's capabilities, which services are
    // configured), which has no query of its own. The refresh keeps client
    // state such as playback, but one that fails falls back to a full page
    // load, the very reload reconnecting must not cause — hence the check.
    const refreshWhenReachable = (signal: AbortSignal, retriesLeft: number) => {
      // A probe that hangs counts as unanswered after 5 s.
      const probe = new AbortController();
      const timer = setTimeout(() => probe.abort(), 5_000);
      const stop = () => probe.abort();
      signal.addEventListener('abort', stop, { once: true });
      void fetch('/api/health', { cache: 'no-store', signal: probe.signal })
        .then((res) => {
          if (!res.ok) throw new Error(`health ${res.status}`);
          if (signal.aborted || boundaryStarted.current) return;
          router.refresh();
          void refreshAfterReconnect(queryClient, window.location.pathname, signal);
        })
        .catch(() => {
          if (signal.aborted || boundaryStarted.current) return;
          if (retriesLeft > 0) retry = setTimeout(() => refreshWhenReachable(signal, retriesLeft - 1), 5_000);
          else pending = true;
        })
        .finally(() => {
          clearTimeout(timer);
          signal.removeEventListener('abort', stop);
        });
    };
    const refresh = () => {
      if (boundaryStarted.current || !navigator.onLine || document.visibilityState === 'hidden') return;
      controller?.abort();
      clearTimeout(retry);
      controller = new AbortController();
      pending = false;
      refreshWhenReachable(controller.signal, 1);
    };
    const online = () => { pending = true; refresh(); };
    const visible = () => { if (pending) refresh(); };
    const offline = () => { controller?.abort(); clearTimeout(retry); };
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visible);
    return () => {
      controller?.abort();
      clearTimeout(retry);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [queryClient, router]);
  useEffect(() => {
    let handlingBoundary = false;
    const begin = (destination: 'reload' | 'login') => {
      if (handlingBoundary) return;
      handlingBoundary = true;
      boundaryStarted.current = true;
      // Queries that refetch with the dead cookie must not jump to Login
      // while the caches below are still being cleared.
      holdLoginRedirect();
      // Blank mounted state synchronously with the boundary notification. A
      // reload is safe only after this realm confirms its persistent caches are
      // gone; otherwise the service worker could replay the prior identity.
      setAuthenticationBoundary(destination);
      queryClient.clear();
      invalidateExternalUrls();
    };
    const unsubscribeOtherTabs = subscribeToAuthenticationBoundaries(() => begin('reload'));
    const unsubscribeThisTab = subscribeToSessionEnd(() => begin('login'));
    // Signed out here without a connection, and the session outlived it: Login ends it.
    if (signOutPending()) begin('login');
    return () => {
      unsubscribeOtherTabs();
      unsubscribeThisTab();
    };
  }, [queryClient]);
  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      if (isNotificationSubscriptionsChangedMessage(event.data)) {
        void invalidateNotificationSubscriptions(queryClient);
        window.dispatchEvent(new Event(NOTIFICATION_SUBSCRIPTIONS_CHANGED));
      }
    };
    // Optional chaining, not `if (!serviceWorker) return`: Turbopack takes
    // `navigator.serviceWorker` to be always present and compiles that test
    // away under `npm run dev`. Over plain http on a LAN address there is no
    // such object, and the call below then threw on every signed-in page.
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, [queryClient]);
  useEffect(() => {
    if (!authenticationBoundary || boundaryClearStarted.current) return;
    boundaryClearStarted.current = true;
    // Effects run only after React commits the neutral boundary screen, so no
    // cached reload can race ahead of unmounting the authenticated tree.
    void clearUserScopedBrowserCaches()
      .then(() => {
        if (authenticationBoundary === 'login') window.location.replace('/login');
        else window.location.reload();
      })
      .catch(() => setAuthenticationBoundaryError(true));
  }, [authenticationBoundary]);

  if (authenticationBoundary) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-background p-6">
        <p className="max-w-md text-center text-sm text-muted-foreground" role="status">
          {authenticationBoundaryError
            ? 'Browser data could not be cleared. Clear this site’s browser data, then reload.'
            : 'Securing this browser session…'}
        </p>
      </main>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      {/* Away from bottom-right, where the toggle sat directly on top of the
          expanded player's Player settings button and swallowed taps meant for
          it — the player owns bottom-left (transport), bottom-right (subtitles
          through settings) and top-left (minimize/close), and Next's own dev
          badge takes bottom-left, so top-right is the corner left over. */}
      {process.env.NODE_ENV === 'development' && (
        <ReactQueryDevtools initialIsOpen={false} buttonPosition="top-right" />
      )}
    </QueryClientProvider>
  );
}
