// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const me = vi.hoisted(() => ({ role: 'member' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/permission-provider', () => ({
  useMe: () => ({ id: 'u1', role: me.role, capabilities: {} }),
  // Whatever the member was granted.
  hasCapability: () => true,
}));
vi.mock('./watching-window-row', () => ({ WatchingWindowRow: () => null }));
vi.mock('./torrent-stalled-row', () => ({ TorrentStalledRow: () => null }));

import { EventTypePrefs } from './event-type-prefs';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
    url.startsWith('/api/jellyfin') ? { users: [] } : [{ id: 'p1', subscriptionId: 's1', eventType: 'imported', enabled: true, tagFilter: null, qualityFilter: null, mutedUserFilter: null }],
  )));
});
afterEach(() => vi.unstubAllGlobals());

describe('EventTypePrefs', () => {
  it.each([['member', false], ['admin', true]])('for a %s offers Playback Started: %s', async (role, offered) => {
    me.role = role;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><EventTypePrefs subscriptionEndpoint="https://push.example/1" /></QueryClientProvider>);

    expect(await screen.findByRole('switch', { name: 'Activity Digest' })).toBeTruthy();
    expect(Boolean(screen.queryByRole('switch', { name: 'Playback Started' }))).toBe(offered);
    expect(Boolean(screen.queryByText('Jellyfin'))).toBe(offered);
  });
});
