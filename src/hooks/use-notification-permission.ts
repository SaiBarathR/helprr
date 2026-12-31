'use client';

import { useSyncExternalStore } from 'react';

const getPermission = (): NotificationPermission | null =>
  'Notification' in window ? Notification.permission : null;

// The permission changes in the browser's or the phone's settings while the
// app waits in the background, and an installed app has no reload button. So
// it is read again on return, besides on every render (which shows the answer
// to Helprr's own prompt).
function subscribe(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange);
  window.addEventListener('focus', onChange);
  return () => {
    document.removeEventListener('visibilitychange', onChange);
    window.removeEventListener('focus', onChange);
  };
}

export function useNotificationPermission(): NotificationPermission | null {
  return useSyncExternalStore(subscribe, getPermission, () => null);
}
