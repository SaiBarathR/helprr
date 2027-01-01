// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/permission-provider', () => ({
  useCan: () => true,
  useMe: () => ({ role: 'admin' }),
}));

import { CleanupDashboardTab } from './cleanup-dashboard-tab';
import { CleanupHistoryTab } from './cleanup-history-tab';
import { LibraryCleanupTab } from './library-cleanup-tab';
import { DEFAULT_LIBRARY_CLEANUP_SETTINGS } from '@/lib/library-cleanup/config';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/cleanup/library/config') {
      return Response.json(DEFAULT_LIBRARY_CLEANUP_SETTINGS);
    }
    return new Response(null, { status: 500 });
  }));
});
const show = (tab: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{tab}</QueryClientProvider>);

it('dashboard: a failed load is not "no strikes"', async () => {
  show(<CleanupDashboardTab onNavigate={() => {}} />);
  expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load the strikes.");
  expect(screen.queryByText(/No strikes currently/)).toBeNull();
  expect(screen.queryByText('Active strikes (0)')).toBeNull();
});

it('history: a failed load is not an empty history', async () => {
  show(<CleanupHistoryTab />);
  expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load the history.");
  expect(screen.queryByText(/No history records yet/)).toBeNull();
});

it('library: a failed load is not "nothing is leaving soon"', async () => {
  show(<LibraryCleanupTab />);
  expect(await screen.findByText("Couldn't load the titles that are leaving soon.")).toBeTruthy();
  expect(screen.queryByText('No titles are leaving soon.')).toBeNull();
});

it('library: names the instance of a title that is leaving, in the list and before deleting it', async () => {
  const two = [{ id: 'r1', label: 'Films', type: 'RADARR' }, { id: 'r2', label: 'Anime', type: 'RADARR' }];
  const item = { id: 'ls1', mediaType: 'movie', instanceId: 'r2', arrId: 1, title: 'Akira', year: 1988, posterUrl: null, sizeBytes: 1024, markedAt: '2026-01-01T00:00:00Z', deleteAfter: '2026-01-02T00:00:00Z' };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/cleanup/library/config') return Response.json(DEFAULT_LIBRARY_CLEANUP_SETTINGS);
    if (url === '/api/instances') return Response.json(two);
    if (url === '/api/leaving-soon') return Response.json({ items: [item] });
    return Response.json({ previewToken: 't', items: [{ id: 'ls1', title: 'Akira', sizeBytes: 1024, status: 'ready', exclusions: [] }], readyCount: 1, warnings: [] });
  }));
  show(<LibraryCleanupTab />);
  expect(await screen.findByText(/^Anime \(Radarr\) · /)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Delete now…' }));
  expect(within(await screen.findByRole('dialog')).getByText('Anime (Radarr)')).toBeTruthy();
});
