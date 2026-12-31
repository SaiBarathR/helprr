// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ refreshBadges: vi.fn(), me: {} as Record<string, unknown>, error: vi.fn() }));
vi.mock('@/components/layout/badge-provider', () => ({ useBadgeActions: () => ({ refreshBadges: mocks.refreshBadges }) }));
vi.mock('@/components/permission-provider', () => ({
  useMe: () => mocks.me,
  hasCapability: (me: { capabilities: string[] }, cap: string) => me.capabilities.includes(cap),
}));
vi.mock('sonner', () => ({ toast: { error: mocks.error } }));

import { NewVideoCountSettings } from './new-video-count-settings';

const saved = { showNewVideoCounts: true, downloadedCountsAsSeen: false };
const patches: unknown[] = [];
let saves = true;
const show = () => render(<QueryClientProvider client={new QueryClient()}><NewVideoCountSettings /></QueryClientProvider>);
const count = () => screen.getByRole('switch', { name: 'Show new video counts' });

beforeEach(() => {
  saves = true;
  patches.length = 0;
  mocks.refreshBadges.mockClear();
  mocks.error.mockClear();
  mocks.me = { capabilities: ['youtube.view'], youtubeConfigured: true, twitchConfigured: false };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PATCH') return new Response(JSON.stringify(saved));
    patches.push(JSON.parse(String(init.body)));
    return new Response('{}', { status: saves ? 200 : 500 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows what is saved, saves one switch at a time, and reads the counts again', async () => {
  show();
  await waitFor(() => expect(count().hasAttribute('disabled')).toBe(false));
  expect(screen.getByRole('switch', { name: 'Count downloaded videos as seen' }).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(count());
  await waitFor(() => expect(mocks.refreshBadges).toHaveBeenCalledOnce());
  expect(patches).toEqual([{ showNewVideoCounts: false }]);
  expect(count().getAttribute('aria-checked')).toBe('false');
});

it('puts the switch back when it could not be saved', async () => {
  saves = false;
  show();
  await waitFor(() => expect(count().hasAttribute('disabled')).toBe(false));
  fireEvent.click(count());
  await waitFor(() => expect(mocks.error).toHaveBeenCalled());
  expect(count().getAttribute('aria-checked')).toBe('true');
  expect(mocks.refreshBadges).not.toHaveBeenCalled();
});

it('is left out for someone without Twitch or YouTube', () => {
  mocks.me = { capabilities: [], youtubeConfigured: true, twitchConfigured: true };
  show();
  expect(screen.queryByRole('switch')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
