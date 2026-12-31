// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }), usePathname: () => '/' }));
vi.mock('@/components/permission-provider', () => ({ useMe: () => ({ role: 'admin' }), hasCapability: () => true }));
vi.mock('@/components/layout/page-header', () => ({ PageHeader: () => null }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/components/creators/use-video-actions', () => ({ useVideoActions: () => ({ groupsFor: () => [], sheet: null }) }));
vi.mock('@/components/creators/use-video-selection', () => ({ useVideoSelection: () => ({ active: false, bar: null }) }));

import { CreatorPlatformProvider } from '@/components/creators/platform';
import YoutubePlaylistPage from './page';

// Already settled, as React marks a resolved promise, so `use` reads it without suspending.
const params = Object.assign(Promise.resolve({ id: 'p1' }), { status: 'fulfilled', value: { id: 'p1' } });
afterEach(() => vi.unstubAllGlobals());

it.each([[404, 'Playlist not found', false], [500, "Couldn't load this playlist", true]])('on a %i says "%s"', async (status, text, retry) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'no' }, { status })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CreatorPlatformProvider platform="youtube"><YoutubePlaylistPage params={params} /></CreatorPlatformProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByText(text)).toBeTruthy();
  expect(Boolean(screen.queryByRole('button', { name: 'Retry' }))).toBe(retry);
});
