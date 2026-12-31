// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => '/watchlist' }));
vi.mock('@/components/permission-provider', () => ({ useCan: () => true, useMe: () => null, hasCapability: () => true }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/components/ui/responsive-menu', () => ({
  ResponsiveMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ResponsiveMenuCheckboxItem: () => null,
  ResponsiveMenuLabel: () => null,
  ResponsiveMenuSeparator: () => null,
  ResponsiveMenuSortDirection: () => null,
  ResponsiveMenuActionItem: ({ children, onSelect }: { children: React.ReactNode; onSelect: () => void }) => <button type="button" onClick={onSelect}>{children}</button>,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import WatchlistPage from './page';

let tags: Array<{ id: string; name: string; color: string | null; count: number }>;
let patches: Array<Record<string, unknown>>;

beforeEach(() => {
  tags = [{ id: 'a', name: 'Family', color: '#111111', count: 2 }, { id: 'b', name: 'Later', color: null, count: 1 }];
  patches = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      patches.push({ url, ...JSON.parse(String(init.body)) });
      return Response.json({});
    }
    return Response.json(url === '/api/watchlist/tags' ? tags : []);
  }));
});
afterEach(() => vi.unstubAllGlobals());

it('keeps an unsaved name when the tags refresh, and takes in what changed elsewhere', async () => {
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><WatchlistPage /></QueryClientProvider>);
  await user.click(await screen.findByRole('button', { name: 'Manage tags' }));
  const dialog = within(await screen.findByRole('dialog'));
  const names = () => dialog.getAllByRole('textbox').map((input) => (input as HTMLInputElement).value);
  await waitFor(() => expect(names()).toEqual(['Family', 'Later']));

  await user.clear(dialog.getAllByRole('textbox')[0]);
  await user.type(dialog.getAllByRole('textbox')[0], 'Kids');
  tags = [{ ...tags[0], color: '#222222', count: 3 }, { ...tags[1], name: 'Someday' }];
  await act(() => client.refetchQueries({ queryKey: ['watchlist', 'tags'] }));
  await waitFor(() => expect(names()).toEqual(['Kids', 'Someday']));

  // Only the name was changed here, so only the name is sent.
  await user.click(dialog.getAllByRole('button', { name: 'Save' })[0]);
  await waitFor(() => expect(patches).toEqual([{ url: '/api/watchlist/tags/a', name: 'Kids' }]));

  await user.click(dialog.getAllByRole('button', { name: 'Close' })[0]);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.click(screen.getByRole('button', { name: 'Manage tags' }));
  expect((within(await screen.findByRole('dialog')).getAllByRole('textbox')[0] as HTMLInputElement).value).toBe('Family');
});
