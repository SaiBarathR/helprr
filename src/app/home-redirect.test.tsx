// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  state: { hasHydrated: true, navOrder: [], disabledNavItems: [], defaultPage: 'movies' },
}));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/store', () => ({ useUIStore: (select: (state: object) => unknown) => select(mocks.state) }));
vi.mock('@/lib/nav-config', () => ({ resolveDefaultPageHref: () => '/movies' }));

import { HomeRedirect } from './home-redirect';

const allowed: never[] = [];
const fullLoad = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  const { window } = globalThis;
  vi.stubGlobal('window', new Proxy(window, {
    get: (target, key) => (key === 'location' ? { replace: fullLoad } : Reflect.get(target, key, target)),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('loads the page in full when the in-app redirect is never answered', () => {
  render(<HomeRedirect allowedNavItems={allowed} />);
  expect(mocks.router.replace).toHaveBeenCalledWith('/movies');
  vi.advanceTimersByTime(2999);
  expect(fullLoad).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(fullLoad).toHaveBeenCalledExactlyOnceWith('/movies');
});

it('does not load it again once the in-app redirect has gone through', () => {
  const { unmount } = render(<HomeRedirect allowedNavItems={allowed} />);
  unmount();
  vi.advanceTimersByTime(10_000);
  expect(fullLoad).not.toHaveBeenCalled();
});
