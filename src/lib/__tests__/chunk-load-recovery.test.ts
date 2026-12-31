// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isChunkLoadError, PAGE_SCRIPT_RECOVERY, reloadForChunkLoadError, reloadWhenServerAnswers } from '@/lib/chunk-load-recovery';

function chunkError(message = 'Loading chunk 123 failed.\n(error: /_next/static/chunks/123.js)') {
  const error = new Error(message);
  error.name = 'ChunkLoadError';
  return error;
}

describe('isChunkLoadError', () => {
  it.each([
    ['webpack ChunkLoadError by name', chunkError('anything')],
    ['webpack JS chunk message', new Error('Loading chunk 4821 failed.\n(missing: /_next/static/chunks/4821.js)')],
    ['named dev chunk message', new Error('Loading chunk app/(app)/page failed.\n(timeout: x)')],
    ['webpack CSS chunk message', new Error('Loading CSS chunk 9012 failed.\n(/_next/static/css/9012.css)')],
    ['Turbopack chunk message', new Error('Failed to load chunk /_next/static/chunks/abc.js from module 1')],
    ['Chrome dynamic import', new TypeError('Failed to fetch dynamically imported module: https://x/a.js')],
    ['Safari dynamic import', new TypeError('Importing a module script failed.')],
  ])('detects a %s', (_label, error) => {
    expect(isChunkLoadError(error)).toBe(true);
  });

  it.each([
    ['an ordinary error', new Error('Cannot read properties of undefined')],
    ['a network error', new TypeError('Failed to fetch')],
    ['null', null],
    ['a string', 'ChunkLoadError'],
  ])('ignores %s', (_label, error) => {
    expect(isChunkLoadError(error)).toBe(false);
  });
});

