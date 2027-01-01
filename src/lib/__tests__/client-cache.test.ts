import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  broadcastAuthenticationBoundary,
  clearUserScopedBrowserCaches,
  endSessionInThisBrowser,
  finishPendingSignOut,
  forgetPendingSignOut,
  markUserScopedCachesInUse,
  requestSessionLogout,
  signOutPending,
  subscribeToAuthenticationBoundaries,
  subscribeToSessionEnd,
  userScopedCachesMayBeInUse,
  userScopedCachesMayRemain,
} from '@/lib/client-cache';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('client authentication cache boundaries', () => {
  it('awaits deletion of every user-scoped PWA cache', async () => {
    const deleteCache = vi.fn<CacheStorage['delete']>(async () => true);
    vi.stubGlobal('window', {
      caches: { delete: deleteCache },
    });

    await clearUserScopedBrowserCaches();

    expect(deleteCache.mock.calls.map(([name]) => name)).toEqual([
      'pages',
      'api-readonly',
      'api-images',
    ]);
  });

  it('fences the worker before deleting the caches itself, and waits for its answer', async () => {
    const order: string[] = [];
    let replyPort: MessagePort | null = null;
    const postMessage = vi.fn((message: { type: string }, transfer: Transferable[]) => {
      order.push(message.type);
      replyPort = transfer[0] as MessagePort;
    });
    vi.stubGlobal('window', {
      caches: { delete: vi.fn(async (name: string) => { order.push(`delete ${name}`); return true; }) },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });

    const clearing = clearUserScopedBrowserCaches();
    await vi.waitFor(() => expect(replyPort).not.toBeNull());
    expect(order).toEqual(['helprr-fence-user-caches']);
    replyPort!.postMessage({ ok: true });
    await clearing;

    expect(order).toEqual(['helprr-fence-user-caches', 'delete pages', 'delete api-readonly', 'delete api-images']);
  });

  it('still clears when the worker does not answer the fence', async () => {
    vi.useFakeTimers();
    const deleteCache = vi.fn(async () => true);
    vi.stubGlobal('window', {
      caches: { delete: deleteCache },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage: vi.fn() } } });

    const clearing = clearUserScopedBrowserCaches();
    await vi.advanceTimersByTimeAsync(999);
    expect(deleteCache).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await clearing;
    expect(deleteCache).toHaveBeenCalledTimes(3);
  });

  it("fences the registration's active worker when none controls the page", async () => {
    let replyPort: MessagePort | null = null;
    const postMessage = vi.fn((_message: unknown, transfer: Transferable[]) => {
      replyPort = transfer[0] as MessagePort;
    });
    const deleteCache = vi.fn(async () => true);
    vi.stubGlobal('window', { caches: { delete: deleteCache }, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
    vi.stubGlobal('navigator', { serviceWorker: { controller: null, getRegistration: async () => ({ active: { postMessage } }) } });

    const clearing = clearUserScopedBrowserCaches();
    await vi.waitFor(() => expect(replyPort).not.toBeNull());
    expect(postMessage.mock.calls[0][0]).toEqual({ type: 'helprr-fence-user-caches' });
    expect(deleteCache).not.toHaveBeenCalled();
    replyPort!.postMessage({ ok: true });
    await clearing;
    expect(deleteCache).toHaveBeenCalledTimes(3);
  });

  it('clears at once when the fence message cannot be sent', async () => {
    vi.useFakeTimers();
    const deleteCache = vi.fn(async () => true);
    vi.stubGlobal('window', { caches: { delete: deleteCache }, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
    vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage: () => { throw new Error('worker gone'); } } } });

    const clearing = clearUserScopedBrowserCaches();
    await vi.advanceTimersByTimeAsync(0);
    await clearing;
    expect(deleteCache).toHaveBeenCalledTimes(3);
  });

  it('fails closed when direct Cache Storage deletion stalls', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', {
      caches: { delete: vi.fn(() => new Promise<boolean>(() => undefined)) },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal('navigator', {});

    const clearing = clearUserScopedBrowserCaches();
    const assertion = expect(clearing).rejects.toThrow(
      'Timed out clearing user-scoped caches',
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
  });

  it('waits for the service worker to acknowledge cache deletion', async () => {
    let replyPort: MessagePort | null = null;
    const postMessage = vi.fn((
      _message: unknown,
      transfer: Transferable[],
    ) => {
      replyPort = transfer[0] as MessagePort;
    });
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: { postMessage } },
    });

    let finished = false;
    const clearing = clearUserScopedBrowserCaches().then(() => {
      finished = true;
    });
    await vi.waitFor(() => expect(replyPort).not.toBeNull());
    expect(finished).toBe(false);
    replyPort!.postMessage({ ok: true });
    await clearing;

    expect(finished).toBe(true);
    expect(postMessage).toHaveBeenCalledOnce();
  });

  it('rejects a negative service-worker acknowledgement', async () => {
    let replyPort: MessagePort | null = null;
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal('navigator', {
      serviceWorker: {
        controller: {
          postMessage: (_message: unknown, transfer: Transferable[]) => {
            replyPort = transfer[0] as MessagePort;
          },
        },
      },
    });

    const clearing = clearUserScopedBrowserCaches();
    await vi.waitFor(() => expect(replyPort).not.toBeNull());
    replyPort!.postMessage({ ok: false });

    await expect(clearing).rejects.toThrow(
      'Service worker failed to clear user-scoped caches',
    );
  });

  it('fails closed when the service worker does not acknowledge in time', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    vi.stubGlobal('navigator', {
      serviceWorker: {
        controller: {
          postMessage: vi.fn(),
        },
      },
    });

    const clearing = clearUserScopedBrowserCaches();
    const assertion = expect(clearing).rejects.toThrow(
      'Timed out clearing user-scoped caches',
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
  });

  it('reports whether the bounded session logout succeeds', async () => {
    const fetchLogout = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    vi.stubGlobal('window', {});
    vi.stubGlobal('fetch', fetchLogout);

    await expect(requestSessionLogout()).resolves.toBe('success');
    await expect(requestSessionLogout()).resolves.toBe('failed');
    expect(fetchLogout).toHaveBeenCalledWith('/api/auth/logout', {
      method: 'POST',
      signal: expect.any(AbortSignal),
    });
  });

  it('aborts a stalled session logout after the timeout', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('window', {});
    vi.stubGlobal('fetch', vi.fn((_input, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    }));

    const logout = requestSessionLogout();
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(logout).resolves.toBe('indeterminate');
    expect(signal?.aborted).toBe(true);
  });

  it('treats a network failure as an indeterminate logout', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection reset')));

    await expect(requestSessionLogout()).resolves.toBe('indeterminate');
  });

  describe('a sign-out the server may not have heard', () => {
    beforeEach(() => {
      const kept = new Map<string, string>();
      vi.stubGlobal('window', { localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => kept.set(key, value),
        removeItem: (key: string) => kept.delete(key),
      } });
    });

    it('is remembered, tried again once, and forgotten when the server confirms it', async () => {
      const send = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'));
      vi.stubGlobal('fetch', send);
      await requestSessionLogout();
      expect(signOutPending()).toBe(true);

      send.mockResolvedValue(new Response(null, { status: 200 }));
      await Promise.all([finishPendingSignOut(), finishPendingSignOut()]);
      expect(send).toHaveBeenCalledTimes(2);
      expect(signOutPending()).toBe(false);
      await finishPendingSignOut();
      expect(send).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['the connection is still down', () => Promise.reject(new TypeError('Failed to fetch'))],
      ['the server could not end it', async () => new Response(null, { status: 500 })],
    ])('stays remembered while %s', async (_what, answer) => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockImplementation(answer));
      await requestSessionLogout();
      await finishPendingSignOut();
      expect(signOutPending()).toBe(true);
    });

    it('stays forgotten when another tab signs in while a retry hangs', async () => {
      vi.useFakeTimers();
      vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockReturnValue(new Promise(() => {})));
      await requestSessionLogout();
      const retry = finishPendingSignOut();
      forgetPendingSignOut();
      await vi.advanceTimersByTimeAsync(5_000);
      await retry;
      expect(signOutPending()).toBe(false);
    });

    it('is forgotten when the server has no such session any more', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(
        new Response(null, { status: 401, headers: { 'x-helprr-session-ended': '1' } }),
      ));
      await requestSessionLogout();
      await finishPendingSignOut();
      expect(signOutPending()).toBe(false);
    });

    it('is dropped by a new sign-in, and never set by a sign-out the server refused', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 500 })).mockRejectedValue(new TypeError('Failed to fetch')));
      await requestSessionLogout();
      expect(signOutPending()).toBe(false);
      await requestSessionLogout();
      forgetPendingSignOut();
      expect(signOutPending()).toBe(false);
    });
  });

  it('falls back when BroadcastChannel cannot be constructed', () => {
    const setItem = vi.fn();
    class BrokenBroadcastChannel {
      constructor() {
        throw new Error('BroadcastChannel unavailable');
      }
    }
    vi.stubGlobal('window', { localStorage: { setItem } });
    vi.stubGlobal('BroadcastChannel', BrokenBroadcastChannel);
    vi.stubGlobal('crypto', {});

    expect(() => broadcastAuthenticationBoundary()).not.toThrow();
    expect(setItem).toHaveBeenCalledWith(
      'helprr:authentication-boundary',
      expect.stringContaining('helprr-authentication-boundary'),
    );
  });

  it('publishes to both transports and deduplicates received boundaries', () => {
    type Listener = (event: MessageEvent<unknown>) => void;
    const listeners: { channel?: Listener; storage?: (event: StorageEvent) => void } = {};
    const channelPostMessage = vi.fn();
    const setItem = vi.fn();
    class FakeBroadcastChannel {
      constructor(name: string) {
        expect(name).toBe('helprr-authentication-boundary');
      }
      addEventListener(_type: string, next: Listener) {
        listeners.channel = next;
      }
      removeEventListener() {}
      postMessage(message: unknown) {
        channelPostMessage(message);
      }
    }
    vi.stubGlobal('window', {
      localStorage: { setItem },
      addEventListener: (_type: string, next: (event: StorageEvent) => void) => {
        listeners.storage = next;
      },
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    const onBoundary = vi.fn();

    const unsubscribe = subscribeToAuthenticationBoundaries(onBoundary);
    broadcastAuthenticationBoundary();
    expect(onBoundary).not.toHaveBeenCalled();
    expect(channelPostMessage).toHaveBeenCalledOnce();
    expect(setItem).toHaveBeenCalledOnce();

    const first = {
      type: 'helprr-authentication-boundary',
      id: 'boundary-1',
    };
    listeners.channel?.(new MessageEvent('message', {
      data: first,
    }));
    listeners.storage?.({
      key: 'helprr:authentication-boundary',
      newValue: JSON.stringify(first),
    } as StorageEvent);
    expect(onBoundary).toHaveBeenCalledOnce();
    listeners.storage?.({
      key: 'helprr:authentication-boundary',
      newValue: JSON.stringify({ ...first, id: 'boundary-2' }),
    } as StorageEvent);
    expect(onBoundary).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
});

describe('ending this browser session', () => {
  function stubWindow() {
    const setItem = vi.fn();
    const replace = vi.fn();
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('window', { localStorage: { setItem }, location: { replace } });
    return { setItem, replace };
  }

  it('tells other tabs and hands over to the app shell', () => {
    const { setItem, replace } = stubWindow();
    const onSessionEnd = vi.fn();
    const unsubscribe = subscribeToSessionEnd(onSessionEnd);

    endSessionInThisBrowser();
    unsubscribe();

    expect(setItem).toHaveBeenCalledWith('helprr:authentication-boundary', expect.any(String));
    expect(onSessionEnd).toHaveBeenCalledOnce();
    // The app shell navigates once the caches are clear, not before.
    expect(replace).not.toHaveBeenCalled();
  });

  it('goes to Login directly when no app shell is listening', () => {
    const { replace } = stubWindow();

    endSessionInThisBrowser();

    expect(replace).toHaveBeenCalledWith('/login');
  });
});

// Login asks the server whether a session ended only while this is set.
describe('user-scoped cache marker', () => {
  function storage() {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    };
  }

  it('is set by a signed-in shell and removed once the caches are cleared', async () => {
    vi.stubGlobal('window', { localStorage: storage(), caches: { delete: vi.fn(async () => true) } });
    expect(userScopedCachesMayBeInUse()).toBe(false);
    markUserScopedCachesInUse();
    expect(userScopedCachesMayBeInUse()).toBe(true);
    await clearUserScopedBrowserCaches();
    expect(userScopedCachesMayBeInUse()).toBe(false);
  });

  it('stays set when the clear fails, so Login asks again', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', {
      localStorage: storage(),
      caches: { delete: vi.fn(() => new Promise<boolean>(() => undefined)) },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    markUserScopedCachesInUse();
    const clearing = expect(clearUserScopedBrowserCaches()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    await clearing;
    expect(userScopedCachesMayBeInUse()).toBe(true);
  });

  it('still asks when a user\'s caches are there without the marker, not for the login shell alone', async () => {
    const present = new Set<string>(['pages']);
    vi.stubGlobal('window', { localStorage: storage(), caches: { has: vi.fn(async (name: string) => present.has(name)) } });
    expect(await userScopedCachesMayRemain()).toBe(false);
    present.add('api-images');
    expect(await userScopedCachesMayRemain()).toBe(true);
    markUserScopedCachesInUse();
    present.clear();
    expect(await userScopedCachesMayRemain()).toBe(true);
  });

  it('counts unreadable storage as in use', () => {
    vi.stubGlobal('window', { get localStorage(): Storage { throw new Error('denied'); } });
    expect(userScopedCachesMayBeInUse()).toBe(true);
    expect(() => markUserScopedCachesInUse()).not.toThrow();
  });
});
