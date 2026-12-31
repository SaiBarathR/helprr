import { describe, expect, it } from 'vitest';
import { DEFAULT_NAV_ORDER, resolveDefaultPageHref, type NavItemId } from '@/lib/nav-config';

const resolve = (defaultPage: NavItemId, allowed: NavItemId[], disabledNavItems: NavItemId[] = []) =>
  resolveDefaultPageHref({ defaultPage, navOrder: DEFAULT_NAV_ORDER, disabledNavItems, isAllowed: (item) => allowed.includes(item.id) });

describe('resolveDefaultPageHref', () => {
  it('opens the saved default page', () => {
    expect(resolve('movies', ['dashboard', 'movies', 'settings'])).toBe('/movies');
  });

  it('opens the first allowed section when the saved one is no longer allowed', () => {
    expect(resolve('movies', ['calendar', 'activity', 'settings'])).toBe('/activity');
    expect(resolve('movies', ['calendar', 'activity', 'settings'], ['activity'])).toBe('/calendar');
  });

  it('falls back to the dashboard, which redirects by itself, when nothing but Settings is left', () => {
    expect(resolve('movies', ['settings'])).toBe('/dashboard');
  });
});