describe('chunk load recovery', () => {
  const reload = vi.fn();
  const deleteCache = vi.fn();
  const fetchHealth = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-06T12:00:00Z'));
    sessionStorage.clear();
    reload.mockReset();
    deleteCache.mockReset().mockResolvedValue(true);
    vi.stubGlobal('location', { pathname: '/movies', reload });
    vi.stubGlobal('caches', { delete: deleteCache });
    fetchHealth.mockReset().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchHealth);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('on a tap, clears the cached page shell and reloads once the server answers', async () => {
    await expect(reloadWhenServerAnswers(chunkError())).resolves.toBe(true);
    expect(fetchHealth).toHaveBeenCalledWith('/api/health', expect.objectContaining({ cache: 'no-store' }));
    expect(deleteCache).toHaveBeenCalledWith('pages');
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it('still reloads when clearing the cache fails', async () => {
    deleteCache.mockRejectedValue(new Error('SecurityError'));
    await expect(reloadWhenServerAnswers(chunkError())).resolves.toBe(true);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it('reloads without the Cache API', async () => {
    vi.stubGlobal('caches', undefined);
    Reflect.deleteProperty(globalThis, 'caches');
    await expect(reloadWhenServerAnswers(chunkError())).resolves.toBe(true);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('leaves other errors to the normal retry', async () => {
    await expect(reloadWhenServerAnswers(new Error('boom'))).resolves.toBe(false);
    expect(reloadForChunkLoadError(new Error('boom'))).toBe(false);
    expect(fetchHealth).not.toHaveBeenCalled();
    expect(deleteCache).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload while offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(reloadWhenServerAnswers(chunkError())).resolves.toBe(false);
    expect(reloadForChunkLoadError(chunkError())).toBe(false);
    expect(fetchHealth).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('on a tap, keeps the saved pages and retries in place when the server does not answer', async () => {
    fetchHealth.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(reloadWhenServerAnswers(chunkError())).resolves.toBe(false);
    fetchHealth.mockResolvedValue(new Response('', { status: 502 }));
    await expect(reloadWhenServerAnswers(chunkError())).resolves.toBe(false);
    expect(deleteCache).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads automatically only once within the window, on any path', async () => {
    expect(reloadForChunkLoadError(chunkError())).toBe(true);
    expect(reloadForChunkLoadError(chunkError())).toBe(false);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(fetchHealth).toHaveBeenCalledWith('/api/health', expect.objectContaining({ cache: 'no-store' }));

    vi.stubGlobal('location', { pathname: '/series', reload });
    expect(reloadForChunkLoadError(chunkError())).toBe(false);

    vi.advanceTimersByTime(30_000);
    expect(reloadForChunkLoadError(chunkError())).toBe(true);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  });

  it('keeps the saved pages when the server does not answer', async () => {
    fetchHealth.mockRejectedValue(new TypeError('Failed to fetch'));
    reloadForChunkLoadError(chunkError());
    await vi.waitFor(() => expect(fetchHealth).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(deleteCache).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    vi.advanceTimersByTime(30_000);
    fetchHealth.mockResolvedValue(new Response('', { status: 502 }));
    reloadForChunkLoadError(chunkError());
    await vi.waitFor(() => expect(fetchHealth).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(deleteCache).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('lets a tap reload even after the automatic reload was used', async () => {
    expect(reloadForChunkLoadError(chunkError())).toBe(true);
    expect(reloadForChunkLoadError(chunkError())).toBe(false);
    await expect(reloadWhenServerAnswers(chunkError())).resolves.toBe(true);
  });

  it('skips the automatic reload when session storage is unavailable', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(reloadForChunkLoadError(chunkError())).toBe(false);
    expect(deleteCache).not.toHaveBeenCalled();
    await expect(reloadWhenServerAnswers(chunkError())).resolves.toBe(true);
  });

  describe('for a code file in the page itself', () => {
    const fail = (attributes: Record<string, string>) => {
      const script = document.createElement('script');
      for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
      // Not run or fetched: only its error event matters here.
      script.type = 'text/plain';
      document.head.append(script);
      script.dispatchEvent(new Event('error'));
      script.remove();
    };
    beforeEach(() => { vi.stubGlobal('performance', { getEntriesByType: () => [] }); });
    const settle = () => vi.advanceTimersByTimeAsync(10);
    const page = () => new Function(PAGE_SCRIPT_RECOVERY)();
    const loaded = () => { window.dispatchEvent(new Event('load')); };
    // Takes the listeners away again.
    afterEach(loaded);

    it('reloads once, after the server answers, and not again within the window', async () => {
      page();
      fail({ src: '/_next/static/chunks/main-app-1.js' });
      fail({ src: '/_next/static/chunks/2.js' });
      loaded();
      await settle();
      expect(fetchHealth).toHaveBeenCalledOnce();
      expect(deleteCache).toHaveBeenCalledWith('pages');
      expect(reload).toHaveBeenCalledOnce();

      // The reloaded page, where the file takes longer than the window to fail.
      page();
      await vi.advanceTimersByTimeAsync(31_000);
      fail({ src: '/_next/static/chunks/main-app-1.js' });
      loaded();
      await settle();
      expect(reload).toHaveBeenCalledOnce();
      // The error boundary shares the limit.
      vi.setSystemTime(Date.now() - 31_000);
      expect(reloadForChunkLoadError(chunkError())).toBe(false);
    });

    it('lets a tapped link or the Stop button win', async () => {
      page();
      // Both cancel the files still on their way, and the load event never comes.
      fail({ src: '/_next/static/chunks/7.js' });
      await settle();
      expect(fetchHealth).not.toHaveBeenCalled();

      loaded();
      window.dispatchEvent(new Event('beforeunload'));
      await settle();
      expect(reload).not.toHaveBeenCalled();
    });

    it.each([
      ['never arrived', { responseStatus: 0, decodedBodySize: 0 }, 1],
      ['came back as an error', { responseStatus: 502, decodedBodySize: 150 }, 1],
      ['loaded', { responseStatus: 200, decodedBodySize: 900 }, 0],
      ['loaded, in a browser that does not say the status', { decodedBodySize: 900 }, 0],
    ])('sees at the load event a file that %s before it was listening', async (_name, timing, reloads) => {
      page();
      const script = document.createElement('script');
      script.type = 'text/plain';
      script.src = '/_next/static/chunks/6.js';
      document.head.append(script);
      vi.stubGlobal('performance', { getEntriesByType: () => [{ name: script.src, ...timing }] });
      window.dispatchEvent(new Event('load'));
      script.remove();
      await settle();
      expect(reload).toHaveBeenCalledTimes(reloads);
    });

    it('leaves other scripts, the ones webpack asked for, and a loaded page alone', async () => {
      page();
      fail({ src: 'https://elsewhere.example/a.js' });
      fail({ src: '/_next/static/chunks/3.js', 'data-webpack': '_N_E:3' });
      loaded();
      fail({ src: '/_next/static/chunks/4.js' });
      await settle();
      expect(fetchHealth).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    });

    it('keeps the page while offline or when the server does not answer', async () => {
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      page();
      fail({ src: '/_next/static/chunks/5.js' });
      loaded();
      await settle();
      expect(fetchHealth).not.toHaveBeenCalled();

      online.mockReturnValue(true);
      fetchHealth.mockRejectedValue(new TypeError('Failed to fetch'));
      page();
      fail({ src: '/_next/static/chunks/5.js' });
      loaded();
      await settle();
      expect(fetchHealth).toHaveBeenCalledOnce();
      expect(deleteCache).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    });
  });
});
